#!/usr/bin/env bash
# Atomic web .next swap from a prebuilt artifact (CI / remote builder).
# Run ON daibilet-msk. Does NOT run pnpm web:build.
#
# Usage:
#   ARTIFACT=/tmp/daibilet-web-next.tgz GIT_SHA=abc123 ./deploy/scripts/swap-web-next-artifact.sh
#
# Expects tarball of apps/web/.next contents (or a root folder named .next).
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/daibilet}"
WEB_SERVICE="${WEB_SERVICE:-daibilet-web}"
API_SERVICE="${API_SERVICE:-daibilet-api}"
WEB_PORT="${DAIBILET_WEB_PORT:-3001}"
BRANCH="${BRANCH:-feat/next-monorepo}"
ARTIFACT="${ARTIFACT:-}"
GIT_SHA="${GIT_SHA:-}"

cd "$APP_DIR"

# shellcheck source=deploy-runtime.sh
source "${APP_DIR}/deploy/scripts/deploy-runtime.sh"
source "${APP_DIR}/deploy/scripts/web-upstream-handoff.sh"

if [[ -z "$ARTIFACT" || ! -f "$ARTIFACT" ]]; then
  echo "ERROR: ARTIFACT path required (readable .tgz of apps/web/.next)" >&2
  exit 2
fi

ensure_deploy_lock_dir
DEPLOY_LOCK="${DAIBILET_WEB_DEPLOY_LOCK:-$(deploy_lock_dir)/daibilet-web-deploy.lock}"
DEPLOY_ACTIVE="${DAIBILET_WEB_DEPLOY_ACTIVE:-$(deploy_lock_dir)/daibilet-web-deploy.active}"
exec 9>"$DEPLOY_LOCK"
if ! flock -n 9; then
  echo "ERROR: another deploy holds ${DEPLOY_LOCK} (owner: $(cat "${DEPLOY_ACTIVE}" 2>/dev/null || echo unknown))"
  exit 75
fi
echo "pid=$$ host=$(hostname) at=$(date -u +%FT%TZ) mode=artifact-swap branch=${BRANCH}" >"$DEPLOY_ACTIVE"
clear_deploy_active() {
  rm -f "$DEPLOY_ACTIVE" 2>/dev/null || true
}
trap clear_deploy_active EXIT
echo "Deploy lock acquired (${DEPLOY_LOCK})"

# Past root deploys can leave .git/objects unwritable for deploy@.
if ! touch .git/objects/.daibilet-write-probe 2>/dev/null; then
  if sudo -n chown -R "$(whoami):$(id -gn)" .git 2>/dev/null; then
    echo "chown .git → $(whoami) (sudo)"
  else
    echo "WARN: .git not writable and sudo chown failed; fetch may fail" >&2
  fi
else
  rm -f .git/objects/.daibilet-write-probe
fi

git fetch origin "$BRANCH" || {
  echo "ERROR: git fetch origin failed." >&2
  echo "MSK origin must be SSH with a read-only deploy key (not HTTPS without creds)." >&2
  echo "If 'insufficient permission ... .git/objects': sudo chown -R deploy:deploy /opt/daibilet/.git" >&2
  echo "See docs/deploy-timeweb.md § GitHub. remote=$(git remote get-url origin 2>/dev/null || echo unknown)" >&2
  exit 1
}
git checkout "$BRANCH"
if [[ -n "$GIT_SHA" ]]; then
  git reset --hard "$GIT_SHA"
else
  git pull --ff-only origin "$BRANCH"
fi
echo "HEAD=$(git rev-parse --short HEAD) ($(git rev-parse HEAD))"

# nginx serves /images/ from persistent apps/web/public/images (gitignored);
# deployments swap only .next and require the existing image root to be present.
ensure_public_assets_deploy
pnpm hub:check-image-quality

WEB_NEXT_DIR="apps/web/.next"
WEB_NEXT_PREV="apps/web/.next.prev"
WEB_NEXT_STAGE="apps/web/.next.incoming"

