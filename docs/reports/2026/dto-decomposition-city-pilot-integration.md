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

Block 1 `ABBA` completed with four 300-second profiles and 30 revisions per run. All seven semantic hashes matched across the block, including full SQL date-range availability and facets. Twelve optimized city-cache observations passed, and the optimized typed snapshot cache stayed unloaded during the city-only probes. The full backend suite passed 348/348 against the disposable fixture. Backend typecheck and the date-facet regression test passed.

This is preliminary evidence only. The API+worker synchronized RSS indicator increased 4.8%, while the PSS indicator decreased 3.3%; cgroup measurements were unavailable. The global `/api/public/events` p95 increased from a 26.5 ms baseline median to 73 ms optimized in this block. Startup warmups were disabled by the harness, and a later global catalog route populated the legacy `dto.js` cache with all 3,852 sessions. Post-route overlap with the read-model caches was not sampled. See [the block 1 benchmark](dto-decomposition-phase2-block1-benchmark.md) and [the 9 December handoff](dto-decomposition-phase2-handoff-2026-12-09.md).

## Acceptance limits

Merge HOLD remains in effect. Blocks 2–5 were canceled on request and do not count as results. Do not merge until the remaining blocks are completed after resolving the startup/cache and global-route latency gaps, semantic parity holds, resource benefits are repeatable, and cgroup working-set collection is validated. Production/staging and deployment are outside this experiment.
