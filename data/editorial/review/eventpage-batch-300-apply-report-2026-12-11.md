# Batch 105261f0 — production apply report

- Exported claim: 300 EventPage.
- Identity screen: 194 held for product/archive identity review; 16 archival drafts and 90 fresh texts remained eligible for editorial review.
- Completed in this pass: 59 descriptions imported; 59 EventPage published and indexable.
- Remaining editorial-review candidates were not part of this apply: 46 new-text candidates and one archival draft.
- Content import used the standard transactional importer: 59 accepted, 0 rejected, 59 written. No source links, slugs, or EventPage ↔ Event ID relations were changed.
- Publication used the standard scoped publisher. Initial pass published 55; a retry published the four remaining drafts. Final live verification: all 59 are `READY`, `isIndexable = true`, have `publishedAt`, a self-canonical, an active editorial rewrite marker, and linked source Event IDs.
- All 59 satisfy the current EventPage sitemap query conditions (`READY`, published, indexable, linked). The sitemap endpoint could not be fetched from this runner, so public sitemap membership was not independently HTTP-verified.
- Live rewrite register refreshed at `2026-12-10T22:05:58Z`: 9,372 EventPages, 4,695 active products, 2,787 active rewrite markers, and 1,301 eligible rewrite candidates.
- Per-page IDs, titles, URLs, cities, canonical paths, and linked Event IDs: [eventpage-batch-300-published-2026-12-11.csv](eventpage-batch-300-published-2026-12-11.csv).

The 300-item claim produced 59 texts ready to apply, rather than being capped at 30. The other items were held by identity/archive checks or still needed editorial review; they were not imported just to increase the count.
