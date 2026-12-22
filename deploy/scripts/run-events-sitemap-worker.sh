#!/usr/bin/env bash
# Run only under the separately authorized dedicated worker unit. No API or Web restart.
set -euo pipefail
umask 077
: "${DAIBILET_SITEMAP_WORKER_GO_FILE:=/etc/daibilet-sitemap/worker.enabled}"
test -f "$DAIBILET_SITEMAP_WORKER_GO_FILE"
release=/opt/daibilet-sitemap/release
root=/var/lib/daibilet-sitemap/attempts
test -x "$release/apps/web/node_modules/.bin/tsx"
test -f "$release/apps/web/scripts/capture-prepared-events-source.sql"
test -f /etc/daibilet-sitemap/release-manifest.json
test -f /etc/daibilet-sitemap/release-pin.txt
test -f /etc/daibilet-sitemap/source-renderer.mjs
# These independently provisioned, authenticated, restricted services are a hard
# preflight gate. Never send the raw cut or reuse a stale candidate if unavailable.
for unit in capture render attest transfer; do
  systemctl cat "daibilet-events-sitemap-${unit}@.service" >/dev/null
done
test -d "$root"
exec 9>/var/lib/daibilet-sitemap/worker.lock
flock -n 9 || { echo 'Events sitemap worker already running' >&2; exit 1; }
attempt="$(date -u +%s%N)"
[[ "$attempt" =~ ^[0-9]{10,20}$ ]]
mkdir -m 0700 -- "$root/$attempt"
chown daibilet-sitemap:daibilet-sitemap "$root/$attempt"
# One and only one capture. Each oneshot must be successful before proceeding.
for unit in capture render attest transfer; do
  systemctl start "daibilet-events-sitemap-${unit}@$attempt.service"
done
printf '{"event":"prepared_events_sitemap_worker_complete","attempt":"%s"}\n' "$attempt"
