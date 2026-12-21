# DAIBILET DTO Decomposition — handoff for 9 December

## Status

- Integration branch: `codex/dto-decomposition-integration-20261205`.
- Baseline: PR #100 frozen at `6479dacd937ce49c5a6995b34320e161652db686`.
- Optimized: integration commit `4d46c8b64daab895b77d48861bc22434ccb62210` (PR #101 read model plus the city pilot and the date-facet parity fix).
- Only block 1 `ABBA` completed: four 300-second profiles, eight clients, and 30 snapshot revisions per run. The 16 scheduled runs in blocks 2–5 were canceled. Run 05 briefly started during cancellation but did not complete a profile; runs 06–20 never started.
- The disposable PostgreSQL container, API container, network, and per-run package volume were removed. Raw benchmark artifacts were retained.
- Backend suite: 348 passed, 0 failed. Typecheck and the targeted date-facet regression test passed.
- Merge HOLD. No production/staging access, deployment, or merge was performed.

## Block 1 findings

The seven semantic response hashes matched in all four runs. This includes the full date range query; the original run exposed a facet mismatch because compact slot previews were reapplied after full SQL availability. Commit `4d46c8b64` fixes that case by treating the SQL-filtered candidates as already date-filtered. All 12 optimized sequential/parallel city-cache observations passed: the read model was available and the typed DTO snapshot cache remained unloaded during the city-only probes.

| Indicator | Baseline median | Optimized median | Change |
|---|---:|---:|---:|
| API RSS peak | 880.8 MiB | 640.1 MiB | −27.3% |
| API PSS peak | 852.1 MiB | 607.8 MiB | −28.7% |
| API heapUsed peak | 341.4 MiB | 157.5 MiB | −53.8% |
| Worker RSS peak | 323.3 MiB | 351.9 MiB | +8.8% |
| Worker PSS peak | 265.5 MiB | 303.0 MiB | +14.1% |
| Synchronized API + worker RSS indicator | 1,294.1 MiB | 1,356.7 MiB | +4.8% |
| Synchronized API + worker PSS indicator | 1,106.8 MiB | 1,070.5 MiB | −3.3% |

The synchronized pair values are process-profile indicators, not an exact host physical-memory total. Cgroup memory was unavailable in the summary and remains mandatory for operational acceptance. The reduction in API memory did not translate into lower RSS for the combined pair; one ABBA block is insufficient to establish a repeatable system-wide saving.

Route p95 medians were 26.5→73 ms for `/api/public/events`, 32→11 ms for EventPage, 32→10.5 ms for city, and 32.5→10.5 ms for venues. This single block shows a notable global events latency regression and requires investigation before acceptance. Thirty revision cycles passed in each run; median no-op and single-entity end-to-end times were about 13 seconds in both variants.

## Cache and startup caveat

Read-model cache accounting is serialized file size (about 3.3 MiB for the observed partitions and facet file), not JS object size. City-probe heap samples were about 68.2–68.3 MiB optimized versus about 78.6–79.0 MiB baseline; those samples describe the probe state only.

The harness deliberately disabled startup warmups to isolate the city-only probe. Its `snapshotCache.loaded=false` observation therefore does not prove production-like startup/warmup behavior. Later, the global catalog route populated the legacy `dto.js` cache with all 3,852 sessions and reused legacy indexes. The benchmark did not sample city read-model cache state again after this route. Whether the full legacy cache and the read-model partitions/facets remain resident together after global-route warmup is unresolved and blocks the no-unnecessary-duplication acceptance claim.

## Artifacts

- Summary table and per-block metrics: [dto-decomposition-phase2-block1-benchmark.md](dto-decomposition-phase2-block1-benchmark.md).
- Raw synchronized samples, driver records, summaries, API logs, fixture fingerprints, and the partial run 05 folder were preserved under `D:\coding\_scratch\2026-12-04\data-lifecycle-benchmark-infra\work\data-lifecycle-benchmark\phase2-city-20261205h\`.
- Fixture source snapshot SHA-256: `b87c6ce71d6cd141f5487ffb67e79ed6238e6974ff5b2650e70a7065b452195e`.
- Fixture fingerprint: `67b23f86d240d5557a1ce6f6c899044b8b411ef43fe90b65ec5580a69f8591cc`.

## Resume on 9 December

1. Review the full block 1 report and raw traces, including the 3.3% PSS indicator change versus the 4.8% RSS indicator increase.
2. Resolve how global catalog requests populate and retain the legacy full-catalog cache alongside the city read model; add post-route cache observations before making a duplication claim.
3. Investigate the global `/api/public/events` p95 regression.
4. Decide whether to resume the remaining four ABBA/BAAB blocks after the instrumentation gaps are addressed. The canceled runs are not results and must not be counted.
5. Validate cgroup working-set collection before final resource acceptance.

Do not merge or deploy before the Phase 2 acceptance criteria are met. Production and staging remain out of scope.
