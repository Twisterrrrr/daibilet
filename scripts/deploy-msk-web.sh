#!/usr/bin/env bash
# Run on MSK with the CI artifact; build remains in the workflow.
# Usage: ARTIFACT=... EXPECTED_BUILD_ID_FILE=... bash deploy-msk-web.sh <sha> <expected_ref>
set -euo pipefail
export CI=true  # pnpm refuses to touch node_modules without CI or a TTY
DEPLOY_SHA="${1:?usage: deploy-msk-web.sh <sha> <expected_ref>}"
EXPECTED_REF="${2:?expected_ref required}"
[[ "$DEPLOY_SHA" =~ ^[0-9a-f]{40}$ ]] || { echo 'ERROR: full SHA required'; exit 1; }
git check-ref-format "refs/heads/$EXPECTED_REF"
EXPECTED_BUILD_ID="$(cat "${EXPECTED_BUILD_ID_FILE:?expected build ID file required}")"
test -n "$EXPECTED_BUILD_ID"
echo "SHA=$DEPLOY_SHA expected_ref=$EXPECTED_REF host=$(hostname) time=$(date -u +%FT%TZ)"

APP_DIR="${APP_DIR:-/opt/daibilet}"
WEB_SERVICE="${WEB_SERVICE:-daibilet-web}"
API_SERVICE="${API_SERVICE:-daibilet-api}"
WEB_PORT="${DAIBILET_WEB_PORT:-3001}"
BRANCH="$EXPECTED_REF"
ARTIFACT="${ARTIFACT:-}"

cd "$APP_DIR"

# shellcheck source=deploy-runtime.sh
source "${APP_DIR}/deploy/scripts/deploy-runtime.sh"
source "${DEPLOY_HANDOFF_DIR:-${APP_DIR}/deploy/scripts}/web-upstream-handoff.sh"

# This script is uploaded and sourced before the production checkout advances
# to DEPLOY_SHA, so deploy-runtime.sh may still be the previous version. Keep
# this helper available in the current shell during the transition.
if ! declare -F ensure_public_assets_deploy >/dev/null; then
  ensure_public_assets_deploy() {
    local images_dir="${APP_DIR}/apps/web/public/images"
    if [[ ! -d "$images_dir" ]]; then
      echo "ERROR: persistent nginx image root is missing: ${images_dir}" >&2
      return 1
    fi
    echo "Using persistent nginx image root: ${images_dir} (legacy hydration disabled)"
  }
fi

if ! declare -F ensure_next_static_readable_deploy >/dev/null; then
  ensure_next_static_readable_deploy() {
    local static_dir="$1"
    local bad
    if [[ ! -d "$static_dir" ]]; then
      echo "ERROR: .next/static missing: ${static_dir}" >&2
      return 1
    fi
    chmod -R u+rwX,go+rX -- "$static_dir"
    bad="$(find "$static_dir" -type d ! -perm -0005 -print -quit 2>/dev/null || true)"
    if [[ -n "$bad" ]]; then
      echo "ERROR: .next/static directory not readable by nginx: ${bad}" >&2
      return 1
    fi
    bad="$(find "$static_dir" -type f ! -perm -0004 -print -quit 2>/dev/null || true)"
    if [[ -n "$bad" ]]; then
      echo "ERROR: .next/static file not readable by nginx: ${bad}" >&2
      return 1
    fi
    echo "Normalized .next/static permissions for nginx: ${static_dir}"
  }
fi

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

# Give the delayed post-deploy crawler monitor a bounded window beginning here.
POST_DEPLOY_MONITOR_STATE="${APP_DIR}/var/monitor/crawler-post-deploy-${DEPLOY_SHA}.json"
mkdir -p "$(dirname "$POST_DEPLOY_MONITOR_STATE")"
printf '{"until":%s000}\n' "$(date +%s)" >"$POST_DEPLOY_MONITOR_STATE"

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

# Fetch and validate before touching the running checkout or build.
if [[ "$(git rev-parse --is-shallow-repository)" == true ]]; then
  git fetch --unshallow origin
