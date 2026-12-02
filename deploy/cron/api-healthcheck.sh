#!/usr/bin/env bash
# INC.504.26: API liveness check — recover a persistently hung event loop.
# Confirm one bad probe before SIGKILL; skip the web deploy window and API startup grace.
set -u
APP_DIR="${APP_DIR:-/opt/daibilet}"
URL="${DAIBILET_API_HEALTH_URL:-http://127.0.0.1:4000/api/health}"
TTFB_LIMIT="${DAIBILET_API_TTFB_LIMIT:-5}"
LOG="${DAIBILET_API_HEALTH_LOG:-/var/log/daibilet/api-health.log}"
API_SERVICE="${DAIBILET_API_SERVICE:-daibilet-api}"
DEPLOY_ACTIVE="${DAIBILET_API_DEPLOY_ACTIVE:-${APP_DIR}/var/lock/daibilet-web-deploy.active}"
DEPLOY_LOCK="${DAIBILET_API_DEPLOY_LOCK:-${APP_DIR}/var/lock/daibilet-web-deploy.lock}"
DEPLOY_ACTIVE_MAX_AGE_SEC="${DAIBILET_API_DEPLOY_ACTIVE_MAX_AGE_SEC:-1800}"
COLD_START_GRACE_SEC="${DAIBILET_API_COLD_START_GRACE_SEC:-90}"
CURL_MAX_TIME="${DAIBILET_API_CURL_MAX_TIME:-12}"
CONFIRM_DELAY_SEC="${DAIBILET_API_HEALTH_CONFIRM_DELAY_SEC:-2}"
RESTART_STATE="${DAIBILET_API_HEALTH_RESTART_STATE:-/var/lib/daibilet/api-healthcheck/last-restart}"
RESTART_COOLDOWN_SEC="${DAIBILET_API_HEALTH_RESTART_COOLDOWN_SEC:-300}"
mkdir -p "$(dirname "$LOG")" /var/lock

log_msg() {
  local msg="$1"
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ): $msg" >>"$LOG"
  logger -t daibilet-api-health "$msg" 2>/dev/null || true
}

deploy_is_active() {
  local now_epoch active_mtime age
  if [[ -f "$DEPLOY_ACTIVE" ]]; then
    now_epoch="$(date +%s)"
    active_mtime="$(stat -c %Y "$DEPLOY_ACTIVE" 2>/dev/null || echo 0)"
    age=$((now_epoch - active_mtime))
    if [[ "$age" -ge 0 && "$age" -lt "$DEPLOY_ACTIVE_MAX_AGE_SEC" ]]; then
      log_msg "SKIP recover: deploy active (${age}s old, marker=$DEPLOY_ACTIVE)"
      return 0
    fi
  fi

  # A live deploy may exceed the marker TTL. The deploy script holds this flock
  # for its whole critical section, so keep the API healthcheck out of that window.
  if [[ -e "$DEPLOY_LOCK" ]] && ! flock -n "$DEPLOY_LOCK" -c true; then
    log_msg "SKIP recover: deploy lock active ($DEPLOY_LOCK)"
    return 0
  fi

  if [[ -f "$DEPLOY_ACTIVE" ]]; then
    rm -f "$DEPLOY_ACTIVE" 2>/dev/null || true
    log_msg "Removed stale deploy marker (age=${age}s)"
  fi
  return 1
}

probe_is_bad() {
  local code="$1" ttfb="$2"
  [[ "$code" -ne 0 ]] && return 0
  if command -v bc >/dev/null && [[ -n "$ttfb" ]] \
    && (( $(echo "$ttfb > $TTFB_LIMIT" | bc -l) )); then
    return 0
  fi
  return 1
}

if deploy_is_active; then
  exit 0
fi

CODE=0
TTFB="$(curl -o /dev/null -s -w '%{time_starttransfer}' --max-time "$CURL_MAX_TIME" "$URL")" || CODE=$?
BAD=0
probe_is_bad "$CODE" "$TTFB" && BAD=1

