#!/usr/bin/env bash
# Alert when the latest archive or the last restore drill is stale/unverified.
set -euo pipefail
umask 077

BACKUP_DIR="${PG_BACKUP_DIR:-/var/backups/daibilet/postgres}"
BACKUP_STATE_DIR="${PG_BACKUP_STATE_DIR:-/var/lib/daibilet/postgres-backup}"
RESTORE_MARKER="${BACKUP_STATE_DIR}/last-restore-verified"
MAX_BACKUP_AGE_SECONDS="${MAX_BACKUP_AGE_SECONDS:-86400}" # 24h
LOGGER_BIN="${LOGGER_BIN:-logger}"
ALERT_MARKER="${BACKUP_STATE_DIR}/monitor-alert"

mkdir -p "$BACKUP_STATE_DIR"
chmod 700 "$BACKUP_STATE_DIR"
if ! command -v flock >/dev/null 2>&1; then
  printf '%s CRITICAL: flock is required for backup health checks\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >&2
  exit 1
fi
exec 9>"${BACKUP_STATE_DIR}/backup.lock"
if ! flock -s -n 9; then
  printf '%s INFO: backup in progress; skipping consistency check\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

log() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

critical() {
  local alert_key="$1" message="$2"
  local now previous_at previous_key tmp
  now="$(date -u +%s)"
  previous_at="$(read_marker_value "$ALERT_MARKER" alerted_at 2>/dev/null || true)"
  previous_key="$(read_marker_value "$ALERT_MARKER" alert_key 2>/dev/null || true)"
  log "CRITICAL: ${message}"

  # Avoid sending the same cron email/journal entry every 15 minutes forever.
  if [[ "$previous_key" != "$alert_key" || ! "$previous_at" =~ ^[0-9]+$ ]] || (( now - previous_at >= 21600 )); then
    if command -v "$LOGGER_BIN" >/dev/null 2>&1; then
      "$LOGGER_BIN" -p daemon.crit -t daibilet-postgres-backup -- "$message" || true
    fi
    printf '%s\n' "$message" >&2
    mkdir -p "$BACKUP_STATE_DIR"
    chmod 700 "$BACKUP_STATE_DIR"
    tmp="${ALERT_MARKER}.$$"
    {
      printf 'alerted_at=%s\n' "$now"
      printf 'alert_key=%s\n' "$alert_key"
    } > "$tmp"
    chmod 600 "$tmp"
    mv -f "$tmp" "$ALERT_MARKER"
  fi
  exit 1
}

read_marker_value() {
  local marker="$1" key="$2"
  awk -F= -v expected="$key" '$1 == expected { print substr($0, index($0, "=") + 1); exit }' "$marker"
}

if [[ ! -L "${BACKUP_DIR}/LATEST.dump" ]]; then
  critical "latest_missing" "LATEST.dump symlink is missing"
fi

if ! latest_path="$(readlink -f "${BACKUP_DIR}/LATEST.dump")"; then
  critical "latest_unresolved" "LATEST.dump target cannot be resolved"
fi
case "$latest_path" in
  "${BACKUP_DIR}"/*) ;;
  *) critical "latest_outside_backup_dir" "LATEST.dump resolves outside the backup directory" ;;
esac
[[ -s "$latest_path" ]] || critical "latest_empty" "LATEST.dump target is missing or empty"
VERIFIED_MARKER="${latest_path}.verified"
[[ -f "$VERIFIED_MARKER" ]] || critical "verified_marker_missing" "verified-backup marker is missing"

verified_at="$(read_marker_value "$VERIFIED_MARKER" verified_at)"
verified_dump="$(read_marker_value "$VERIFIED_MARKER" dump)"
verified_bytes="$(read_marker_value "$VERIFIED_MARKER" bytes)"
verified_sha256="$(read_marker_value "$VERIFIED_MARKER" sha256)"
[[ "$verified_at" =~ ^[0-9]+$ ]] || critical "verified_timestamp_invalid" "verified-backup timestamp is invalid"
[[ "$verified_bytes" =~ ^[0-9]+$ ]] || critical "verified_size_invalid" "verified-backup size is invalid"
[[ "$verified_sha256" =~ ^[0-9a-f]{64}$ ]] || critical "verified_sha256_invalid" "verified-backup SHA-256 is invalid"
[[ "$verified_dump" == "$(basename "$latest_path")" ]] || critical "verified_dump_mismatch" "verified marker does not match LATEST.dump"

if ! actual_bytes="$(stat -c '%s' "$latest_path")"; then
  critical "size_read_failed" "cannot read the verified archive size"
fi
[[ "$actual_bytes" == "$verified_bytes" ]] || critical "size_mismatch" "verified archive size no longer matches marker"
if ! actual_sha256="$(sha256sum "$latest_path" | cut -d' ' -f1)"; then
  critical "sha256_read_failed" "cannot calculate the verified archive SHA-256"
fi
[[ "$actual_sha256" == "$verified_sha256" ]] || critical "sha256_mismatch" "verified archive SHA-256 no longer matches marker"

now="$(date -u +%s)"
backup_age=$((now - verified_at))
(( backup_age >= 0 )) || critical "verified_timestamp_future" "verified-backup timestamp is in the future"
(( backup_age <= MAX_BACKUP_AGE_SECONDS )) || critical "backup_stale" "last verified backup is ${backup_age}s old (limit ${MAX_BACKUP_AGE_SECONDS}s)"

restore_status="NOT_CHECKED"
restore_age="UNKNOWN"
restore_dump="UNKNOWN"
if [[ -f "$RESTORE_MARKER" ]]; then
  restore_at="$(read_marker_value "$RESTORE_MARKER" verified_at)"
  restore_dump="$(read_marker_value "$RESTORE_MARKER" dump)"
  if [[ "$restore_at" =~ ^[0-9]+$ ]]; then
    restore_age=$((now - restore_at))
    if (( restore_age >= 0 )); then
      if (( restore_age <= 2592000 )); then
        restore_status="FRESH"
      else
        restore_status="STALE"
      fi
    else
      restore_status="UNKNOWN"
      restore_age="UNKNOWN"
    fi
  else
    restore_status="UNKNOWN"
  fi
fi

log "OK: latest_verified_backup_age_sec=${backup_age} dump=${verified_dump} bytes=${actual_bytes} sha256=${actual_sha256} restore_drill_status=${restore_status} restore_drill_age_sec=${restore_age} last_restored_dump=${restore_dump}"
