# City-hub readiness gate (#142)

Status: HOLD; keep ready-index mode off. This is an isolated verification fixture, not a release. No deployment, refresh, or feature flag changes were made.

Run `node --experimental-vm-modules deploy/preview/city-hub-venues/test-city-readiness-lifecycle.mjs` from the repo. It loads the actual TypeScript DTO module and uses a fake clock and a stubbed dependency graph. An optional absolute source-file argument permits testing a pinned release copy without mounting or contacting production. Current Git `893cec70e` and the locally retained exact release implementation both pass all five cases.

| Check | Expected and observed in fixture |
| --- | --- |
| Startup/incomplete index | Fail closed until catalog, venue projection, and a non-stale directory exist. An unknown city returns null only once ready. |
| Catalog adoption | A new catalog identity cannot reuse the old directory or page cache; after warm, the directory corresponds to the new catalog. |
| Venue TTL boundary | At exactly five minutes the prepared venue gate rejects. Simulating the warmer returning stale soft-SWR rows cannot make it ready. New projection restores scoped lookup. |
| Concurrent city lookups | Two callers of the same city share one build; a separate city resolves only its own key. Request-side national catalog fallback and venue warmup are prohibited by the fixture. |
| Invalidation / concurrent adoption | Same-identity soft invalidation permits last good scoped output while rebuilding. A pending build with a changed catalog or venue identity cannot install its result. |

The fixture does not prove that venue and catalog artifacts were produced from the same database epoch: #142 validates component identities did not change during the request, and binds the destinations directory to the catalog identity, but the separate venue reader has no comparable epoch. Real city payload, HTTP status mapping, normal warmup/load, and rollback must be exercised in the next stage.

## Next isolated acceptance, before enabling anything

1. Make one small publisher/refresh owner emit a generation manifest for destination index/by-ID references, prepared venue projection and destinations directory, with source epochs, snapshot/hash pairing, expiry, and a bounded previous generation. Use verified off-request refresh, not a new MSK timer. Existing SWR call can return stale rows while background rebuild runs; only an awaited fresh-ready result can promote.
2. Seed two generations on the same archive. Explicitly block old-venue/new-catalog pairing, verify artifact checks/expiry, failure preservation, generation swap, restart, and rollback with bounded overlap. Test city → global → city and default warmup; measure heap, RSS/PSS, cgroup and latency. Qualified narrow city requests may perform bounded city lookups, but never national fallback. Measure actual 200/404/503 and content parity before using the mode.
3. Cover Moscow aliases, St Petersburg, smaller cities, and missing keys. Region scope is separate: the archive had 0/471 `City.regionId` and 5 published venues with no cityId. Require reviewed editorial membership/alias mapping and region endpoint parity before extending indexing to regions.

## Evidence appendix: do not compare unlike measurements

| Surface | Confirmed evidence | What is not established |
| --- | --- | --- |
| Home #139 | Exact Web deploy marker; local 40-cover timeout fixture started and aborted 4 HEADs, max concurrency 4, no warm network calls; 54.5 ms observed with artificial 45 ms budget. | Live page timing or before/after TTFB. |
| EventPage #138 | Related-candidate stage, 12/12 exact. SPB 186–308→167–195 ms (one sample slower), Moscow 69–81→55–59 ms, Kazan 58–69→43–53 ms. | Full EventPage live latency and memory improvement. |
| Blog #141 | Exact Web deploy marker; instrumented fixture 7 consumers → 5 city reads, shared failures and no cross-build cache retention. | Live HTML latency. |
| City hubs #142 | Ready-index mode OFF; staged pure venue projection 7/7; earlier mixed full-payload stage 6/7 (Moscow lacked 16 venues); subsequent isolated Moscow 196/196 is not proof for all cities. | Live ON timing, normal refresh and global-route overlap. |
| Places #140 | Live scoped release confirmed separately; exact staged list fixture 6/6 equal. Cold St Petersburg 8.1–8.5→2.04–2.05 s; Moscow 6.1–6.3→about 2 s; Kazan 199–222→166–169 ms. | A comparable live before/after series. |
| Places suggest | Earlier staged bounded result: SPB 13.05→2.45 s, Moscow 408→74 ms, Kazan 390→45 ms. | These are not equality checks or final live timings. |
| Places piers | Earlier SPB stage 12.81→1.52 s, same 32 results counted but ordering differed (0/1 exact parity). | No claim of final parity or performance from that pilot. |
| Places map | Prepared projection fixture: 48/48, 1,569 pins / 296,416 bytes, zero pagination DB reads, 0.083 ms maximum local read, 200→503→200 fail-closed/recovery. | #140 live default path differs; fixture speed is not live map/HTTP latency. |