rm_rf_deploy "$WEB_NEXT_STAGE"
mkdir -p "$WEB_NEXT_STAGE"

# Accept either tarball of .next/* or a top-level .next/ directory.
tar -xzf "$ARTIFACT" -C "$WEB_NEXT_STAGE"
if [[ -d "${WEB_NEXT_STAGE}/.next" ]]; then
  # tarball contained a .next folder
  rm_rf_deploy "${WEB_NEXT_STAGE}.tmp"
  mv "${WEB_NEXT_STAGE}/.next" "${WEB_NEXT_STAGE}.tmp"
  rm_rf_deploy "$WEB_NEXT_STAGE"
  mv "${WEB_NEXT_STAGE}.tmp" "$WEB_NEXT_STAGE"
fi

if [[ ! -f "${WEB_NEXT_STAGE}/prerender-manifest.json" || ! -f "${WEB_NEXT_STAGE}/BUILD_ID" ]]; then
  echo "ERROR: artifact .next incomplete (need prerender-manifest.json + BUILD_ID)" >&2
  rm_rf_deploy "$WEB_NEXT_STAGE"
  exit 1
fi

INCOMING_BUILD_ID="$(cat "${WEB_NEXT_STAGE}/BUILD_ID")"
echo "Incoming BUILD_ID=${INCOMING_BUILD_ID}"

# nginx serves /_next/static from disk as www-data; 700 dirs in the artifact
# turn every CSS/JS/font into 403 (incident 2026-12-21). Assert before swap.
ensure_next_static_readable_deploy "${WEB_NEXT_STAGE}/static"

# Apply additive Prisma migrations before restarting the API. This keeps the
# database schema ahead of code that starts querying newly added columns, while
# leaving the currently running API/web process usable if a migration fails.
if ! command -v pnpm >/dev/null 2>&1; then
  echo "ERROR: pnpm is required to apply production Prisma migrations" >&2
  exit 1
fi
pnpm db:deploy
echo "Prisma migrations applied"

start_web_handoff
if systemctl_deploy is-active --quiet "$WEB_SERVICE" 2>/dev/null; then
  systemctl_deploy stop "$WEB_SERVICE"
  echo "Stopped ${WEB_SERVICE} for atomic swap"
fi

if [[ -f "${WEB_NEXT_DIR}/prerender-manifest.json" && -f "${WEB_NEXT_DIR}/BUILD_ID" ]]; then
  rm_rf_deploy "${WEB_NEXT_PREV}"
  mv "${WEB_NEXT_DIR}" "${WEB_NEXT_PREV}"
  echo "Saved previous .next → .next.prev (BUILD_ID=$(cat "${WEB_NEXT_PREV}/BUILD_ID"))"
else
  rm_rf_deploy "${WEB_NEXT_DIR}"
fi

mv "$WEB_NEXT_STAGE" "$WEB_NEXT_DIR"
# Preserve the Next image optimizer cache across artifact swaps: cold AVIF/WebP
# re-encodes cost 0.8-1.3 s per variant on the 4-CPU MSK box, so a full wipe made
# every cover slow again after each release. Copy (not move) keeps rollback safe.
IMAGE_CACHE_PREV="${WEB_NEXT_PREV}/cache/images"
rm_rf_deploy "${WEB_NEXT_DIR}/cache" || true
if [[ -d "$IMAGE_CACHE_PREV" ]]; then
  mkdir -p "${WEB_NEXT_DIR}/cache"
  cp -a "$IMAGE_CACHE_PREV" "${WEB_NEXT_DIR}/cache/images" 2>/dev/null || true
  echo "Preserved Next image cache from previous build"
fi
echo "Swapped .next (BUILD_ID=$(cat "${WEB_NEXT_DIR}/BUILD_ID"))"