if [ "$BAD" -ne 1 ]; then
  OK_HEARTBEAT_INTERVAL="${DAIBILET_API_HEALTH_OK_INTERVAL_SEC:-3600}"
  NOW_EPOCH="$(date +%s)"
  LOG_MTIME="$(stat -c %Y "$LOG" 2>/dev/null || echo 0)"
  if [[ ! "$LOG_MTIME" =~ ^[0-9]+$ ]]; then
    LOG_MTIME=0
  fi
  if [[ "$OK_HEARTBEAT_INTERVAL" =~ ^[0-9]+$ ]] && (( NOW_EPOCH - LOG_MTIME >= OK_HEARTBEAT_INTERVAL )); then
    log_msg "OK heartbeat: TTFB=${TTFB:-na} curl=${CODE}"
  fi
  exit 0
fi

# A single stalled request can be transient load. Only a second consecutive
# failure is enough evidence to restart the whole API service.
sleep "$CONFIRM_DELAY_SEC"
RETRY_CODE=0
RETRY_TTFB="$(curl -o /dev/null -s -w '%{time_starttransfer}' --max-time "$CURL_MAX_TIME" "$URL")" || RETRY_CODE=$?
if ! probe_is_bad "$RETRY_CODE" "$RETRY_TTFB"; then
  log_msg "SKIP recover: retry healthy (first TTFB=${TTFB:-na} curl=${CODE}; retry TTFB=${RETRY_TTFB:-na} curl=${RETRY_CODE})"
  exit 0
fi

MAIN_PID="$(systemctl show -p MainPID --value "$API_SERVICE" 2>/dev/null || echo 0)"
MAIN_PID="$(echo "$MAIN_PID" | tr -d '[:space:]')"
if [[ "$MAIN_PID" =~ ^[1-9][0-9]*$ ]]; then
  ETIMES="$(ps -o etimes= -p "$MAIN_PID" 2>/dev/null | tr -d '[:space:]' || true)"
  if [[ "$ETIMES" =~ ^[0-9]+$ ]] && [[ "$ETIMES" -lt "$COLD_START_GRACE_SEC" ]]; then
    log_msg "SKIP recover: cold-start grace (pid=${MAIN_PID} age=${ETIMES}s < ${COLD_START_GRACE_SEC}s; TTFB=${TTFB:-na} curl=${CODE})"
    exit 0
  fi
fi

# Bound repeated hard restarts when a persistent dependency/load issue survives
# a restart. The service still gets the 90s startup grace before this cooldown.
NOW_EPOCH="$(date +%s)"
if [[ -f "$RESTART_STATE" ]]; then
  LAST_RESTART="$(cat "$RESTART_STATE" 2>/dev/null || echo 0)"
  if [[ "$LAST_RESTART" =~ ^[0-9]+$ ]]; then
    RESTART_AGE=$((NOW_EPOCH - LAST_RESTART))
    if [[ "$RESTART_AGE" -ge 0 && "$RESTART_AGE" -lt "$RESTART_COOLDOWN_SEC" ]]; then
      REMAINING=$((RESTART_COOLDOWN_SEC - RESTART_AGE))
      log_msg "SKIP recover: restart cooldown active (${REMAINING}s remaining)"
      exit 0
    fi
  fi
fi

MSG="API hung (TTFB=${TTFB:-na} curl=${CODE}). Executing SIGKILL+start ${API_SERVICE}."
log_msg "$MSG"

if [ "${DAIBILET_API_HEALTH_DRY_RUN:-0}" = "1" ]; then
  echo "DRY_RUN=1: would SIGKILL+start (skipped)"
  exit 0
fi

# Recheck immediately before taking down the service in case a deploy started
# while the confirming health probe was running.
if deploy_is_active; then
  exit 0
fi

mkdir -p "$(dirname "$RESTART_STATE")"
RESTART_STATE_TMP="${RESTART_STATE}.tmp.$$"
if ! printf '%s' "$NOW_EPOCH" >"$RESTART_STATE_TMP" || ! mv -f "$RESTART_STATE_TMP" "$RESTART_STATE"; then
  rm -f "$RESTART_STATE_TMP" 2>/dev/null || true
  log_msg "SKIP recover: unable to persist restart cooldown state ($RESTART_STATE)"
  exit 0
fi

systemctl kill -s SIGKILL "$API_SERVICE" 2>/dev/null || true
sleep 1
systemctl reset-failed "$API_SERVICE" 2>/dev/null || true
if deploy_is_active; then
  log_msg "ABORT start: deploy became active after API stop"
  exit 0
fi
systemctl start "$API_SERVICE" 2>/dev/null || systemctl restart "$API_SERVICE" 2>/dev/null || true
exit 0
