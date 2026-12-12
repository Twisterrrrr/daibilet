# EventPage batch 047: editorial review and publication

Date: 2026-12-12  
Batch / claim: `414d1f0b-d744-457b-82fb-585bbce4447e`  
Database: production `daibilet`

## Result

| Outcome | Count |
| --- | ---: |
| Package tasks | 246 |
| Independently reviewed draft texts | 114 |
| Imported as active editorial rewrites | 86 |
| Published and indexable | 86 |
| Recorded as `NEEDS_REVIEW` | 28 |
| No text supplied; left unfinished | 132 |
| Import or publication failures after retry | 0 |

The 86 accepted pages passed the standard transactional importer dry-run, were written through the standard importer, and passed the publication preflight. Two publication transactions initially hit a serialization conflict; both passed a fresh scoped preflight and were published on a single-connection retry.

The importer archived the source and recorded the editorial revision history. The publication step set the accepted pages to `READY`, indexable, published, and self-canonical. It did not change EventPage-to-Event links, slugs, route records, or catalog data. No application deploy was performed.

## Postflight

- Production DB readback: all 86 IDs found; all have the active rewrite marker, `READY`, `isIndexable=true`, `publishedAt`, and self-canonical paths.
- Linked Event ID sets match the imported package for all 86 pages.
- Public URL checks: 86/86 return HTTP 200, `index, follow`, and a self-canonical; all 86 appear in `sitemaps/events.xml`.
- One URL initially served stale Nginx HTML with the old noindex/canonical metadata. After confirming the database and API state, only that URL's two matching Nginx cache entries were removed. The final 86-page public check passed.
- The internal revalidation endpoint accepted all 86 paths and queued IndexNow notification. This confirms submission to the site's notification path, not search-engine inclusion.

## Review dispositions

Three thin-source descriptions were moved to `NEEDS_REVIEW` rather than padded with unsupported detail: The Amplifiers tribute, LAAV's 2000s program, and “Проверка материала”. The other 25 review holds remain held for the source, identity, or factual issues recorded in the batch results. The 132 tasks without supplied text were not fabricated or imported.

## Registry snapshot

The existing DB-derived rewrite register and queue were rebuilt after import and publication (snapshot checked at `2026-12-12T09:32:02Z`). The register reports 9,736 EventPages, 4,873 active products, 3,100 active rewrite markers, zero active rewrite markers on DRAFT/noindex pages, and 628 currently eligible rewrite candidates. Its generated JSON and CSV are runtime artifacts ignored by Git; the production database remains the source of truth.