fi
git fetch origin "+refs/heads/$BRANCH:refs/remotes/origin/$BRANCH"
git cat-file -e "$DEPLOY_SHA^{commit}"
git merge-base --is-ancestor "$DEPLOY_SHA" "refs/remotes/origin/$BRANCH"
PREVIOUS_SHA="$(git rev-parse HEAD)"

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

# nginx serves /_next/static from disk as www-data; 700 dirs in the artifact
# turn every CSS/JS/font into 403 (incident 2026-12-21). Assert before swap.
ensure_next_static_readable_deploy "${WEB_NEXT_STAGE}/static"

INCOMING_BUILD_ID="$(cat "${WEB_NEXT_STAGE}/BUILD_ID")"
echo "Incoming BUILD_ID=${INCOMING_BUILD_ID}"
test "$INCOMING_BUILD_ID" = "$EXPECTED_BUILD_ID" || { echo 'ERROR: incoming BUILD_ID mismatch'; exit 1; }
test "$(cat "$WEB_NEXT_STAGE/DEPLOY_SHA")" = "$DEPLOY_SHA" || { echo 'ERROR: artifact SHA mismatch'; exit 1; }
# Resolve the incoming commit independently before altering the running checkout.
test "$(git rev-parse "$DEPLOY_SHA^{commit}")" = "$DEPLOY_SHA"

# Preserve untracked files that the target commit is about to add. Editorial
# apply/verification runs can leave their audit JSON and scripts in the
# production checkout; git checkout must not silently discard those records.
preserve_checkout_conflicts() {
  local preserve_root="${APP_DIR}/var/deploy-preserved/${DEPLOY_SHA}"
  local relative source destination destination_dir source_real
  local count=0

  echo "Checkout conflict audit before preserving production files"
  df -hT / "$APP_DIR"
  for service in nginx "$WEB_SERVICE" "$API_SERVICE"; do
    printf 'service %s: ' "$service"
    systemctl_deploy is-active "$service" 2>/dev/null || true
  done

  if [[ -L "${APP_DIR}/var" || -L "$preserve_root" ]]; then
    echo "ERROR: deploy preservation path is a symlink; refusing to move production files" >&2
    return 1
  fi
  mkdir -p "$preserve_root"
  chmod 700 "${APP_DIR}/var/deploy-preserved" "$preserve_root"

  while IFS= read -r -d '' relative; do
    source="${APP_DIR}/${relative}"
    [[ -e "$source" || -L "$source" ]] || continue
    git ls-files --error-unmatch -- "$relative" >/dev/null 2>&1 && continue

    if [[ -L "$source" || ! -f "$source" ]]; then
      echo "ERROR: untracked checkout conflict is not a regular file: $source" >&2
      return 1
    fi
    source_real="$(realpath -m -- "$source")"
    if [[ "$source_real" != "$source" ]]; then
      echo "ERROR: untracked checkout conflict resolves through a symlink: $source → $source_real" >&2
      return 1
    fi

    destination="${preserve_root}/${relative}"
    destination_dir="$(dirname "$destination")"
    mkdir -p "$destination_dir"
    if [[ -L "$destination_dir" || -e "$destination" || -L "$destination" ]]; then
      echo "ERROR: preservation destination already exists or is a symlink: $destination" >&2
      return 1
    fi
    if [[ "$(stat -c '%d' -- "$source")" != "$(stat -c '%d' -- "$destination_dir")" ]]; then
      echo "ERROR: source and preservation destination are on different filesystems: $source" >&2
      return 1
    fi

    du -h -- "$source"
    mv -- "$source" "$destination"
    echo "Preserved untracked file: $source → $destination"
    count=$((count + 1))
  done < <(git ls-tree -r --name-only -z "$DEPLOY_SHA")

  echo "Preserved untracked checkout conflicts: $count"
}

preserve_checkout_conflicts

