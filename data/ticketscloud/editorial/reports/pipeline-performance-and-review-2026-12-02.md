# Editorial pipeline review and performance — 2026-12-02

## 311-text package

Independent review result: 311 records total — 43 ready for import (13 accepted
as-is and 30 corrected), 98 held for review, 170 skipped, 0 rejected. Six
unfinished age/topic lead-ins were repaired. The report and corrected review
artifacts are under `reports/review-import-311-2026-12-02/`; the source package
is preserved under `batches/review-import-311-2026-12-02/`.

## Candidate pool and first export

Read-only snapshot of production at 2026-12-02 18:08 UTC: 8,528 EventPages,
4,673 active products, 2,012 active rewrite markers, 3,108 active pending
products, and 1,966 eligible unclaimed candidates. Eligibility excludes
noncanonical/current-route conflicts, unresolved duplicate and merge groups,
conflicting effective source descriptions, related EventPages with active
rewrites, inactive products, and active claims. DRAFT/noindex markers are
counted as active rewrites too.

The first verified 100-item source batch was exported at 18:06 UTC and claimed
with claim `15357781-7b80-4820-89ae-24318749d2f1`:
`batches/rewrite-batch-2026-12-02T18-06-02-207Z-15357781.json`.
Its descriptions use `EventOverride.description` when present, otherwise
`Event.description`. This is a source batch for editorial work, not an import
or publication.

## Query and transfer measurements

All production checks were read-only. The database was `daibilet`, PostgreSQL
17.10, accessed through the existing compressed SSH tunnel. Relevant indexes
were present and used for EventPage ↔ Event links, routes, sessions, offers,
overrides, and supplier links. No per-row/N+1 queries were observed: the full
register uses three data-query round trips; the direct candidate/source profile
uses two.

| Operation | Measured result | Target | Status |
| --- | ---: | ---: | --- |
| Full registry SQL (`EXPLAIN ANALYZE`) | 18.06 s server execution; 18.19 s client elapsed for the explained call | ≤30 s full check | Within target |
| Full registry actual page query | 19.82 s in the profile run; 25.40 s in a separate read-only dry-run after moving future-session predicates into the indexed session join. Three data queries totaled 25.78 s in that dry-run. | ≤30 s | Met in the latest dry-run, with variable load |
| Direct candidate selection (100) | 13.01 s client elapsed in an ordinary run; an `EXPLAIN ANALYZE` run reported 19.99 s SQL execution and 32.90 s client elapsed | ≤5 s | Miss |
| Fetch effective sources for selected 100 | 0.28–0.30 s; 129 linked source rows | included in ≤10 s export | Source-fetch portion meets target |
| Full batch export | Prior run measured about 31 s | ≤10 s | Miss; direct fast export is not yet wired into the writer |
| Import recheck | One bulk preflight in integration test; no production timing taken | ≤10 s | Runtime target not measured |

The updated full-query plan still points to broad scans/joins and sorting over the linked-event set, not
N+1 traffic. Moving the `startsAt >= now()` predicate from aggregate filters
into the indexed session join improved the full registry query enough to pass
the latest read-only dry-run; the SQL timeout was not increased. An earlier run
did time out at the existing 25-second guard. Current direct selection returns
the same 1,966 unclaimed candidates, but is still too slow to replace the
current batch export path.

## Import safety and shared infrastructure

`importAdminEventPageEditorialBatch` uses a serializable transaction, bulk
preflight, content-only EventPage update, and bulk revision inserts. It archives
all effective source descriptions as unused originals and supports grouped
EventPages with multiple Event IDs when their normalized source descriptions
agree. Changed relations, source conflicts, or changed source hashes abort the
transaction. URLs, links, status, indexability, canonical, and sitemap fields
are not modified.

Disposable PostgreSQL integration test passed: 100-page dry-run and import,
content-only preservation, source archive/revision audit, grouped two-Event
page coverage, constant query count (2 dry-run / 4 import including transaction
control), and complete rollback when a revision insert is forced to fail.
Production was not written to or published.

The existing rewrite register remains the single registry. Future Places and
journal adapters can reuse queue leases, source snapshots, revisions,
transactional writes, and audit records while keeping entity-specific
candidate and editorial rules.

## Remaining work

1. Optimize the candidate query from the measured plan until the 100-ID
   selection is below 5 seconds without removing any eligibility predicates.
2. Wire the verified direct selection and source fetch into the batch exporter;
   export and recheck still exceed or lack timing evidence for their targets.
3. Run a read-only second preflight against an approved reviewed batch and
   record its SQL and client timings. Do not import to production without
   separate owner approval.
