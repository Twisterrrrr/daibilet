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
DIAGNOSTICS_TIMEOUT_SEC="${DAIBILET_API_DIAGNOSTICS_TIMEOUT_SEC:-3}"
if [[ ! "$DIAGNOSTICS_TIMEOUT_SEC" =~ ^[1-5]$ ]]; then
  DIAGNOSTICS_TIMEOUT_SEC=3
fi
RESTART_STATE="${DAIBILET_API_HEALTH_RESTART_STATE:-/var/lib/daibilet/api-healthcheck/last-restart}"
RESTART_COOLDOWN_SEC="${DAIBILET_API_HEALTH_RESTART_COOLDOWN_SEC:-300}"
HEALTHCHECK_LOCK="${DAIBILET_API_HEALTH_LOCK:-/var/lock/daibilet-api-health.lock}"
mkdir -p "$(dirname "$LOG")" /var/lock

log_msg() {
  local msg="$1"
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ): $msg" >>"$LOG"
  if command -v timeout >/dev/null 2>&1; then
    timeout --signal=TERM --kill-after=1s 1s logger -t daibilet-api-health "$msg" 2>/dev/null || true
  else
    logger -t daibilet-api-health "$msg" 2>/dev/null || true
  fi
}

read_main_pid() {
  local pid
  command -v timeout >/dev/null 2>&1 || return 1
  pid="$(timeout --signal=TERM --kill-after=1s 2s systemctl show -p MainPID --value "$API_SERVICE" 2>/dev/null)" || return 1
  pid="$(echo "$pid" | tr -d '[:space:]')"
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
  printf '%s' "$pid"
}

