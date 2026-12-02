#!/usr/bin/env bash
# Daily Postgres backup (MSK catalog prod). Custom-format pg_dump + verify + retention.
#
# Cron (after install-postgres-backup-cron.sh):
#   35 4 * * * root APP_DIR=/opt/daibilet /bin/bash /opt/daibilet/deploy/cron/postgres-backup.sh \
#     >> /var/log/daibilet/postgres-backup.log 2>&1
set -euo pipefail
umask 077

APP_DIR="${APP_DIR:-/opt/daibilet}"
BACKUP_DIR="${PG_BACKUP_DIR:-/var/backups/daibilet/postgres}"
BACKUP_STATE_DIR="${PG_BACKUP_STATE_DIR:-/var/lib/daibilet/postgres-backup}"
PROD_CONTAINER="${PROD_PG_CONTAINER:-daibilet-tours-postgres}"
PROD_DB="${PROD_DB_NAME:-daibilet}"
PROD_USER="${PROD_DB_USER:-daibilet}"
KEEP_DAILY="${PG_BACKUP_KEEP_DAILY:-7}"
KEEP_WEEKLY="${PG_BACKUP_KEEP_WEEKLY:-4}"

# shellcheck source=../scripts/postgres-backup-common.sh
source "${APP_DIR}/deploy/scripts/postgres-backup-common.sh"

log() {
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ): $*"
}

if [[ "${1:-}" == "--retention-dry-run" ]]; then
  if [[ ! -d "$BACKUP_DIR" ]]; then
    echo "ERROR: backup directory does not exist: $BACKUP_DIR" >&2
    exit 1
  fi
  pg_backup_retention "$BACKUP_DIR" "$KEEP_DAILY" "$KEEP_WEEKLY" 1
  exit 0
fi

mkdir -p "$BACKUP_DIR"
mkdir -p /var/log/daibilet
mkdir -p "$BACKUP_STATE_DIR"
chmod 700 "$BACKUP_STATE_DIR"

if ! command -v flock >/dev/null 2>&1; then
  log "ERROR: flock is required to prevent concurrent backups"
  exit 1
fi
exec 9>"${BACKUP_STATE_DIR}/backup.lock"
if ! flock -n 9; then
  log "SKIP: another PostgreSQL backup is already running"
  exit 0
fi

if ! docker ps --format '{{.Names}}' | grep -qx "$PROD_CONTAINER"; then
  log "ERROR: prod postgres container not running: $PROD_CONTAINER"
  exit 1
fi

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
dump_path="${BACKUP_DIR}/daibilet-${stamp}.dump"
tmp_path="${dump_path}.partial"
latest_tmp="${BACKUP_DIR}/LATEST.dump.$$"
verified_tmp="${dump_path}.verified.$$"
cleanup_backup_temps() {
  rm -f -- "$tmp_path" "$latest_tmp" "$verified_tmp"
}
trap cleanup_backup_temps EXIT

log "pg_dump start → ${dump_path}"
pg_dump_to_host "$PROD_CONTAINER" "$PROD_USER" "$PROD_DB" "$tmp_path"

if [[ ! -s "$tmp_path" ]]; then
  rm -f "$tmp_path"
  log "ERROR: dump file empty"
  exit 1
fi

# Verify the host-side copy too. Do not promote LATEST.dump until this passes.
if ! pg_verify_custom_dump "$PROD_CONTAINER" "$tmp_path"; then
  rm -f "$tmp_path"
  log "ERROR: host-side dump verification failed"
  exit 1
fi

mv "$tmp_path" "$dump_path"
dump_bytes="$(stat -c '%s' "$dump_path")"
dump_sha256="$(sha256sum "$dump_path" | cut -d' ' -f1)"
verified_at="$(date -u +%s)"
{
  printf 'verified_at=%s\n' "$verified_at"
  printf 'dump=%s\n' "$(basename "$dump_path")"
  printf 'bytes=%s\n' "$dump_bytes"
  printf 'sha256=%s\n' "$dump_sha256"
} > "$verified_tmp"
chmod 600 "$verified_tmp"
mv -f "$verified_tmp" "${dump_path}.verified"

# Promote the pointer only after the archive and its verification record exist.
# A failed dump, verification, or marker write leaves the previous LATEST intact.
ln -s "$(basename "$dump_path")" "$latest_tmp"
mv -Tf "$latest_tmp" "${BACKUP_DIR}/LATEST.dump"
log "pg_dump OK name=$(basename "$dump_path") bytes=${dump_bytes} sha256=${dump_sha256}"

# Retention applies only to canonical daily dumps created by this job. Preserve
# manually named, staging, and incident snapshots regardless of this limit.
# Weekly marker: first dump each ISO week kept up to KEEP_WEEKLY (symlink only).
week_tag="$(date -u +%G-W%V)"
weekly_link="${BACKUP_DIR}/weekly-${week_tag}.dump"
if [[ ! -e "$weekly_link" ]]; then
  ln -sfn "$(basename "$dump_path")" "$weekly_link"
  log "weekly marker → $(basename "$dump_path")"
fi
pg_backup_retention "$BACKUP_DIR" "$KEEP_DAILY" "$KEEP_WEEKLY" 0

log "backup complete kept_daily<=${KEEP_DAILY} weekly<=${KEEP_WEEKLY}"
