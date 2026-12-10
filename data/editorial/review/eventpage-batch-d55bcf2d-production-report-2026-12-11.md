# Production application: rewrite batch d55bcf2d

## Applied

- Production export: 200 EventPage candidates, read from live database; daily export cap reached at 1,000/1,000.
- Identity screen: 174 held for duplicate, series, tour, archive or active-rewrite review. The remaining 26 were eligible for editorial review; repeated-source, same-venue-programme and cross-city signals overlapped and were not treated as additive counts.
- Editorially ready and imported: 14 rewrites. The other 12 of the 26 were held because their source text was too thin, conflicting, or indicated a possible shared product or tour that needs identity work first.
- Importer live dry-run: 14 accepted, 0 rejected. Production apply: 14 revisions written, 0 errors.
- Quality score: minimum 94, average 94.7. Standard importer uniqueness: minimum 94. Independent comparison against 2,830 active production rewrite texts and the 790-item archive found no cross-page match below 90; the archive copy for the same EventPage was excluded as an intentional same-page reuse.
- Publication preflight: 14 `INDEX_READY`, 0 blocked. All 14 are `READY`, published, `isIndexable=true`, self-canonical, retain their original Event ID links, and remain on their existing candidate route.
- Current sitemap eligibility follows the existing query conditions (`READY`, `publishedAt`, `isIndexable`, and at least one linked event). Public sitemap membership could not be fetched from this runner, so actual HTTP sitemap inclusion remains unverified here.

## Registry after publication

The production registry was rebuilt at 2026-12-10 22:46 UTC: 9,372 EventPages, 4,695 active products, 2,844 active rewrite markers, and 1,244 eligible rewrite candidates. Of the active rewrite pages, 1,965 are currently indexable and 879 are `READY` but noindex under the live eligibility rules.

## Items held from this 200-item export

The 12 editorial-review candidates not written were:

- **Алексей Сапрыкин. Чтение** — official schedule shows the same “Чтение” program in several cities; needs TourGroup and local-page relationship review.
- **Анна С.** and **Жанна Д’Арк** — the available event descriptions provide only a one-line synopsis; more programme detail is needed to write two useful paragraphs without padding.
- **Перемотка** — there are listings in multiple cities; confirm whether these are one tour programme before treating the local page independently.
- **Новогодняя Елка 2027** and **Новый Год 2027** — both point to the same karaoke venue; compare sessions, organizer and ticket tiers before deciding whether these are one product with different offers.
- **BARNEY BARFLY** — title says 2 January and a New Year party, while the supplied copy describes an October birthday concert; content conflict needs organizer confirmation.
- **Биртман Jagger Lounge** — likely a lounge ticket tier for the separately listed Биртман concert; confirm offer ownership before writing another product page.
- **Спящая Красавица** — source copy is generic and does not establish the production, performers or version of the work.
- **Йорш — Владимир** — the description explicitly calls this a five-city mini-tour; the local EventPage has no TourGroup connection yet.
- **Любовнички 2** — available copy names one performer but does not identify the production or cast well enough to distinguish it from similarly named shows.
- **Tatar Party** — only a short invitation was supplied; programme details are needed.

The remaining 174 rows stay in the identity-review queue. In particular, this screen found 11 repeated source-hash groups, 18 same-city/venue/programme groups and 4 cross-city programme groups. It did not alter EventPage links or TourGroups.

## Catalog fact conflicts recorded separately

- **Вокруг света с Дедом Морозом** (`f56198b2-1e64-4219-947e-f4b4f123d25a`): the catalog says 6+, while the external listing labels it 6+ and recommends viewing from age 7. The rewrite omits the age claim.
- **Код Черномора: Руслан и Людмила** (`c3255ee6-4bad-460c-bd51-ede1bf1a18b2`): the database says 6+, the venue page says 3+, and Ticketland says 6+. The rewrite omits the age claim.

No catalog values were changed.

## Scope

Only these 14 selected EventPages were imported and published. No grouping, TourGroup, slug, route, schedule or EventPage↔Event link was changed. The exact IDs and URLs are in the [URL crosswalk](eventpage-batch-d55bcf2d-production-urls-2026-12-11.csv); the [production verification snapshot](eventpage-batch-d55bcf2d-production-verification-2026-12-11.json) records the final live state. The approved text and source references are in [the text snapshot](eventpage-batch-d55bcf2d-approved-texts-2026-12-11.md).
