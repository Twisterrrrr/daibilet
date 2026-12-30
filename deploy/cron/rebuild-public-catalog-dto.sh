#!/usr/bin/env bash
# Out-of-process public catalog DTO rebuild (INC.504.5c / Catalog Worker on shared disk).
# Isolates heavy SQL+map from daibilet-api. Pair with DAIBILET_CATALOG_REBUILD_MODE=off on the API.
#
# Cron example (every 8 min):
#   */8 * * * * APP_DIR=/opt/daibilet /opt/daibilet/deploy/cron/rebuild-public-catalog-dto.sh >> /var/log/daibilet/catalog-dto-rebuild.log 2>&1
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/daibilet}"
LOG_DIR="${LOG_DIR:-/var/log/daibilet}"
NICE_N="${CATALOG_DTO_REBUILD_NICE:-15}"
REASON="${1:-cron}"

cd "$APP_DIR"
mkdir -p "$LOG_DIR"

if [[ -f ".env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source ".env"
  set +a
fi

DELIVERY_ROLE="${DAIBILET_CATALOG_DELIVERY_ROLE:-}"
if [[ "$DELIVERY_ROLE" == consumer || "${DAIBILET_PG_TRANSACTIONAL_CATALOG:-0}" == 1 ]]; then
  echo 'Local DTO rebuild is disabled on a catalog pointer reader' >&2
  exit 1
fi
if [[ "$DELIVERY_ROLE" == producer && "${DAIBILET_PG_CATALOG_PUBLISH:-0}" == 1 ]]; then
  echo 'Catalog delivery producer must hand off the completed cut' >&2
  exit 1
fi

SNAPSHOT_PATH="${DAIBILET_PUBLIC_CATALOG_DISK_CACHE:-${APP_DIR}/var/cache/public-catalog-dto.json}"
LOCK_FILE="${DAIBILET_CATALOG_REBUILD_LOCK:-${SNAPSHOT_PATH}.lock}"
mkdir -p "$(dirname "$SNAPSHOT_PATH")" "$(dirname "$LOCK_FILE")"

# Make API child, post-sync, timer, and cron resolve the same lock path.
export DAIBILET_CATALOG_REBUILD_LOCK="$LOCK_FILE"

# Worker always builds inline in this process (never spawn another child).
export DAIBILET_CATALOG_REBUILD_MODE=inline
unset DAIBILET_WEB_PORT || true
unset NEXT_RUNTIME || true

exec 9>"$LOCK_FILE"
chmod 0666 "$LOCK_FILE"
if ! flock -n 9; then
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) skip: another catalog dto rebuild holds ${LOCK_FILE}"
  exit 0
fi

export DAIBILET_CATALOG_REBUILD_LOCKED=1

echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) start catalog-dto-rebuild reason=${REASON} nice=${NICE_N} git=$(git -C "$APP_DIR" rev-parse --short HEAD 2>/dev/null || echo unknown)"
RUN_STARTED_MS="$(date +%s%3N)"
RUN_ID="dto-${BASHPID}-${RUN_STARTED_MS}"
export DAIBILET_CATALOG_REBUILD_RUN_ID="${RUN_ID}"
LAST_SUCCESS_AGE_MS="unknown"
if [[ -f "${SNAPSHOT_PATH}" ]]; then
  CACHE_MTIME="$(stat -c %Y "${SNAPSHOT_PATH}" 2>/dev/null || true)"
  if [[ "${CACHE_MTIME}" =~ ^[0-9]+$ ]]; then
    CACHE_AGE_SECONDS="$(( $(date +%s) - CACHE_MTIME ))"
    LAST_SUCCESS_AGE_MS="$(( CACHE_AGE_SECONDS * 1000 ))"
  fi
fi
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) catalog-dto-rebuild context run_id=${RUN_ID} previous_snapshot_age_ms=${LAST_SUCCESS_AGE_MS}"
TSX_BIN="${APP_DIR}/apps/backend/node_modules/.bin/tsx"
if [[ ! -x "$TSX_BIN" ]]; then
  TSX_BIN="${APP_DIR}/node_modules/.bin/tsx"
fi
if [[ ! -x "$TSX_BIN" ]]; then
  echo "tsx not found under apps/backend or root node_modules" >&2
  exit 1
fi

RUN=(timeout --kill-after=15s 180s "$TSX_BIN" scripts/rebuild-public-catalog-dto-cache.mjs --reason="$REASON")
set +e
if command -v nice >/dev/null 2>&1 && [[ "$NICE_N" =~ ^[0-9]+$ ]] && (( NICE_N > 0 )); then
  nice -n "$NICE_N" "${RUN[@]}"
else
  "${RUN[@]}"
fi
RUN_STATUS=$?
set -e
RUN_FINISHED_MS="$(date +%s%3N)"
RUN_ELAPSED_MS="$(( RUN_FINISHED_MS - RUN_STARTED_MS ))"
if (( RUN_STATUS != 0 )); then
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) failed catalog-dto-rebuild run_id=${RUN_ID} reason=${REASON} status=${RUN_STATUS} elapsed_ms=${RUN_ELAPSED_MS} previous_snapshot_age_ms=${LAST_SUCCESS_AGE_MS} git=$(git -C "$APP_DIR" rev-parse --short HEAD 2>/dev/null || echo unknown)"
  exit "$RUN_STATUS"
fi
if [[ "${DAIBILET_PG_CATALOG_PUBLISH:-0}" == 1 ]]; then
  timeout --kill-after=2s 20s "$TSX_BIN" scripts/publish-local-catalog-pointer.mjs "$SNAPSHOT_PATH" "$RUN_ID"
fi
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) done catalog-dto-rebuild run_id=${RUN_ID} elapsed_ms=${RUN_ELAPSED_MS} reason=${REASON} git=$(git -C "$APP_DIR" rev-parse --short HEAD 2>/dev/null || echo unknown)"
