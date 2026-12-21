#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# shellcheck source=deploy-runtime.sh
source "$ROOT/deploy/scripts/deploy-runtime.sh"

WORK="$(mktemp -d)"
trap 'chmod -R u+rwX "$WORK" 2>/dev/null || true; rm -rf "$WORK"' EXIT

# 700 dirs / 600 files (restricted-umask artifact) must become nginx-readable.
STATIC="$WORK/.next/static"
mkdir -p "$STATIC/css" "$STATIC/chunks/app"
printf 'body{}' > "$STATIC/css/abc.css"
printf 'console.log(1)' > "$STATIC/chunks/app/x.js"
chmod 700 "$STATIC" "$STATIC/css" "$STATIC/chunks" "$STATIC/chunks/app"
chmod 600 "$STATIC/css/abc.css" "$STATIC/chunks/app/x.js"

ensure_next_static_readable_deploy "$STATIC" > "$WORK/out1"
grep -q '^Normalized \.next/static permissions' "$WORK/out1"
[[ "$(stat -c '%a' "$STATIC")" == 755 ]]
[[ "$(stat -c '%a' "$STATIC/css")" == 755 ]]
[[ "$(stat -c '%a' "$STATIC/css/abc.css")" == 644 ]]
[[ -z "$(find "$STATIC" -type d ! -perm -0005 -print -quit)" ]]
[[ -z "$(find "$STATIC" -type f ! -perm -0004 -print -quit)" ]]

# Idempotent on an already-normalized tree.
ensure_next_static_readable_deploy "$STATIC" > "$WORK/out2"
grep -q '^Normalized \.next/static permissions' "$WORK/out2"

# A missing static tree must fail loudly instead of passing silently.
if ensure_next_static_readable_deploy "$WORK/.next/missing-static" > "$WORK/out3" 2>&1; then
  echo 'FAIL: missing static tree was accepted' >&2
  exit 1
fi
grep -q 'ERROR: .next/static missing' "$WORK/out3"

echo 'PASS: deploy-runtime normalizes static permissions and rejects a missing tree'