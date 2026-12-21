# Prepared legacy Landings XML (opt-in, not a deployment recipe)

This change only serves an already approved stock legacy payload from
`/sitemaps/landings.xml` and its extensionless alias. No feature is active by
default. No route, matching rule, seasonal calendar, URL order, or `lastmod`
is changed. The existing `landings-v2` builder, its three providers and both
of its aliases are intentionally untouched.

## Trust and rollback

Use the same frozen authoritative input generation for both captures; the
independently accepted receipt binds that input fingerprint, chunk
`landings`, output digest and byte/URL counts, and a lease of at most 15
minutes. Its filename is supplied through a distinct authority path.
Prepare with the local `stage-prepared-landings-xml.mjs` command only after
explicit offline opt-in, passing independently captured stock and alias
responses. The staging command validates both bodies and writes an
immutable digest file without updating the authority. It is not an
authority issuer. Live issuance, allowed writers, and the freeze need their
own independent acceptance.

Only after that acceptance can an authorized operator atomically promote
the authority file and enable the reader. The reader never falls back to a
fresh catalog/API/SQL rebuild if enabled but invalid; it returns 503/no-store.
Renew before expiry; an unexpected expiry is visible rather than a silent
return to heavy demand traffic. Roll back with an independently valid
previous receipt and immutable bytes, or explicitly remove the opt-in to
restore stock behavior; do not widen the authority lease. Verify edge stale
policy separately; cached known-good 200s may outlive origin failures via
nginx stale fallback.

## Evidence

- December 20 local archive: legacy 79 unique URLs / 11,432 bytes; v2 74 /
  10,438 bytes. Both have zero lastmods. Different hashes and route policies.
- Isolated source/reader exercise with archived bytes proved the legacy
  selector leaves v2 on its original path. No new production serving or
  claim about current alias HTTP, source revisions, or v2 speed.
- Focused tests: node --test apps/web/src/lib/prepared-landings-xml.test.mjs.

Earlier two-XML #170 showed 138 ms legacy MISS on its exact historical
archived Next→nginx fixture with API/DB unavailable. This narrowed candidate
has not repeated that full Next/edge benchmark.
