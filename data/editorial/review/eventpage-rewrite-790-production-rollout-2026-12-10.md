# Production rollout: 790 rewrite package — 10 December 2026

## Result

**35 independently reviewed rewrites are now imported, published, and indexable** in four waves (5 + 10 + 10 + 10). The 10-page wave 4 completed on 10 December 2026. The application code was already deployed; this work changed only EventPage editorial content and lifecycle fields through the штатный transactional importer/publisher. EventPage ↔ Event ID links, slugs, and route ownership were preserved.

All importer and publisher dry-runs passed. Import and publish apply passed for all 35 pages. The final live registry at `2026-12-10T12:52:07.967Z` reports all 35 markers active, source hashes matching, pages `READY`, `isIndexable=true`, and active future sales. No selected page has a changed source hash.

## Public verification

The 10 pages from wave 4 were cache-revalidated and submitted to IndexNow. All 10 public URLs returned HTTP 200, `index, follow`, self-canonical, and contained the active rewrite. All 10 URLs appeared in `https://daibilet.ru/sitemaps/events.xml` after sitemap cache revalidation. Combined with the preceding 25 checks, all 35 package rewrites pass these checks.

## Current package cross-check

| Metric | Count |
|---|---:|
| Package EventPages matched to production | 790 / 790 |
| Active rewrite markers in package | 35 |
| Published and indexable with rewrite | 35 |
| No active rewrite marker | 755 |
| Active products in package | 777 |
| Active products without rewrite | 742 |
| Currently eligible for rewrite in live register | 732 |

Eligibility and editorial readiness are separate. The remaining 755 are not all ready to publish; they need identity review, current source/sales checks, and independent editorial review. One earlier candidate, “Новогодняя битва на диване” (`c0d550b1-3d50-45a7-8d1e-1db93265fc01`), remains HOLD because its effective source hash changed. It was not imported.

## Current production registry snapshot

- EventPages: 9,372; active products: 4,756.
- Active rewrite markers: 2,366; approved: 2,355; pending active: 3,047; needs review: 11.
- Eligible candidates: 1,774; blocked: 620; eligibility exclusions: 1,273.
- Eligibility exclusions: 180 conflicting effective descriptions, 1,098 unresolved duplicate products, and 10 related pages with an active rewrite.
- Active unlinked events: 2,538.

## Wave 4: 10 newly published pages

| EventPage ID | Title | City | Score | Active slots/offers | URL |
|---|---|---|---:|---:|---|
| `c93422d1-f202-422d-8628-705e85fb662b` | Станислав Дробышевский. Сунгирь. От могилы до всемирной славы | Москва | 97 | 1 / 16 | [page](https://daibilet.ru/events/stanislav-drobyshevskii-sungir-ot-mogily-do-vsemirnoi-slavy-moskva) |
| `8424e69d-04e7-46d7-8b29-c3dc8ad8d825` | Городок художников на Масловке с посещением мастерских | Москва | 96 | 1 / 1 | [page](https://daibilet.ru/events/gorodok-hudozhnikov-na-maslovke-s-posescheniem-masterskih-moskva) |
| `b2fd6460-099e-46ef-b7a4-213e799cdbbc` | Собаки специального назначения. Встреча с кинологом аэропорта и его собакой | Москва | 96 | 1 / 1 | [page](https://daibilet.ru/events/sobaki-specialnogo-naznacheniya-vstrecha-s-kinologom-aeroporta-i-ego-sobakoi-moskva) |
| `cbb27d91-7a86-43a8-a8d8-c83771ad2a19` | Исторический орган в Мальтийской капелле. Орган и виолончель | Санкт-Петербург | 97 | 1 / 1 | [page](https://daibilet.ru/events/istoricheskii-organ-v-maltiiskoi-kapelle-organ-violonchel-sankt-peterburg) |
| `cce37a90-9bec-4bea-8fe7-057cb9adca2e` | Предновогодний гастроужин с живой музыкой от Ильи Дуркина | Сыктывкар | 95 | 1 / 1 | [page](https://daibilet.ru/events/prednovogodnii-gastrouzhin-s-zhivoi-muzykoi-ot-ili-durkina-syktyvkar) |
| `9af08e93-ff03-41ec-be8e-1312d091b5b5` | ТЬМА: Bloody Scissors + Liquefaction + Phobia | Сургут | 96 | 1 / 1 | [page](https://daibilet.ru/events/tma-bloody-scissors-liquefaction-phobia-surgut) |
| `fd1e4798-760c-481e-8c69-987358a0bbd4` | Саша Калистратов | Рязань | 96 | 1 / 2 | [page](https://daibilet.ru/events/sasha-kalistratov-ryazan) |
| `61105849-9726-4e76-90c8-ca4a3d248a94` | JOE COCKER’S SOUL | Москва | 95 | 1 / 43 | [page](https://daibilet.ru/events/joe-cocker-s-soul-moskva) |
| `38ac8d34-53bd-43c6-af03-4200865c6ab6` | Фестиваль «От Рождества до Рождества». Органный концерт «Рождественские хоралы» | Санкт-Петербург | 96 | 1 / 3 | [page](https://daibilet.ru/events/festival-ot-rozhdestva-do-rozhdestva-organnyi-koncert-rozhdestvenskie-horaly-sankt-peterburg) |
| `2c76cd0f-f8d9-492d-a5d4-fad17b917025` | Волшебная корзина. Интерактивный спектакль | Санкт-Петербург | 96 | 1 / 3 | [page](https://daibilet.ru/events/volshebnaya-korzina-interaktivnyi-spektakl-sankt-peterburg) |

## Audit artifacts

- [Production result JSON](eventpage-rewrite-790-production-result-2026-12-10.json)
- [Per-page rollout CSV](eventpage-rewrite-790-production-result-2026-12-10.csv)
- [Accepted wave 4 texts and source hashes](eventpage-rewrite-790-followup-3-accepted-batch-2026-12-10.json)
- [Wave 4 editorial review](eventpage-rewrite-790-followup-3-review-2026-12-10.csv)
- [790-page live identity and eligibility audit](../registry/eventpage-rewrite-790-live-review-2026-12-10.csv)

No application deploy was performed. No route, slug, EventPage-event link, or production source description was changed.
