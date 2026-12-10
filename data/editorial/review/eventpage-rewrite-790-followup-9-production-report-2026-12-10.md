# Rewrite package 790 — follow-up 9

## Result

**30 texts were independently reviewed, transactionally imported, published, and made indexable.** The batch was preflighted against the live production database immediately before import. All 30 pages passed the importer dry-run; the transactional apply wrote 30 editorial revisions. All 30 then passed the publisher dry-run. The first publication pass completed 29 pages and had one transient transaction failure; a fresh preflight and a scoped retry published the remaining page. Final live postflight confirms 30/30 pages are `READY`, published, indexable, and have a self-canonical URL.

No EventPage ↔ Event links, slugs, or route paths were changed. The source descriptions were archived by the importer as unused originals. Each page retains an active editorial rewrite marker and audit revisions.

## Editorial review and evidence

- 30/30 pages had at least two substantial paragraphs and passed the live source-hash check.
- The review checked the effective description for each linked event, including `EventOverride` precedence, program, performers, venue, and additional visitor conditions.
- Package-event IDs and live linked IDs matched after the live check. The family New Year tree has 21 linked Ticketscloud records with the same effective source hash; the importer used the exact existing 21-ID set and left the links untouched.
- Repeated structured details such as venue/address, date, age, duration, and price were removed from the editorial copy when already confirmed in the page fields. Useful additional terms remain in `practicalInformation` (including the separate excursion tariff, Meet & Greet ticket limitation, discount-ticket availability, door opening, sensory effects, entrance directions, and organizer phone where relevant).
- Uniqueness was recalculated against 1,793 published indexable rewrite pages, the other texts in this batch, and the corresponding live source text using the repository’s normalized four-word-shingle Jaccard method. Scores: **88–100%, mean 97.6%**. XMAS FEST is the minimum at 88%; comparison found no duplicate product text.
- “ЭПИКА. Музыка великих историй” was checked against the current [official GBKZ event announcement](https://www.gbkz-rt.ru/tt/news/news3205). The “Снежная королева” text was limited to the facts in its live source and was checked against the [Petersburg Concert program page](https://petroconcert.spb.ru/ab/music_sand_fairy_tales_2026_2027).

The prepared rewrite changed the generic stale description currently stored for “ЭПИКА”; the current event announcement confirms Misteria Music, organ and symphonic orchestra, the named film themes, light, and multimedia.

## Publication verification

The production cache revalidation returned HTTP 200 for the 30 EventPage paths and both sitemap paths. The revalidation endpoint accepted the 30 indexable URLs for IndexNow (`indexNowQueued: true`). Public verification after sitemap refresh confirmed:

| Check | Result |
|---|---:|
| Public pages HTTP 200 | 30/30 |
| `index, follow` | 30/30 |
| Self-canonical | 30/30 |
| Visible rewritten text | 30/30 |
| Exact URL in `sitemaps/events.xml` | 30/30 |
| Verification issues | 0 |

IndexNow acceptance and technical indexability do not prove that a search engine has already indexed each URL.

## Current production register

The existing Rewrite Registry and candidate queue were regenerated from production at `2026-12-10T20:20:01Z`:

| Measure | Current |
|---|---:|
| EventPages | 9,372 |
| Active products | 4,696 |
| Active rewrite markers | 2,697 |
| Active rewrite markers on DRAFT/noindex | 0 |
| Published, indexable EventPages with rewrite | 1,818 |
| Eligible candidates across catalog | 1,391 |
| Eligibility exclusions | 1,257 |

For the archived 790-page package specifically:

| Package status | Count |
|---|---:|
| Published and indexable rewrites | 333 / 790 |
| Active products in the package | 777 |
| Active products with indexable rewrite | 333 / 777 (42.9%) |
| Still eligible for rewrite | 416 |
| Held or otherwise excluded | 41 |

The goal of getting at least half of this package live and indexable is 395 pages. **62 more accepted rewrites** are needed to reach it.

## Audit files

- [Accepted batch JSON](eventpage-rewrite-790-followup-9-accepted-batch-2026-12-10.json)
- [Per-page review CSV](eventpage-rewrite-790-followup-9-review-2026-12-10.csv)
- [Production uniqueness results](eventpage-rewrite-790-followup-9-uniqueness-2026-12-10.json)
- [Importer dry-run](eventpage-rewrite-790-followup-9-dry-run-2026-12-10.json)
- [Importer apply result](eventpage-rewrite-790-followup-9-import-result-2026-12-10.json)
- [Publisher preflight](eventpage-rewrite-790-followup-9-index-preflight-2026-12-10.json)
- [Publication retry evidence](eventpage-rewrite-790-followup-9-publication-detailed-2026-12-10.json)
- [Live postflight](eventpage-rewrite-790-followup-9-postflight-2026-12-10.json)
- [Public verification](eventpage-rewrite-790-followup-9-public-verification-2026-12-10.json)

No application code deploy was needed for this content-only publication.
