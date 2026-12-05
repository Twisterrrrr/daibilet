# DTO Decomposition Phase 2 — City Pilot Integration

## Scope

This integration checkout combines the frozen typed query pipeline from PR #100 (`6479dacd937ce49c5a6995b34320e161652db686`) with the accepted read model from PR #101 (`0d9c9711517d2d96fc308835d50e673525a323bc`). PR #100's branch and worktree are not modified. The city read model is behind `DAIBILET_CATALOG_READ_MODEL_CITY_PILOT=1`, which is off by default.

## Integration contract

- `GET /api/public/events?city=...` enters the existing typed query builder through handler dependency injection. Requests without a city, refresh requests, missing revisions, unsupported snapshot versions, or read errors use the existing typed snapshot path.
- The reader lease pins one immutable revision while reading the city partition and global facet candidates. Query filters, conditional facets, sorting, pagination, and DTO mapping remain in the existing typed pipeline.
- Explicit `from`/`to` date availability still uses the existing full `EventSession` SQL query. For the pilot path, one SQL result is applied to city items and global facet candidates from the same read-model revision. Compact slot previews are not used as the availability source.
- The existing catalog worker publishes the read model from its already-built version 3 sessions in the same rebuild. No second worker or additional snapshot read is introduced. Publication failure logs and leaves the established DTO snapshot usable.
- Catalog warmup only loads the full snapshot when the catalog flag is enabled. The pilot suppresses catalog warmup to avoid loading both representations at startup. Other routes that explicitly consume the full catalog retain their existing behavior.

## Cache and memory accounting

Read-model cache limits are serialized JSON byte limits, not estimates of JS object size. The benchmark records partition/facet serialized-byte counters together with process RSS, PSS, V8 heapUsed/heapTotal, external, arrayBuffers, and CPU on the same 250 ms sample timeline. The driver adds sequential and parallel requests across several cities and three repeated cycles; raw observations are retained.

RSS from multiple processes is not reported as physical memory. API+worker RSS/PSS pairing is presented only as a synchronized process-profile indicator, not an exact physical total. Cgroup values are retained in raw time series but excluded from the preliminary comparison because the local Docker cgroup scope has not been validated; trusted cgroup working-set measurements remain required for final operational acceptance. The city-only probe runs immediately after the optimized worker publishes a revision and before any other endpoint warmup. It records whether API's complete snapshot cache was loaded; the optimized run must keep it unloaded throughout this probe.

## Verification status

Pending the committed integration benchmark. The backend typecheck passed. Focused city handler, warmup, read-model lifecycle/cache, and date-filter tests passed (25/25). The full backend suite reported 342 passing tests and four database-dependent failures because no PostgreSQL fixture was running; the failures were `ECONNREFUSED`/unavailable database, not assertion failures in the changed paths. The corrected PR #93 harness is configured to start both candidates through the typed API, exercise semantic parity hashes, collect city cache observations, and run the existing ABBA/BAAB profile.

## Acceptance limits

Do not merge until semantic parity hashes match for every ABBA block, the benchmark reports stable memory/latency behavior and bounded cache observations, and the remaining database-dependent backend tests pass against the disposable fixture. Production/staging and deployment are outside this experiment.
