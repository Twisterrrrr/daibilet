# Editorial batch ac7cc23b — 2026-12-13

## Outcome

- Officially claimed tasks: **45**.
- Imported with the transactional editorial importer after a clean production dry-run: **42**.
- Published and indexable: **42**; all have READY, isIndexable=true, publishedAt, self-canonical, and an active rewrite marker.
- Included in a fresh `/sitemaps/events.xml` response: **42/42**. Public route checks returned HTTP 200, index, follow, and self-canonical for all 42.
- Held for review: **3**; importer rejections: **0**.
- Import quality scores: **94–97**; local 4-gram uniqueness scores: **84–100**. External plagiarism services were not checked.

## Items held

- `4271fad1-e1c1-4b54-b638-44dcdc2ae54d` — ЦИРК «ФантастиК», Реутов: исходный анонс слишком общий, чтобы добавлять подробности о программе.
- `089a5871-2871-4e11-9316-f654ea206356` — Цирк ФантастиК, Ногинск: та же нехватка конкретики в исходном анонсе.
- `aefc202a-bf94-4343-b659-03689394c250` — «Контент завод», Омск: адрес в каталоге (Масленникова, 134) расходится с адресом в описании (Комарова, 6/1); нужна проверка организатора.

## Registry after the batch

- EventPages: **9736**; active products: **4632**.
- Active rewrite markers: **3506**; approved: **3489**.
- Pending active: **1094**; in progress: **50**; needs review: **869**; blocked: **726**.
- Newly eligible candidates: **0**. Remaining blockers: 177 conflicting source descriptions, 924 unresolved duplicate-product relations, 10 related pages with an active rewrite.

The importer archived the original text and wrote the active editorial rewrite for the 42 accepted pages. The publisher then set those pages to READY/indexable. EventPage↔Event links, slugs, and routes were preserved. Three pages remain unpublished. The first sitemap response was cached; the verification used a cache-busted fresh response, which contained all 42 URLs.

This is the entire current official claim, not six batches of 50. The refreshed registry currently has zero eligible candidates. Further text generation must wait until identity/source conflicts are resolved and the exporter issues the next official claim.

Per-page IDs, source hashes, quality/local uniqueness scores, URLs, and outcomes: [CSV](eventpage-rewrite-batch-ac7cc23b-2026-12-13.csv).
