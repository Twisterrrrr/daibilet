# Editorial rewrite import — production report (2026-12-03)

## Release

- Production API source: `35490eb693ed064f67348432060c792714712285` (`fix(editorial): honor draft candidate eventpage routes`).
- Release branch is based on the production checkout commit `46cec4c799d743368a3e648395e064025fff4121` and contains only the rewrite registry/importer and route-contract changes.
- No database migration was required. API restarted successfully; `/api/health` returned HTTP 200. Web was not rebuilt because this release changes backend/editorial tooling only.
- Backend typecheck passed; backend tests passed (188/188); transactional importer integration test passed on disposable local PostgreSQL, including grouped DRAFT/CANDIDATE routes, route ownership conflict, route preservation and rollback.

## Production content import

- Source cohorts: 99 independently reviewed new texts from package `15357781` plus 43 previously accepted texts.
- Fresh production preflight and importer dry-run: **103 READY, 39 HOLD, 0 writes during dry-run**. All five batches (25, 25, 25, 25, 3) passed production dry-run.
- Applied **103 READY texts** in five serializable transactions. Each page received an archived-source revision and an active-rewrite revision: 206 audited revisions total.
- The importer revalidated source hashes, exact EventPage/Event relations, saleability, duplicate/merge guards and the owned canonical CANDIDATE route immediately before each transaction.
- The 39 held records were not changed: 28 effective-source changes/conflicts, 7 EventPage/Event relation changes and 4 unresolved duplicates.
- Post-import live verification: 103/103 active rewrite markers, 103/103 source hashes and linked Event ID sets matched, 103/103 canonical CANDIDATE routes remained, and 206/206 revision audit rows were present.

## Preserved page state

All 103 pages remain `DRAFT`, `noindex`, unpublished, with their existing slug, canonical path, CANDIDATE route and EventPage/Event links unchanged. No sitemap, redirect or publication state was changed. This content import does not itself make these pages public or indexable.

## Updated live rewrite registry

Read-only export completed after the import:

- EventPage total: **8,528**
- Active rewrite markers: **2,115** (including 103 DRAFT/noindex rewrites)
- Active products: **4,673**
- Eligible rewrite candidates: **1,963**
- Eligibility exclusions: **1,142** — 173 conflicting effective descriptions, 973 unresolved duplicates, 10 related EventPages with an active rewrite

The generated production snapshot files are intentionally kept out of Git because they contain a live catalog export. They were refreshed at:

- `data/ticketscloud/editorial/rewrite-register.json`
- `data/ticketscloud/editorial/rewrite-queue.csv`

The full per-record preflight, the approved 103-record input and five part files are retained under `data/ticketscloud/editorial/batches/review-15357781-2026-12-02/` in the working repository.