# Capture a bounded, secret-free snapshot before a health-triggered kill. This
# helps distinguish a blocked event loop from cgroup/host memory pressure.
record_runtime_diagnostics() {
  local main_pid control_group cgroup_dir memory_current memory_peak memory_high
  local memory_max swap_current swap_max memory_events anon_bytes host_available host_psi
  local memory_psi file_bytes host_pressure host_swap_counters host_loadavg
  local process_summary="" pid process

  main_pid="$(systemctl show -p MainPID --value "$API_SERVICE" 2>/dev/null || echo 0)"
  main_pid="$(echo "$main_pid" | tr -d '[:space:]')"
  control_group="$(systemctl show -p ControlGroup --value "$API_SERVICE" 2>/dev/null || true)"
  if [[ "$control_group" == /* && "$control_group" != *".."* ]]; then
    cgroup_dir="${DAIBILET_API_CGROUP_ROOT:-/sys/fs/cgroup}${control_group}"
  else
    cgroup_dir=""
  fi

  cgroup_file() {
    local name="$1"
    if [[ -n "$cgroup_dir" && -r "$cgroup_dir/$name" ]]; then
      cat "$cgroup_dir/$name" 2>/dev/null || echo na
    else
      echo na
    fi
  }
  memory_current="$(cgroup_file memory.current)"
  memory_peak="$(cgroup_file memory.peak)"
  memory_high="$(cgroup_file memory.high)"
  memory_max="$(cgroup_file memory.max)"
  swap_current="$(cgroup_file memory.swap.current)"
  swap_max="$(cgroup_file memory.swap.max)"
  memory_events="$(cgroup_file memory.events | tr '\n' ',')"
  anon_bytes="$(cgroup_file memory.stat | awk '$1 == "anon" { print $2; found = 1 } END { if (!found) print "na" }')"
  file_bytes="$(cgroup_file memory.stat | awk '$1 == "file" { print $2; found = 1 } END { if (!found) print "na" }')"
  memory_psi="$(cgroup_file memory.pressure | tr '\n' ';')"

  if [[ -n "$cgroup_dir" && -r "$cgroup_dir/cgroup.procs" ]]; then
    while read -r pid; do
      [[ "$pid" =~ ^[1-9][0-9]*$ ]] || continue
      process="$(ps -p "$pid" -o pid=,etime=,%cpu=,rss=,stat=,comm= 2>/dev/null | tr -s ' ' | sed 's/^ //')"
      [[ -n "$process" ]] && process_summary="${process_summary:+;}${process}"
    done < <(head -8 "$cgroup_dir/cgroup.procs")
  elif [[ "$main_pid" =~ ^[1-9][0-9]*$ ]]; then
    process_summary="$(ps -p "$main_pid" -o pid=,etime=,%cpu=,rss=,stat=,comm= 2>/dev/null | tr -s ' ' | sed 's/^ //')"
  fi
  [[ -n "$process_summary" ]] || process_summary=na

  host_available="$(awk '$1 == "MemAvailable:" { print $2 }' /proc/meminfo 2>/dev/null || echo na)"
  host_psi="$(awk '$1 == "some" { print $2 "," $3 "," $4 }' /proc/pressure/memory 2>/dev/null || echo na)"
  host_pressure="$(for resource in memory cpu io; do printf '%s=' "$resource"; awk '$1 == "some" || $1 == "full" { printf "%s:%s,%s,%s;", $1, $2, $3, $4 }' "/proc/pressure/$resource" 2>/dev/null; done | tr '\n' ' ')"
  host_swap_counters="$(awk '$1 == "pswpin" || $1 == "pswpout" { printf "%s=%s,", $1, $2 }' /proc/vmstat 2>/dev/null || echo na)"
  host_loadavg="$(awk '{ print $1, $2, $3, $4 }' /proc/loadavg 2>/dev/null || echo na)"
  log_msg "RECOVERY diagnostics: pid=${main_pid:-na} process=${process_summary} cgroup_current=${memory_current} cgroup_peak=${memory_peak} cgroup_high=${memory_high} cgroup_max=${memory_max} cgroup_anon_bytes=${anon_bytes} cgroup_file_bytes=${file_bytes} cgroup_swap=${swap_current}/${swap_max} memory_events=${memory_events} cgroup_psi=${memory_psi:-na} host_mem_available_kb=${host_available:-na} host_psi_some=${host_psi:-na} host_psi_all=${host_pressure:-na} host_swap_counters=${host_swap_counters:-na} host_loadavg=${host_loadavg:-na}"
}

if [[ "${1:-}" == "--diagnostics-only" ]]; then
  record_runtime_diagnostics
  exit 0
fi

# Own the single-flight lock here so direct/manual invocations and cron share
# the same protection. The cron entry must not wrap this script in another flock.
exec 8>"$HEALTHCHECK_LOCK"
if ! flock -n 8; then
  log_msg "SKIP: another API healthcheck instance is running"
  exit 0
fi

deploy_marker_is_fresh() {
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
  return 1
}

probe_is_bad() {
  local code="$1" http_status="$2" ttfb="$3"
  [[ "$code" -ne 0 ]] && return 0
  [[ "$http_status" =~ ^2[0-9][0-9]$ ]] || return 0
  if command -v bc >/dev/null && [[ -n "$ttfb" ]] \
    && (( $(echo "$ttfb > $TTFB_LIMIT" | bc -l) )); then
    return 0
  fi
  return 1
}

if deploy_marker_is_fresh; then
  exit 0
fi

CODE=0
PROBE="$(curl --fail --silent --show-error --output /dev/null --write-out '%{http_code} %{time_starttransfer}' --max-time "$CURL_MAX_TIME" "$URL")" || CODE=$?
read -r HTTP_STATUS TTFB <<< "$PROBE"
BAD=0
probe_is_bad "$CODE" "${HTTP_STATUS:-}" "${TTFB:-}" && BAD=1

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
RETRY_PROBE="$(curl --fail --silent --show-error --output /dev/null --write-out '%{http_code} %{time_starttransfer}' --max-time "$CURL_MAX_TIME" "$URL")" || RETRY_CODE=$?
read -r RETRY_HTTP_STATUS RETRY_TTFB <<< "$RETRY_PROBE"
if ! probe_is_bad "$RETRY_CODE" "${RETRY_HTTP_STATUS:-}" "${RETRY_TTFB:-}"; then
  log_msg "SKIP recover: retry healthy (first HTTP=${HTTP_STATUS:-na} TTFB=${TTFB:-na} curl=${CODE}; retry HTTP=${RETRY_HTTP_STATUS:-na} TTFB=${RETRY_TTFB:-na} curl=${RETRY_CODE})"
  exit 0
fi

if ! CONFIRMED_PID="$(read_main_pid)"; then
  log_msg "SKIP recover: unable to confirm API MainPID after failed probes"
  exit 0
fi
log_msg "PROBE failure: first_http=${HTTP_STATUS:-na} first_ttfb=${TTFB:-na} first_curl=${CODE}; retry_http=${RETRY_HTTP_STATUS:-na} retry_ttfb=${RETRY_TTFB:-na} retry_curl=${RETRY_CODE} confirmed_pid=${CONFIRMED_PID:-na}"

# Serialize the full recovery against web deploy's shared flock. Recheck the
# marker after taking the lock: a deploy may have started during either probe.
exec 9>"$DEPLOY_LOCK"
if ! flock -n 9; then
  log_msg "SKIP recover: deploy lock active ($DEPLOY_LOCK)"
  exit 0
fi
if deploy_marker_is_fresh; then
  exit 0
fi
if [[ -f "$DEPLOY_ACTIVE" ]]; then
  STALE_AGE=$(( $(date +%s) - $(stat -c %Y "$DEPLOY_ACTIVE" 2>/dev/null || echo 0) ))
  rm -f "$DEPLOY_ACTIVE" 2>/dev/null || true
  log_msg "Removed stale deploy marker (age=${STALE_AGE}s)"
fi

MAIN_PID="$CONFIRMED_PID"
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
if command -v timeout >/dev/null 2>&1 \
  && [[ "$DIAGNOSTICS_TIMEOUT_SEC" =~ ^[1-9][0-9]*$ ]] \
  && timeout --signal=TERM --kill-after=1s "${DIAGNOSTICS_TIMEOUT_SEC}s" bash "$0" --diagnostics-only; then
  :
else
  log_msg "RECOVERY diagnostics unavailable (timeout, command failure, invalid timeout, or timeout utility missing); continuing recovery"
fi
log_msg "$MSG"

if [ "${DAIBILET_API_HEALTH_DRY_RUN:-0}" = "1" ]; then
  echo "DRY_RUN=1: would SIGKILL+start (skipped)"
  exit 0
fi

# The shared deploy lock remains held through the complete kill/reset/start
# sequence, so a web deployment cannot enter its critical section mid-recovery.
if ! CURRENT_PID="$(read_main_pid)" || [[ "$CURRENT_PID" != "$CONFIRMED_PID" ]]; then
  log_msg "SKIP recover: MainPID changed after failed-probe confirmation (confirmed=${CONFIRMED_PID} current=${CURRENT_PID:-na})"
  exit 0
fi
mkdir -p "$(dirname "$RESTART_STATE")"
RESTART_STATE_TMP="${RESTART_STATE}.tmp.$$"
if ! printf '%s' "$NOW_EPOCH" >"$RESTART_STATE_TMP" || ! mv -f "$RESTART_STATE_TMP" "$RESTART_STATE"; then
  rm -f "$RESTART_STATE_TMP" 2>/dev/null || true
  log_msg "SKIP recover: unable to persist restart cooldown state ($RESTART_STATE)"
  exit 0
fi

if ! CURRENT_PID="$(read_main_pid)" || [[ "$CURRENT_PID" != "$CONFIRMED_PID" ]]; then
  log_msg "SKIP recover: MainPID changed after failed-probe confirmation (confirmed=${CONFIRMED_PID:-na} current=${CURRENT_PID:-na})"
  exit 0
fi

systemctl kill -s SIGKILL "$API_SERVICE" 2>/dev/null || true
sleep 1
systemctl reset-failed "$API_SERVICE" 2>/dev/null || true
systemctl start "$API_SERVICE" 2>/dev/null || systemctl restart "$API_SERVICE" 2>/dev/null || true
exit 0
