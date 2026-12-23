#!/usr/bin/env bash
set -euo pipefail
umask 077
id="${1:?attempt required}"
[[ "$id" =~ ^[0-9]{10,20}$ ]]
: "${CREDENTIALS_DIRECTORY:?attestor credential not loaded}"
d=/var/lib/daibilet-sitemap/attempts/"$id"
app=/opt/daibilet-sitemap/release/apps/web
release=/etc/daibilet-sitemap
tsx="$app/node_modules/.bin/tsx"
test -x "$tsx"
args=("$d/cut/wire.ndjson" "$release/release-manifest.json" "$release/release-pin.txt" "$release/source-renderer.mjs")
cd "$app"
# A read-only source cut is reused; no second source connection. Independently repeat
# the stock/prepared rendering and staging, and derive pin only from that result.
"$tsx" scripts/render-prepared-events-cut.mjs "${args[@]}" "$d/independent-render"
"$tsx" scripts/stage-prepared-events-cut.ts "${args[@]}" "$d/independent-render" "$d/independent-stage"
node -e 'const fs=require("fs");const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));if(!/^[a-f0-9]{64}$/.test(p.current.manifestSha256))process.exit(1);fs.writeFileSync(process.argv[2],p.current.manifestSha256,{flag:"wx",mode:0o600})' "$d/independent-stage/pointer.json" "$d/independent-manifest-pin"
"$tsx" scripts/authenticated-prepared-events-transfer.ts attest "$d/candidate" "${DAIBILET_PREPARED_EVENTS_SITEMAP_SCOPE:?scope required}" "$release/release-pin.txt" "$CREDENTIALS_DIRECTORY/attestor.key" "$d/attestation" "$d/independent-manifest-pin"