# Next.js rewrites this tracked, generated file during builds on the host. Reset
# only that generated drift so the subsequent checkout can switch to the artifact
# commit; leave all other local files untouched.
git restore --source=HEAD --staged --worktree -- apps/web/next-env.d.ts
git checkout --detach "$DEPLOY_SHA"
test "$(git rev-parse HEAD)" = "$DEPLOY_SHA"
# Restore tracked Next venue images from this release. The persistent nginx
# image root is checked separately and is never hydrated from legacy apps/public.
git restore --source="$DEPLOY_SHA" --staged --worktree -- apps/web/public/images/venues
ensure_public_assets_deploy

# Enum expands (TEMPLE/BUS …) require a fresh Prisma client on MSK before API restart.
# Restart alone is not enough: node_modules/@prisma/client stays stale and
# `kind: { in: […, TEMPLE] }` 500s the whole /api/public/venues surface.
if [[ -f package.json ]]; then
  if command -v pnpm >/dev/null 2>&1; then
    # Production node_modules are root-owned; run pnpm as root so it does not
    # try to relink the workspace as deploy and fail on EACCES.
    sudo -n env CI=true pnpm db:deploy
    echo "Prisma migrations deployed"
    sudo -n env CI=true pnpm db:generate
  else
    npx --yes prisma generate --schema packages/db/prisma/schema.prisma
  fi
  echo "Prisma client regenerated for API"
fi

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
rm_rf_deploy "${WEB_NEXT_DIR}/cache" || true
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

if ! git diff --quiet "$PREVIOUS_SHA" "$DEPLOY_SHA" -- apps/backend packages/db packages/contracts package.json pnpm-lock.yaml \
  && systemctl_deploy is-active --quiet "$API_SERVICE" 2>/dev/null; then
  systemctl_deploy restart "$API_SERVICE"
  echo "Restarted ${API_SERVICE} after git sync (backend TS may have changed)"
fi

systemctl_deploy reset-failed "$WEB_SERVICE" 2>/dev/null || true
if ! systemctl_deploy start "$WEB_SERVICE"; then
  echo "WARN: web start failed; checking home before rollback"
fi

