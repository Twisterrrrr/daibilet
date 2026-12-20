# Archive of the city catalog read-model experiment (PR #104)

This is historical benchmark evidence only. Do not ship the implementation from the old PR. The pilot was not accepted for production; this archive changes no runtime, deployment scripts, timers, or CI.

- [Phase 1 process profile](catalog-dto-read-model-phase1-2026-12-05.md) and its [eight raw traces](artifacts/catalog-read-model-city-profile-2026-12-05/).
- [Pilot integration](dto-decomposition-city-pilot-integration.md), [phase 2 block 1 result](dto-decomposition-phase2-block1-benchmark.md), and [handoff/caveats](dto-decomposition-phase2-handoff-2026-12-09.md).
- [Phase 2 ABBA raw traces](artifacts/catalog-read-model-abba-2026-12-05.zip): four completed runs, 300 seconds each, eight clients, 30 revisions per run. Contains 264 original JSONL traces, four run manifests, the block manifest and two database fingerprints; the ZIP also includes checksums for each original entry. SHA-256 of ZIP: c5e58548c33138f77e17040267d754bf99e89e7fb15085ba8eac8c6cee11a0c7.
- The incomplete run 05 is not an observation. This archive excludes runtime source, SQL seed/fixture contents, full catalog, and unscreened API logs.

## What the city probe actually proved

For runs 02 and 03 (the optimized variant), each raw driver JSONL contains six city_cache_observation records. All 12 show ok=true, available=true, snapshotCache.loaded=false, and snapshotCache.itemCount=0 during the isolated city-only probes. The seven semantic query hashes agree across all four completed runs. These assertions can be recomputed directly from the driver files in the ZIP. Startup warmups were disabled; this does not prove that simultaneous caches stay bounded after normal startup or global catalog traffic.

## Why not merge the old implementation

Global Events p95 rose from 26.5 to 73 ms in this block. The API+worker synchronized RSS indicator rose 4.8%, while its PSS indicator fell 3.3%; neither substitutes for validated cgroup working-set evidence. Preserve the narrow city-only cache assertion as a test target. On a current baseline, also exercise default startup and city→global→city traffic, capture post-global cache residency, verify all semantics and require that global Events latency does not regress. No current performance or deployment claim follows from this archive.
