#!/usr/bin/env bash
set -euo pipefail
: "${DAIBILET_PREPARED_EVENTS_SITEMAP_DIR:?serving bundle root required}"
: "${DAIBILET_PREPARED_EVENTS_SITEMAP_SCOPE:?scope required}"
inbox=/var/lib/daibilet-sitemap/inbox
release=/etc/daibilet-sitemap
cd /opt/daibilet-sitemap/release/apps/web
tsx=./node_modules/.bin/tsx
test -x "$tsx"
# Bound work per poll to one fully transferred attempt. Old or invalid generation
# never overwrites pointer. Keep evidence; no auto cleanup/force rollback here.
for d in "$inbox"/[0-9]*; do
 [[ -d "$d" && ! -L "$d" && "${d##*/}" =~ ^[0-9]{10,20}$ ]] || continue
 [[ -f "$d/READY" && ! -L "$d/READY" ]] || continue
 if "$tsx" scripts/authenticated-prepared-events-transfer.ts receive "$d" "$DAIBILET_PREPARED_EVENTS_SITEMAP_SCOPE" "$release/release-pin.txt" "$release/attestor.pub" "$d" "$DAIBILET_PREPARED_EVENTS_SITEMAP_DIR"; then
  mv -- "$d/READY" "$d/ACCEPTED"
 else
  mv -- "$d/READY" "$d/REJECTED"
  exit 1
 fi
 break
done