purge_nginx_proxy_cache
WEB_READY=0
for _i in 1 2 3 4 5 6 7 8 9 10; do
  sleep 2
  if [[ "$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' "http://127.0.0.1:${WEB_PORT}/robots.txt" || true)" == 200 ]]; then
    WEB_READY=1
    echo "Primary Next robots HTTP 200"
    break
  fi
done
if [[ "$WEB_READY" -ne 1 ]]; then
  echo "ERROR: health not OK after swap — restoring .next.prev if present"
  if [[ -f "${WEB_NEXT_PREV}/prerender-manifest.json" && -f "${WEB_NEXT_PREV}/BUILD_ID" ]]; then
    systemctl_deploy stop "$WEB_SERVICE" 2>/dev/null || true
    rm_rf_deploy "${WEB_NEXT_DIR}"
    mv "${WEB_NEXT_PREV}" "${WEB_NEXT_DIR}"
    git checkout --detach "$PREVIOUS_SHA"
    ensure_public_assets_deploy
    systemctl_deploy start "$WEB_SERVICE" || true
    finish_web_handoff || true
    echo "Restored BUILD_ID=$(cat "${WEB_NEXT_DIR}/BUILD_ID")"
  fi
  exit 1
fi

# The old build is still serving through the shadow upstream at this point.
# Populate the incoming build's highest-traffic route cache before moving public
# traffic back to it. Keep this best-effort: a slow catalog/API must not strand
# users on the shadow or turn a successful deploy into a rollback.
echo "Warming incoming build while shadow continues serving..."
HUB_WARM_OUTPUT=''
HUB_WARM_STATUS=0
if [[ -f "$APP_DIR/scripts/warm-hub-pages.mjs" ]]; then
  if HUB_WARM_OUTPUT="$(DAIBILET_WEB_PORT="$WEB_PORT" WARM_FETCH_TIMEOUT_MS="${DEPLOY_WARM_TIMEOUT_MS:-30000}" \
    node "$APP_DIR/scripts/warm-hub-pages.mjs" 2>&1)"; then
    :
  else
    HUB_WARM_STATUS=$?
  fi
  printf '%s\n' "$HUB_WARM_OUTPUT"
else
  HUB_WARM_STATUS=127
fi
HUB_WARM_SUMMARY="$(printf '%s\n' "$HUB_WARM_OUTPUT" | sed -n 's/^warm-hub-pages done: /hub=/p' | tail -n 1)"

EVENT_WARM_OUTPUT=''
EVENT_WARM_STATUS=0
if [[ "${DEPLOY_WARM_TOP_EVENTS:-1}" == "1" && -f "$APP_DIR/scripts/warm-top-event-pages.mjs" ]]; then
  if EVENT_WARM_OUTPUT="$(DAIBILET_WEB_PORT="$WEB_PORT" EVENT_SSG_TOP_N="${DEPLOY_WARM_EVENT_COUNT:-40}" \
    WARM_CONCURRENCY="${DEPLOY_WARM_EVENT_CONCURRENCY:-2}" \
    WARM_TIMEOUT_MS="${DEPLOY_WARM_EVENT_TIMEOUT_MS:-15000}" \
    node "$APP_DIR/scripts/warm-top-event-pages.mjs" 2>&1)"; then
    :
  else
    EVENT_WARM_STATUS=$?
  fi
  printf '%s\n' "$EVENT_WARM_OUTPUT"
elif [[ "${DEPLOY_WARM_TOP_EVENTS:-1}" != "1" ]]; then
  EVENT_WARM_STATUS=0
else
  EVENT_WARM_STATUS=127
fi
EVENT_WARM_SUMMARY="$(printf '%s\n' "$EVENT_WARM_OUTPUT" | grep -E '^\{"ok":' | tail -n 1 || true)"
echo "DEPLOY_WARMUP ${HUB_WARM_SUMMARY:-hub=unavailable} events=${EVENT_WARM_SUMMARY:-skipped} hub_status=${HUB_WARM_STATUS} event_status=${EVENT_WARM_STATUS}"
(( HUB_WARM_STATUS == 0 )) || echo "Warning: incoming hub warm failed; continuing handoff"
(( EVENT_WARM_STATUS == 0 )) || echo "Warning: incoming event warm failed; continuing handoff"

finish_web_handoff

# Keep rollback build files, but never retain its regenerable runtime cache.
rm_rf_deploy "${WEB_NEXT_PREV}/cache"
rm_rf_deploy "${WEB_NEXT_PREV}/server/route-cache"

curl -fsS -o /dev/null -w "smoke / =%{http_code}\n" -H "Cache-Control: no-cache" "http://127.0.0.1:${WEB_PORT}/" || true

# Drop HTML soft-404 / ISR poison from nginx proxy_cache (only caches 200).
purge_nginx_proxy_cache

echo "Artifact swap complete → BUILD_ID=$(cat "${WEB_NEXT_DIR}/BUILD_ID") HEAD=$(git rev-parse --short HEAD)"

if [[ -n "${DEPLOY_MARKER:-}" ]]; then
  MARKER_URL="${DEPLOY_MARKER_URL:-https://daibilet.ru/venues/klub-alekseya-kozlova}"
  [[ "$MARKER_URL" =~ ^https://daibilet\.ru/[^?#]*$ ]] || { echo 'ERROR: marker_url must be a daibilet.ru path without query or fragment'; exit 1; }
  HTML_FILE="$(mktemp)"
  curl -fsS --max-time 30 -H 'Cache-Control: no-cache' "${MARKER_URL}?deploy=$DEPLOY_SHA" > "$HTML_FILE"
  if ! grep -Fq -- "$DEPLOY_MARKER" "$HTML_FILE"; then
    rm -f "$HTML_FILE"
    echo "ERROR: marker absent at $MARKER_URL (no automatic rollback)"
    exit 1
  fi
  rm -f "$HTML_FILE"
fi
