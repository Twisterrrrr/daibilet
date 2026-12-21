#!/usr/bin/env bash
# Usage: deploy-verify.sh <full_sha> [literal_html_marker] [marker_url]
# MSK_SSH_TARGET defaults to msk-web; MSK_SSH_KEY_FILE selects a private key.
# BUILD_ID optionally enforces the exact CI build ID as well as the SHA.
set -euo pipefail
EXPECTED_SHA="${1:?usage: deploy-verify.sh <full_sha> [marker] [marker_url]}"
MARKER="${2:-}"
MARKER_URL="${3:-https://daibilet.ru/venues/klub-alekseya-kozlova}"
[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || { echo 'FAIL: full SHA required'; exit 1; }
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=15)
if [[ -n "${MSK_SSH_KEY_FILE:-}" ]]; then
  SSH+=(-i "$MSK_SSH_KEY_FILE" -o IdentitiesOnly=yes)
fi
TARGET="${MSK_SSH_TARGET:-${MSK_SSH_USER:+${MSK_SSH_USER}@}${MSK_SSH_HOST:-msk-web}}"
SERVER_INFO="$("${SSH[@]}" "$TARGET" 'set -eu; cd /opt/daibilet; cat apps/web/.next/BUILD_ID; echo; git rev-parse HEAD; cat apps/web/.next/DEPLOY_SHA')"
mapfile -t INFO <<< "$SERVER_INFO"
[[ ${#INFO[@]} -eq 3 && -n "${INFO[0]}" ]] || { echo 'FAIL: missing build metadata'; exit 1; }
printf 'Expected SHA: %s\nServer BUILD_ID: %s\nServer HEAD: %s\nArtifact SHA: %s\n' "$EXPECTED_SHA" "${INFO[@]}"
[[ "${INFO[1]}" == "$EXPECTED_SHA" && "${INFO[2]}" == "$EXPECTED_SHA" ]] || { echo 'FAIL: SHA mismatch'; exit 1; }
[[ -z "${BUILD_ID:-}" || "${INFO[0]}" == "$BUILD_ID" ]] || { echo 'FAIL: BUILD_ID mismatch'; exit 1; }
HTML_FILE="$(mktemp)"
trap 'rm -f "$HTML_FILE"' EXIT
HTTP="$(curl -sS --max-time 30 -H 'Cache-Control: no-cache' -o "$HTML_FILE" -w '%{http_code}' "https://daibilet.ru/?deploy=$EXPECTED_SHA")"
[[ "$HTTP" == 200 ]] || { echo "FAIL: home HTTP $HTTP"; exit 1; }
# Live HTML must reference immutable CSS that nginx actually serves from disk.
# 2026-12-21: home stayed 200 while 700-mode .next/static dirs returned 403 for
# every CSS/JS/font, so the site rendered unstyled behind a green deploy.
CSS_PATH="$(grep -oE '/_next/static/css/[A-Za-z0-9_-]+\.css' "$HTML_FILE" | head -n 1 || true)"
[[ -n "$CSS_PATH" ]] || { echo 'FAIL: no stylesheet link in home HTML'; exit 1; }
CSS_META="$(curl -sS --max-time 30 -o /dev/null -w '%{http_code} %{content_type}' "https://daibilet.ru${CSS_PATH}")"
case "$CSS_META" in
  200\ text/css*) ;;
  *) echo "FAIL: stylesheet ${CSS_PATH} => ${CSS_META} (expected 200 text/css)"; exit 1 ;;
esac
echo "PASS: stylesheet ${CSS_PATH} served as ${CSS_META}"
if [[ -n "$MARKER" ]]; then
  [[ "$MARKER_URL" =~ ^https://daibilet\.ru/[^?#]*$ ]] || { echo 'FAIL: marker_url must be a daibilet.ru path without query or fragment'; exit 1; }
  HTTP="$(curl -sS --max-time 30 -H 'Cache-Control: no-cache' -o "$HTML_FILE" -w '%{http_code}' "${MARKER_URL}?deploy=$EXPECTED_SHA")"
  [[ "$HTTP" == 200 ]] || { echo "FAIL: marker URL HTTP $HTTP"; exit 1; }
  if ! grep -Fq -- "$MARKER" "$HTML_FILE"; then
    echo "FAIL: literal marker missing: $MARKER at $MARKER_URL (no automatic rollback)"
    exit 1
  fi
fi
echo "PASS: deploy verified SHA=$EXPECTED_SHA BUILD_ID=${INFO[0]}"
