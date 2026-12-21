# Карта публичных маршрутов: кто читает полный DTO (срез 2026-12-21)

- Дата среза: 2026-12-21 ~22:00 UTC. Кодовая база: `origin/feat/next-monorepo` (прод-билд `2aa2b147` недостижим в origin; прод 20-21.12, ветка актуальнее). API-процесс запущен через `start:t` -> `apps/backend/src/server-entry.ts`.
- Замеры - по публичному `https://daibilet.ru`, хиты - `nginx access.log` за текущие сутки (71 299 строк).
- **Определение «полный DTO»**: массив всех публичных сессий (`PublicSessionDto[]`) - вызов `getPublicCatalogSessions*` / адаптера `publicCatalogSessions`. Сейчас: **4 036 событий** в `/api/public/events`, дисковый снапшот `var/cache/public-catalog-dto.json` = **4 070 сессий, 26 049 433 байт (~24.8 MiB)** (builtAt 2026-12-21 19:48 UTC). Не считаются: индексные выборки (`resolveCatalogSessionsByVenueKeys/DestinationKeys` по v2-индексу в памяти), Prisma-SQL (`public-search.dto.ts`, `public-event.dto.ts`, venues lean), prepared-снапшоты.

## 2.1 Backend API

| Эндпоинт | Кто читает | Полных чтений / запрос | Что ещё грузит | Кэш | Хитов сегодня (nginx) |
|---|---|---|---:|---|---|---:|
| `GET /api/public/events` (+`landing`, `limit`, `offset`) | `public-catalog.dto.ts:566 buildPublicCatalogDto` -> `getPublicCatalogSessions` | **1** | `hydrateCatalogUpcomingSlots(page, 4)` -> Prisma event+session | память 5 мин / stale 30 мин + диск | 48 |
| `GET /api/public/home` | `public-home.dto.ts` -> `dto.js:4064 buildPublicHome` | **1** | `db.stats()` SQL | 5 мин | 1 |
| `GET /api/public/home/preview` | `dto.js:4130 buildPublicHomePreview` | **1** | - | 5 мин | 0 |
| `GET /api/public/stats` | `dto.js:4149 buildPublicStats` | **1** | `destinationSummaryRowsFast` SQL + `db.stats()` | 5 мин | 1 |
| `GET /api/public/destinations` | `public-city.dto.ts scheduleDestinationsRebuild` -> `getPublicCatalogSessionsSoft` | **1** | `buildPublicDestinationRowsFromSessions` | 5 мин | 1 |
| `GET /api/public/landings-catalog` | `dto.js:4429 buildPublicLandingsCatalog` | **1** | - | 5 мин | 11 |
| `GET /api/public/landings/:slug` | `public-landing.dto.ts` -> `dto.js:4825/4882` | **1** | - | page-cache 5 мин | 2 |
| `GET /api/public/cities/:slug` (+regions) | `public-city.dto.ts` | **0-1** (index-first через prepared index; иначе soft) | venue hubs SQL | 5 мин | 1 |
| `GET /api/public/venues/:slug` | `public-venue-read.js:240` `getPublicCatalogSessionsSoft(2500)` | **1** | `hydrateCatalogUpcomingSlots(scoped, 96)` Prisma | - | - |
| `GET /api/public/venues` | `public-venue-read.js` | **0-1** (city -> index; иначе soft 1.5 с; sitemap `freshHub` -> soft 10 с) | lean SQL | короткий | 23 |
| `GET /api/public/search` | новый `public-search-handler` -> `public-search.dto.ts` (Prisma) | **0** | SQL по `ACTIVE_SESSION_SQL` | - | 13 |
| `GET /api/public/events/:slug` | `public-event.dto.ts` (Prisma: событие, сеансы, related) | **0** | - | - | - |
| `GET /api/public/venues/event-counts`, `map-tip`, `events/freshness`, `articles/*` | SQL / freshness / статьи | **0** | - | - | - |
| `GET /api/public/promo-blocks` | `dto.js:4410 buildPublicPromoBlocks` | **1** | - | - | 0 |

Замечание: в legacy `dto.js:4187 buildPublicSearch` читает полный DTO **дважды** (`publicCatalogSessions` + `destinationRows`, который снова зовёт `publicCatalogSessions`). В новом `server-entry.ts` путь заменён Prisma-хендлером; двойное чтение остаётся только при legacy-маршрутизации.

## 2.2 Web-маршруты (HTML + внутренние route handlers)

