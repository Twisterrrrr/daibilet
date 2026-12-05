# Data lifecycle benchmark infrastructure

Versioned local-only infrastructure for comparing a clean baseline checkout with a clean optimized checkout. The scripts create a disposable PostgreSQL container on a private Docker network, load a deterministic synthetic fixture, fully recreate the schema between runs, and record a fingerprint of row counts and foreign-key relationships.

## Safety boundary

- No production or staging environment variables are inherited by benchmark containers. `DATABASE_URL` is constructed inside the launcher and must target `dlbench@pg:5432/daibilet`.
- PostgreSQL has no published ports, uses a private Docker network and tmpfs data directory, and receives a random local-only password.
- App containers have no host-published ports and use the same private network. Their catalog snapshot and lock are under `/tmp` in the disposable container.
- Fixture data uses synthetic labels and `benchmark.invalid` URLs. The builder reads only row counts and session counts from the local snapshot; it never copies titles, URLs, payloads, or tokens.
- The comparative benchmark is a separate explicit command. Creating and verifying a fixture does not launch API/worker or generate traffic. The private benchmark container enables preload-only `/__dlbench/ready` and `/__dlbench/revision` hooks. The runner waits until the API has adopted the seeded version 3 snapshot before starting the load profile; the revision hook invokes the normal API DTO refresh and returns only after the new snapshot is adopted into the API cache. This hook is disabled unless `DL_BENCH_ENABLE_TEST_HOOKS=1` and is not an application source change.

## Fixture v1

`fixture/build.mjs` requires the source snapshot SHA-256 pinned by default to `b87c6ce71d6cd141f5487ffb67e79ed6238e6974ff5b2650e70a7065b452195e`. It emits only a TSV of deterministic ordinals and slot counts plus a manifest. The resulting database contains 3,852 Event, 32,866 EventSession, 3,852 EventOffer, 226 City, 1,419 Venue, 3 EventPage and 3 EventPageEvent rows. All timestamps and synthetic values are fixed. The manifest records both the source snapshot and generated-fixture hashes.

To point at a different catalog snapshot, bump the fixture version and explicitly review/update the expected source SHA before generating a new fixture. Never place the source snapshot itself in this repository or output artifacts.

## Disposable database lifecycle (PowerShell host, Linux PostgreSQL)

```powershell
scripts/data-lifecycle-benchmark/db/create.ps1 `
  -SnapshotPath D:\coding\daibilet\var\cache\public-catalog-dto.json `
  -RunId phase11-check
scripts/data-lifecycle-benchmark/db/verify-reset.ps1 -RunId phase11-check
scripts/data-lifecycle-benchmark/db/destroy.ps1 -RunId phase11-check
```

`create.ps1` applies the repository's sorted Prisma migration SQL, loads the fixture, and saves a local run manifest and initial fingerprint under ignored `work/data-lifecycle-benchmark/<run-id>`. `reset.ps1` drops the full public schema, reapplies every migration, reloads the same versioned TSV, and writes a second fingerprint. `verify-reset.ps1` compares all counts and six relationship checksums. `destroy.ps1` removes only the exact `dlbench-<run-id>` container/network and its ephemeral credential; it leaves raw evidence in place. The unified runner creates the disposable database if absent and removes it in `finally` after the comparison; a pre-existing disposable database is reused and left for explicit cleanup.

## Linux memory collection

Build `linux/Dockerfile` as a Linux image for the API and its spawned worker. `preload-memory.mjs` writes per-process RSS, heapUsed, external, arrayBuffers and CPU deltas at 250 ms, and records worker stage events even though the app detaches worker stdio. `sample-processes.sh` resolves the current process's cgroup v2 directory from `/proc/self/cgroup` plus the cgroup2 mount entry in `/proc/self/mountinfo`; it does not assume `/sys/fs/cgroup` is the measured cgroup. An unresolved or unreadable cgroup is emitted as `null` and causes summary validation to fail. Each process sample records its cgroup path and device/inode identity. The collector samples only Node API/worker processes, reads their `/proc/<pid>/smaps_rollup` PSS/RSS, and records each selected PID's role. The worker role requires both the dedicated benchmark environment label and the rebuild script in its command line, so the label inherited by API does not classify API as worker. API and worker process sums are built only from rows with the same proc-sampler timestamp; V8 samples are attached only when their timestamp is within 125 ms of that process sample. The API-container cgroup `memory.current`, `memory.peak` and CPU usage are reported per sample and are the container-level measure. RSS sums remain process RSS sums, not a physical-memory total. The cgroup scope is the API container (API + detached worker + sampler); the load driver runs in its own container. Raw JSONL must be retained without downsampling.

The summarizer regression checks run with `node --test scripts/data-lifecycle-benchmark/run/summarize-run.test.mjs`. They verify exact API/worker timestamp pairing and reject two samples that merely fall into the same 250 ms bucket.

Stage event records include each `public_catalog_rebuild_stage_started`/completion memoryStart, memoryPeakSampled and memoryEnd, plus snapshot read/JSON parse, previous-snapshot read, snapshot JSON serialization, temp-file write and atomic publication events. The Linux preload measures snapshot read and parse directly against the configured snapshot path.

## Comparison protocol

`run/sequence.mjs` generates five four-run blocks by default: ABBA, BAAB, ABBA, BAAB, ABBA (20 total runs, 10 per version). For every run: full database reset; start one API; eight independent sequential clients; run 5–10 minutes of the same route mix; perform 20–30 serial revisions cycling EventPage, City and Venue, alternating true no-op SQL updates and one-row value changes; force the normal API refresh path and wait for publication/adoption. Before load starts, the runner confirms API `builtAt` is at least the seeded snapshot timestamp. Each entity update then waits for a strictly newer API cache `builtAt`, snapshot version and catalog row count before proceeding; the private hook retries up to three times if a detached worker lock race returns stale cache. Save driver output, API stdout, per-process JSONL, PSS/cgroup JSONL, stage events and run metadata. The runner must stop on any HTTP error, missing expected sample/stage, failed reset fingerprint, nonzero worker exit or mismatched fixture SHA.

The source API binds loopback by default. The benchmark-only `start-api.mjs` calls its exported `startServer({host:'0.0.0.0'})` so the driver can reach it on the private network; no host port is published.

## Status of benchmark execution

Infrastructure acceptance is a clean create-from-scratch, full schema reset, second identical fingerprint, and a Linux collector self-check. The harness implements these checks; comparative benchmark execution is a separate step after the infrastructure review.

## Running the comparison (later phase only)

After infrastructure review, run `run/run-benchmark.ps1` with a local snapshot and clean, committed baseline and optimized checkout paths. Defaults produce five ABBA/BAAB blocks (20 runs total) with 300-second profiles and 30 revisions; use `-DurationSeconds 600` for ten minutes. The runner creates the disposable DB from the pinned snapshot when absent, refuses dirty checkouts, identical commits, checkout `.env` files or registry credentials, a non-internal database network, and a DB container with published ports. It checks database fingerprints before every run, removes resources it created even on failure, and retains full time series under the ignored local `work/data-lifecycle-benchmark/<run-id>/runs/` directory. It writes `benchmark-report.md` with per-run medians, per-block memory comparisons, route p95 and revision completion times.