# Soft-compat window: cached HTML (s-maxage / open tabs / SWR) still references
# previous hashed CSS/JS under /_next/static. Full .next replace would 404 those
# until clients refetch HTML. Merge previous static without overwriting new hashes.
if [[ -d "${WEB_NEXT_PREV}/static" && -d "${WEB_NEXT_DIR}/static" ]]; then
  # The previous build may carry 700 dirs from an older artifact; normalize the
  # source so the merge cannot reintroduce nginx 403 for old hashes.
  ensure_next_static_readable_deploy "${WEB_NEXT_PREV}/static" || true
  for _sub in css chunks media; do
    if [[ -d "${WEB_NEXT_PREV}/static/${_sub}" ]]; then
      mkdir -p "${WEB_NEXT_DIR}/static/${_sub}"
      # -n: no-clobber (keep newly built hashes); -r: recursive for chunk dirs
      cp -rn "${WEB_NEXT_PREV}/static/${_sub}/." "${WEB_NEXT_DIR}/static/${_sub}/" 2>/dev/null || true
    fi
  done
  ensure_next_static_readable_deploy "${WEB_NEXT_DIR}/static"
  echo "Merged previous hashed static from .next.prev (css/chunks/media compat)"
fi

# Enum expands (TEMPLE/BUS …) require a fresh Prisma client on MSK before API restart.
# Restart alone is not enough: node_modules/@prisma/client stays stale and
# `kind: { in: […, TEMPLE] }` 500s the whole /api/public/venues surface.
if [[ -f package.json ]]; then
  if command -v pnpm >/dev/null 2>&1; then
    pnpm db:generate
  else
    npx --yes prisma generate --schema packages/db/prisma/schema.prisma
  fi
  echo "Prisma client regenerated for API"
fi

if systemctl_deploy is-active --quiet "$API_SERVICE" 2>/dev/null; then
  systemctl_deploy restart "$API_SERVICE"
  echo "Restarted ${API_SERVICE} after git sync (backend TS may have changed)"
fi

systemctl_deploy reset-failed "$WEB_SERVICE" 2>/dev/null || true
systemctl_deploy start "$WEB_SERVICE"

WEB_READY=0
for _i in 1 2 3 4 5 6 7 8 9 10; do
  sleep 2
  if curl -fsS --max-time 3 "http://127.0.0.1:${WEB_PORT}/api/health" >/dev/null 2>&1; then
    WEB_READY=1
    echo "Next /api/health OK on :${WEB_PORT}"
    break
  fi
done
if [[ "$WEB_READY" -ne 1 ]]; then
  echo "ERROR: health not OK after swap — restoring .next.prev if present"
  if [[ -f "${WEB_NEXT_PREV}/prerender-manifest.json" && -f "${WEB_NEXT_PREV}/BUILD_ID" ]]; then
    systemctl_deploy stop "$WEB_SERVICE" 2>/dev/null || true
    rm_rf_deploy "${WEB_NEXT_DIR}"
    mv "${WEB_NEXT_PREV}" "${WEB_NEXT_DIR}"
    systemctl_deploy start "$WEB_SERVICE" || true
    finish_web_handoff || true
    echo "Restored BUILD_ID=$(cat "${WEB_NEXT_DIR}/BUILD_ID")"
  fi
  exit 1
fi

finish_web_handoff

# The previous build remains rollback-capable without regenerable runtime cache.
rm_rf_deploy "${WEB_NEXT_PREV}/cache"
rm_rf_deploy "${WEB_NEXT_PREV}/server/route-cache"

curl -fsS -o /dev/null -w "smoke / =%{http_code}\n" -H "Cache-Control: no-cache" "http://127.0.0.1:${WEB_PORT}/" || true

# Drop HTML soft-404 / ISR poison from nginx proxy_cache (only caches 200).
purge_nginx_proxy_cache

echo "Artifact swap complete → BUILD_ID=$(cat "${WEB_NEXT_DIR}/BUILD_ID") HEAD=$(git rev-parse --short HEAD)"
