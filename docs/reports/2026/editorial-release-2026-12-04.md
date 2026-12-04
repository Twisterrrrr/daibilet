# Editorial release verification — 2026-12-04

## Disposable PostgreSQL and tests

- Created isolated databases `daibilet_editorial_test_20261204` and `daibilet_backend_suite_test_20261204` on the local disposable PostgreSQL container.
- Applied all 65 migrations from `packages/db/prisma/migrations` to both databases.
- The editorial importer integration test passed on the first database. It verified read-only dry-run, grouped DRAFT pages with owned CANDIDATE routes, route-owner conflicts, missing/noncanonical routes, source-hash replay checks, constant round-trips for a 100-page batch, content-only writes, revision audit, and transaction rollback.
- The full backend suite passed on the second clean migrated database: **305/305 tests**.
- Focused editorial transfer tests: **10/10**; EventPage unit tests: **11/11**; backend and web typecheck passed; web CI tests: **399/399**; web lint: **0 errors, 249 warnings**.

The two databases are isolated test databases. The integration test rebuilds its test tables, so the full backend suite ran against a separate database with the complete migrated schema.

## Commit and branch alignment

Current branch: `codex/landing-date-filtering-20261202`.

- `ca4d04e3e` — publish the 319 approved EventPages.
- `c2596d625` — Content Intelligence transfer pipeline and supporting audit records.
- `ac7275511` — repair the grouped-source fixture in the importer integration test.

Both `ca4d04e3e` and `c2596d625` are ancestors of current `HEAD` (`ac7275511`). These commits are local to the current branch; this verification did not push or deploy them.

## Teplohod three-hour candidates

Read-only production database query at `2026-12-04T06:23:39Z` found **793 current candidate sessions**: Teplohod provider-linked sessions with a same-event session exactly three hours later and a different provider external ID.

- All **793/793** remain active, in the future, and associated with an active Teplohod offer.
- They belong to **10 EventPages**, all `READY` and indexable, in Moscow.
- A paginated read-only check of the public event API found all **793/793** candidate session IDs across those 10 pages.
- The production API service was active. Production checkout SHA was `d42ceb3980ba72ef17c68ef668cc2965c75e414a`; its catalog mapper does not contain the old `dropMinus3hSameEventPhantoms` filter.

The earlier audit reported 801 candidates. That historical count cannot be reconciled record by record because its 801 session IDs were not retained in the repository. The current production query reproduces 793, and all 793 are present in the public API. The remaining eight are an unresolved historical count difference; no claim is made that they are still active or were individually restored.

## Active rewrite indexability

Read-only production query at `2026-12-04T09:30:40+03:00` returned:

| State | Count |
| --- | ---: |
| Active rewrite markers | 2,331 |
| READY, published, indexable | 1,616 |
| READY, published, noindex, no active saleable product | 715 |
| READY/noindex with active saleable product | 0 |
| DRAFT pages with active rewrite markers | 0 |

Compared with the December 3 report (1,614 indexable; 717 noindex), the net change is +2 indexable and −2 noindex. Revision history explains the arithmetic: the automatic indexability reconciliation recorded 23 transitions to indexable and 21 transitions to noindex after that snapshot. The 21 demotions comprise 3, 4, and 3 pages at the hourly runs on December 3, then 11 at the December 4 run; the December 4 run also promoted 23 pages. Thus “two changed pages” was only the net difference, not the number of individual status transitions.

The reconciliation ran after the December 4 catalog sync and records whether each page had an active saleable rewrite plus a valid self route/canonical. The current invariant is consistent: all 1,616 indexable pages meet the live saleability check, while all 715 remaining READY/noindex pages have no active saleable product. Revision records contain the resulting decision but do not preserve each page's prior `isIndexable` flag, so the exact page-by-page before/after roster cannot be reconstructed from this audit trail alone.

No production database writes were made during this verification; publication, canonical, route, sitemap, and rewrite content were not changed.

## Limitations

- The exact historical IDs for the eight-candidate difference are unavailable, so their individual lifecycle cannot be confirmed.
- The net indexability change is explained by the automatic reconciliation history; per-page prior flags are not present in revision snapshots, so only the aggregate transitions can be reconstructed.
- No production deployment or data mutation was performed.
