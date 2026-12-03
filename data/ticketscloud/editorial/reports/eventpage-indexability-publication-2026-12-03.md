# Production publication of editorial EventPages — 2026-12-03

## Result

Published and enabled indexing for **319 existing EventPages**: 216 imported in the December 3 batches and 103 accepted earlier. No pages or EventPage ↔ Event links were created, removed, or reassigned.

Each page passed a live check immediately before its own transaction:

- DRAFT, unpublished, noindex, with an active editorial rewrite and archived original;
- effective source hash still matches the rewrite;
- quality score is at least 90 and there are at least two substantive paragraphs;
- exact linked Event IDs are unchanged;
- owned self CANDIDATE route exists, with no conflicting route owner;
- an active saleable product exists.

For each page, the standard EventPage service recorded revisions for the metadata transition and publication. The resulting state is `READY`, `isIndexable=true`, `publishedAt` set, and `canonicalPath` set to its own `/events/{slug}`. Existing CANDIDATE routes remain unchanged; the public resolver serves the page after publication.

The first 309 pages published successfully. Ten pages hit PostgreSQL serialization conflicts under parallel execution and rolled back individually; they were retried sequentially. Final result: **319/319 published, zero failures**.

One accepted page has a 3 MB content object because it carries a large source archive. The normal update endpoint rejects content above 200 KB, so the metadata update path was adjusted to preserve content when the `content` field is omitted. The page's existing JSON was not passed through the size-limited normalizer or rewritten. A database comparison confirms all 319 current content objects exactly match their latest revision snapshots.

## Production verification

- Database state: all **319/319** are READY, published, indexable, self-canonical; exact Event ID links and owned CANDIDATE routes are preserved; no route conflicts.
- Public samples: HTTP `200`, `index, follow`, and canonical points to the same EventPage URL.
- Sitemap: all **319/319** URLs are present in `https://daibilet.ru/sitemaps/events.xml`.
- Cache revalidation and IndexNow notifications were accepted in eight batches; sitemap paths were revalidated separately. Search engine indexing itself remains asynchronous.
- No application deploy was required for these data changes. The production app SHA was not changed.

## Remaining noindex pages

The other **717** active-rewrite pages already in READY/noindex were audited against the live saleability predicate: **0/717 currently have an active saleable product**. They remain noindex under the existing lifecycle rule and were not changed.

## Registry snapshot

The production rewrite registry and queue were regenerated at `2026-12-03T16:47:40Z`:

- EventPages: 8,664
- Active products: 4,742
- Active rewrite markers: 2,331
- Published/indexable active rewrites: 1,614
- READY/noindex active rewrites without a saleable product: 717
- Active rewrite markers still on DRAFT: 0
- Active-product rewrite coverage: 1,614 / 4,742 (34.0%)

The full per-page preflight and apply record is in `eventpage-index-ready-preflight-2026-12-03.json`; it contains the exact IDs, URLs, source hashes and final result for all 319 pages.

## Code and commit scope

`scripts/publish-active-editorial-rewrites-production.mjs` defaults to dry-run and applies publication through the standard EventPage service. `apps/backend/src/event-pages.js` now supports metadata-only updates without rewriting an omitted content object, and an optional low-payload return mode used by the batch publisher. Existing content and public routes are preserved.

The working tree also contains unrelated pre-existing changes. Only the publication script, focused EventPage-service hunks, and this publication report are intended for the focused commit. No production deploy or unrelated code changes are included.
