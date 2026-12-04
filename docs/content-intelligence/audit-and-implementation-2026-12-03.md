# Content Intelligence: audit and implementation status - 2026-12-03

## Reused before implementation

- `EventPage` is the canonical editorial product identity; one page can point to multiple inventory Events, so slots are not separate rewrite jobs.
- `EventPage.content.activeEditorialText` already marks the active approved rewrite. The SQL-backed register derives current source hashes, eligibility, statuses and priority from catalog data.
- `scripts/build-active-rewrites-register.mjs` already exports source snapshots, uses a read-only repeatable-read snapshot, and reserves jobs using expiring claims.
- `importAdminEventPageEditorialBatch` already performs a serializable source/link/saleability/canonical/duplicate preflight, archives source descriptions, inserts revisions and updates only editorial content.
- Catalog sync and selected EventPage writes already schedule a registry refresh. CSV and JSON register files are derived artifacts, not independent truth.
- The existing rewrite button remains an immediate UI suggestion. It does not save drafts or call a model during catalog sync.

## Implemented in this iteration

- Added the versioned file contract at `contract-v1.md`, plus `ci-author-v1` and `ci-editor-v1` prompt files.
- The existing claimed batch exporter now also writes `tasks.jsonl`, structured catalog facts for selected events, source references, a checksum manifest and `READY` last. Legacy batch JSON retains schema version 1.
- Added deterministic normalized four-token shingle Jaccard scoring. Results are compared with their source descriptions and completed texts from the same batch. The score and method are not an LLM assertion.
- Batch exports default to 25 jobs and use a configurable 200-job UTC daily cap, counted from manifests and active leases under the existing registry lock.
- Added `scripts/import-editorial-results.mjs`: it verifies handoff integrity, active lease, identity, source hash, prompt version, attempts, review status and recalculated quality score; each item is dry-run/imported independently; a machine-readable report is written. Apply releases the lease, blocking late results from that package.
- Non-approved decisions persist a private review marker with feedback and attempt count; `REVISE` returns to `PENDING` until attempt 3, then escalates to `NEEDS_REVIEW`. The public EventPage reader strips this internal review marker.
- The active JSON marker now records `jobId`, model, prompt versions, attempts, measured uniqueness and reviewer decision. Re-importing the same job/source is a no-op.
- No Prisma migration, new database field, runtime model integration, publication, SEO change, or production write was made.

## Compatibility decisions

The existing database marker stores the active accepted rewrite and a small private last-review outcome, not the complete state machine requested in the proposal. `PENDING`, `IN_PROGRESS`, `APPROVED`, `NEEDS_REVIEW`, `REJECTED` and `BLOCKED` are derived registry states; unfinished attempts remain in transport results and reports. `APPROVED` means accepted into a private draft and does not mean `PUBLISHED`.

The current uniqueness comparison is batch-local, not catalog-wide. A full-history comparison corpus and calibration on a 25-product pilot remain open before any catalog-wide uniqueness claim. The existing production-safe CLI gates remain in place; this iteration did not import a real batch or publish content.

## Remaining work

1. Run exporter dry-run against an approved read-only database connection and inspect generated package/checksums.
2. Run transfer validation and importer dry-run against an isolated disposable PostgreSQL database using mixed real PDP examples.
3. Calibrate thresholds and uniqueness comparison coverage on the proposed 25-item pilot, then the no-publication 200-item overnight run.
4. Decide whether durable attempts/statuses beyond the active JSON marker are necessary after the pilot. Do not add tables before that evidence.
5. Resolve the existing query/export performance gaps in `reports/pipeline-performance-and-review-2026-12-02.md`; measured direct candidate selection and full export exceed targets.

## Verification record

Previously passed: 6 transfer/uniqueness tests, 10 EventPage unit tests, backend typecheck, web typecheck and all 399 web CI tests. Final focused verification after the idempotency/outcome changes passed 10/10 editorial transfer tests, 11/11 EventPage unit tests, backend typecheck, web typecheck and all 399 web CI tests. The full backend suite completed with 303 passing and 2 unrelated failures because the local database is missing `Venue.editorialTitle`; the web lint command completed with 0 errors and 249 existing warnings. The disposable editorial integration database is not configured, so the SQL integration test was not run. The full web build was not run: the local database schema is behind Prisma and the project runbook says a DB-less/incorrect-schema build can produce misleading SSG output. No external provider, model, production database, website or publication action was used for this implementation iteration.
