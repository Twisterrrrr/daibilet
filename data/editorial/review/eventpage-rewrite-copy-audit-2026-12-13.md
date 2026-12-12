# EventPage rewrite copy cleanup — 2026-12-13

## Production result

- Live active rewrite corpus checked: **3506 EventPages** (production snapshot 2026-12-12T22:56:02.293Z).
- Corrected **182 unique pages** in two guarded content-only transactions; **186 revision rows** were appended, because four pages received a second cleanup for a stray Markdown token found during render review.
- Of the corrected pages, **138 remained READY/indexable** and **44 remained READY/noindex**. No status was changed.
- All active rewrite markers and original archives were preserved; linked Event IDs, canonical paths, route ownership, and SEO fields were not updated. The current registry reports **2 source hashes as MATCH and 180 as LEGACY_UNVERIFIED** among the corrected pages; 12 of the legacy rows have no hash value in the export. This cleanup did not attempt to reconstruct legacy hashes.
- Cache invalidation succeeded; Next revalidation succeeded in batches for all 182 pages and again for the four follow-up corrections. IndexNow was intentionally skipped.
- The existing Rewrite Registry was rebuilt from the read-only production connection. Runtime registry and queue are gitignored by design.

## Editorial and rendering checks

- Technical/internal phrases in all active narrative and practical-information sections: **0 hits**.
- Stray standalone Markdown bold markers at the start of active text: **0** after correction.
- The four stray markers were removed from the active descriptions of the touring ice show “Щелкунчик”; the production text remains unchanged.
- Corrected specific wrong or merged copy in the Sinatra jazz page, the Schroeder concert/excursion pages, and the Gamma Jazz program variants. Editorial notes about shared master copy, route handling, or internal page relationships were removed.
- No text was spun just to improve a uniqueness percentage.

## Remaining duplicate candidates

- Exact normalized copy remains in **72 groups / 374 pages**. 62 groups are same-title repetitions; 10 exact groups include different event titles.
- Near-copy scan (5-word shingles; Jaccard threshold ≥0.82 after collapsing exact copies) found **42 groups / 230 pages**, with 16 groups containing multiple event titles. This is a review queue, not proof of a duplicate product.
- Many matches are repeated sessions of one program or a confirmed tour; changing prose to manufacture uniqueness would make descriptions worse. Structural grouping/merge decisions need supplier, program/cast, city, venue, and session evidence.
- High-value identity review examples: 47 Perm “Stand-Up Club” pages at one venue; 33 “Мастер и Маргарита” pages divided across the existing Loginov/Begma, Dobrynin, and Belyakovich/Kabo tour groups; Shura pages across 15 cities. The Master and Margarita texts remain distinct between those three cast/production groups.
- The exact-copy cluster for “Снежная королева” has titles both with and without “+ Подарок”; confirm the gift is a ticket/offer condition before merging these presentations.

## Files

- [Page-level cleanup ledger](eventpage-rewrite-copy-cleanup-2026-12-13.csv) — IDs, URLs, source hashes, status, and content hashes; no full source text.
- [Duplicate candidate map](eventpage-rewrite-duplicate-groups-2026-12-13.csv) — exact and near-text groups with titles, cities, and venues.

No application code was deployed. Production changes were content-only and cache revalidation; no database relations, page URLs, canonical directives, sitemap entries, or indexability flags were changed. No test suite was run.