| Маршрут | Цепочка | Полных чтений / холодный рендер | Кэш |
|---|---|---:|---|
| `/` | `cached-home-data`: `/api/public/events?limit=40&sort=popular` (+город x1) + `/api/public/destinations` + `/api/public/landings-catalog` (+articles) | **3-4** | unstable_cache 300 с + теги |
| `/events` | `cached-catalog-data` -> `/api/public/events` | **1** | 300 с |
| `/podborki/[intent]`, `/podborki/[intent]/[city]` | `getCachedCatalog` + `getCachedDestinations` | **2** | 300 с |
| `/novyj-god` (+ city/region), `/kontserty`, `/detyam-i-semyam` | `generateMetadata` + страница: `loadNewYearLandingData` x2 (all + city) -> `fetchCatalogSnapshot` -> `/api/public/events?landing=...&limit=200&offset=0,200,400` | **6-12** (2 x 3 или 2 x 6 стр.) | unstable_cache 300 с на (landing, offset) |
| клиентский `/api/new-year-ux-preview?index=1` и `?filters` | `buildThematicPreviewIndex` / `buildThematicPreviewData` -> те же 3 страницы | **+3 ... +6** | `Cache-Control: no-store`, внутри unstable_cache 300 с |
| `/cities/[slug]` | `cached-city-data` -> `/api/public/cities/:slug` (0-1) + `/api/public/destinations` (1) + articles | **1-2** | unstable_cache |
| `/venues/[slug]`, `/locations/[slug]` | `cached-venue-data` -> `/api/public/venues/:slug` | **1** (+scoped hydrate) | ISR 300 с |
| `/places`, `/places/c/[city]` | `cached-public-surfaces` -> `/api/public/venues?...` (0-1) + destinations (1) | **1-2** | unstable_cache |
| `/search` | `/api/public/search` (Prisma) | **0** | - |
| `/sitemaps/events.xml` | `sitemap-data.ts`: `for offset += 200` -> `/api/public/events?limit=200&offset=...` | **21** (ceil(4036/200)) | нет |
| `/sitemaps/venues.xml` | `freshVenuesForSitemap` -> `/api/public/venues?...freshHub` (soft 10 с) + по дублям slug `/api/public/venues/:slug` | **1** + по числу дублей | нет |
| `/sitemaps/cities.xml`, `static.xml`, landings/blog | destinations / статика / landings-catalog (<=1) | **0-1** | - |

## 2.3 Замеры прода (21.12 ~22:00 UTC)

| URL | HTTP | bytes | time, s |
|---|---:|---:|---:|
| `/api/public/events?limit=40&sort=popular` | 200 | 168 191 | **11.84** (холодный) |
| `/api/public/events?landing=new-year&limit=200&offset=0` | 200 | 643 711 | 0.38 |
| `/api/public/home` | 200 | 509 456 | 0.46 |
| `/api/public/stats` | 200 | 113 | 1.89 |
| `/api/public/destinations` | 200 | 67 090 | 0.17 |
| `/api/public/landings-catalog` | 200 | 5 289 | 0.10 |
| `/api/public/cities/moskva` | 200 | 356 929 | 1.02 |
| `/api/public/venues?limit=24` | 200 | 37 264 | **5.64** |
| `/api/public/search?q=концерт` | 200 | 2 173 | 0.21 |
| `/api/public/events?limit=1` (total=4036) | 200 | 15 748 | 0.22 |
| `/sitemaps/venues.xml` | 200 | 293 541 | 0.23 |
| `/sitemaps/cities.xml` / `static.xml` | 200 | 18 820 / 7 357 | 0.19 / 0.46 |
| `/sitemaps/events.xml` | **503** | 31 («Sitemap temporarily unavailable») | 0.14 |

## 2.4 Наблюдения

1. Каждый вызов `/api/public/events` (любая страница/`landing`) = 1 чтение полного DTO - 48 внешних хитов/сутки по nginx; SSR-трафик web->backend идёт loopback (`127.0.0.1:4000`) и в nginx-лог не попадает, т.е. реальное число чтений выше.
2. Самые «дорогие» публичные маршруты по числу полных чтений: `/sitemaps/events.xml` (21), `/novyj-god` + городские (6-12 SSR + до 6 клиентских), `/` (3-4).
3. `/sitemaps/events.xml` сейчас 503, при том что именно он делает 21 последовательное чтение каталога; открытые PR #170/#180/#182 выносят sitemap-подготовку off-request-path.
4. Первый запрос `/api/public/events?limit=40` - 11.8 с, `/api/public/venues?limit=24` - 5.6 с: совпадает по времени с memory-stall/PSI-картиной из [SIGKILL-отчёта](./sigkill-incidents-2026-12-21.md).

