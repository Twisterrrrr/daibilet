# Catalog DTO read model — Phase 1 local implementation

Date: 2026-12-05
Branch: `codex/catalog-dto-decomposition-20261205`
Base: `89a75972a74d0a68e3d70ea73d824b5d64f7017c` (`origin/feat/next-monorepo`, after documentation closeout PR #99)

## Scope

This change adds an isolated immutable catalog read model alongside snapshot v3. It does not change the current API routes, worker schedule, v3 publication, API cache ownership, Next.js, or production/staging. The legacy snapshot remains the current runtime path and rollback source while the API integration contract is reviewed separately.

The format stores final grouped session DTOs once in a canonical geographic partition, a compact alias-to-partition index, and a global compact facet-candidate projection. A city read resolves one manifest revision, leases that revision, loads only the partition(s) selected by the alias index plus the compact global candidate file, verifies their checksums and counts, then releases the lease. It does not load the full session DTO arrays for other cities.

`apps/backend/src/catalog-read-model.ts` implements:

- immutable `revisions/<revisionId>/` directories and a schema-versioned manifest;
- per-file SHA-256, byte length, row counts, source snapshot version/time, and dependency metadata;
- atomic replacement of the single `current.json` pointer after the revision is fully written;
- validation before reads and rollback to a retained, checksum-verified revision;
- short reader leases and bounded revision pruning that skips live readers;
- city alias resolution without duplicating a session into every alias partition;
- compact global candidates for the fields needed by catalog filters and conditional facets.

The read model uses a local coordination lock for publication, lease creation, rollback, and pruning. Integration must call it from the existing coordinated DTO rebuild path (`43d67cc5e`) and must not add a second timer/cron/worker entrypoint.

## Local fixture and format size

The experiment used the local v3 catalog snapshot pinned by the existing PR #93 fixture builder. Its SHA-256 was `b87c6ce71d6cd141f5487ffb67e79ed6238e6974ff5b2650e70a7065b452195e`; it contained 3,852 sessions and was 22,544,417 bytes. The snapshot itself was not copied into this branch or the report artifacts.

| Measure | Value |
|---|---:|
| Source sessions | 3,852 |
| Canonical city partitions | 187 |
| Complete decomposed revision | 24,813,813 bytes |
| Moscow partition sessions | 1,161 |
| Moscow partition file | 6,222,585 bytes |
| Global facet-candidate file | 4,594,076 bytes |
| Files read for the Moscow city view | 10,816,661 bytes |
| Read reduction vs full snapshot | 52.0% |

The complete revision is 10.1% larger on disk than the source v3 JSON because it stores city partitions and an additional compact global projection. The first result is therefore reduced city-read bytes and object materialization, not reduced total disk size.

## Short Linux A/B resource profile

The existing PR #93 Linux `sample-processes.sh` collector was reused at 250 ms. Baseline A read and retained all 3,852 snapshot DTOs. B read the Moscow partition and all 3,852 compact facet candidates. Each fresh Linux Node 22.13.1 container ran for eight seconds after loading; sequence was A-B-B-A. The containers had no network and used the same source snapshot and read-model revision.

| Metric | A: full v3 snapshot | B: city partition + compact facets | Change |
|---|---:|---:|---:|
| Mean sampled RSS | 149.85 MiB | 109.84 MiB | −26.7% |
| Peak sampled RSS | 155.55 MiB | 116.70 MiB | −25.0% |
| Mean sampled PSS | 148.66 MiB | 108.61 MiB | −26.9% |
| Peak sampled PSS | 154.39 MiB | 115.98 MiB | −24.9% |
| HeapUsed after GC | 37.18 MiB | 22.92 MiB | −38.3% |
| RSS after GC | 119.87 MiB | 111.70 MiB | −6.8% |
| External after GC | 7.41 MiB | 7.42 MiB | +0.01 MiB |
| Process CPU through the profile | 610.8 ms | 460.7 ms | −24.6% |

The Linux sampler's cgroup `memory.current` values were inconsistent with the sampled process PSS in the B runs (cgroup current/peak was below process PSS). Those cgroup values are retained in the raw series but excluded from conclusions. This isolated one-process profile is not an API+worker benchmark: it has no HTTP load, no worker rebuild, no API cache adoption, and no full-route filtering/facet execution.

Raw JSONL and Node memory records are in [`artifacts/catalog-read-model-city-profile-2026-12-05/`](./artifacts/catalog-read-model-city-profile-2026-12-05/). They contain process metrics only, not catalog record contents.

## Correctness and current boundary

The reader preserves exact `matchesCatalogCity` behavior: its alias index may select candidate partitions, then the stored session fields are checked using the current city/name/destination/slug matching rules. Final grouped DTO objects are written unchanged into exactly one canonical partition, preserving group IDs, EventPage fields, venue associations, open-date flags, and cross-source grouping data.

The focused tests cover city matching/alias resolution, compact projection contents, atomic revision switching, a reader pinning an old revision during publication, safe pruning after lease release, last-known-good behavior after a rejected publication, checksum rejection, and rollback.

The API route does not yet consume the new reader. In particular, explicit `from`/`to` date filters currently use SQL against full EventSession availability; the compact candidate projection only contains the slot previews present in the source DTO. Before API route parity can be claimed, the read model builder must receive or construct the complete date/availability index needed for those filters, and the existing query/facet/sort pipeline must be reused through the API integration boundary. No business semantics have been changed to make partitioning easier.

## Validation and next acceptance

- `pnpm --filter @daibilet/backend typecheck` — passed.
- `pnpm --filter @daibilet/backend exec tsx --test src/catalog-read-model.test.ts` — 4 passed.
- Full backend suite and PR #93 API+worker benchmark — not run as part of this isolated reader probe.
- Production/staging and deployment — not used.

Next, coordinate the API reader interface with the API agent. Its integration acceptance must compare complete city response DTOs against the existing route across filters, facets, pagination, sorting, date ranges, EventPage links, open-date products, region folding, and cross-source identity. Then rerun the PR #93 full Linux API+worker comparison before beginning differential updates or retiring snapshot v3. The historical RSS 2.48 GiB root cause remains unresolved and is not implicated by this experiment.
