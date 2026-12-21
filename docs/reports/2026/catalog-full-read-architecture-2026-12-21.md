# Аудит чтения полного каталога: инвентаризация, дубли, целевые индексы, single-flight (2026-12-21)

- Срез: 2026-12-21 ~22:00 UTC. Код: `origin/feat/next-monorepo` @ `9c916fa49`; прод-билд `2aa2b147` (21.12).
- Целевое состояние (владелец): **prepared DTO snapshot + специализированные индексы** (Events / Places / City / Landing index), точечная выдача без повторного чтения полного каталога. Общий каталог остаётся для национальной Афиши и глобальных операций; городская страница не грузит всю страну.
- Текущие прод-флаги (`.env` MSK + systemd overrides): `DAIBILET_TS_PUBLIC_CATALOG=1`, `DAIBILET_CATALOG_REBUILD_MODE=off`; `DAIBILET_CITY_SCOPE_FIRST` и `DAIBILET_PLACES_CITY_ONLY` **не включены**; web: `DAIBILET_PREPARED_EVENTS_SITEMAP_DIR=/opt/daibilet/var/sitemap-snapshots/events176-cut-1797874720838`, `DAIBILET_PREPARED_EVENTS_SITEMAP_SCOPE=msk-events-176`.
- **Наблюдение по prod prepared sitemap:** `pointer.json` -> current manifest `validUntil=1797880257900` (19:14 UTC), previous receipt `validUntil=1797878320838` (18:47 UTC); на 22:05 UTC оба истекли. `preparedSitemapResponse` работает fail-closed без fallback -> `/sitemaps/events.xml` отдаёт **503 «Sitemap temporarily unavailable»** с 19:14. Каталог `events176-cut-*` — статический «cut», продюсера продления lease нет.

## 1. Инвентаризация вызовов полного DTO

«Полный DTO» = массив всех публичных сессий (`PublicSessionDto[]`): `getPublicCatalogSessions`, `getPublicCatalogSessionsSoft`, legacy-адаптер `publicCatalogSessions`, `loadPublicCatalogRows` (SQL-пересборка).

| Место (upstream) | Функция-владелец | Что делает | Потребитель |
|---|---|---|---|
| `public-catalog.dto.ts:608` | `getPublicCatalogSessions` | определение: память/диск-снапшот (26 МБ, ~4070 сессий), rebuild single-flight | все ниже |
| `public-catalog.dto.ts:460` | `getPublicCatalogSessionsSoft` | soft-timeout обёртка (вызов `getPublicCatalogSessions` на :467) | city, venue |
| `public-catalog.dto.ts:498,520` | `resolveCatalogSelection` / refresh | `getPublicCatalogSessions(query.refresh===1)` | `/api/public/events`, count |
| `public-catalog.dto.ts:566` | `buildPublicCatalogDto` | page slice + `hydrateCatalogUpcomingSlots` | `GET /api/public/events` |
| `dto.js:368` | `warmPublicCatalogCache` | прогрев | invalidation/warm |
| `dto.js:4064` | `buildPublicHome` | full + `db.stats()` | `GET /api/public/home` |
| `dto.js:4130` | `buildPublicHomePreview` | full | `GET /api/public/home/preview` |
| `dto.js:4155` | `buildPublicStats` | full + SQL summary | `GET /api/public/stats` |
| `dto.js:4187` | `buildPublicSearch` | full + `destinationRows` (см. дубли) | legacy search |
| `dto.js:4410` | `buildPublicPromoBlocks` | full | `GET /api/public/promo-blocks` |
| `dto.js:4429` | `buildPublicLandingsCatalog` | full | `GET /api/public/landings-catalog` |
| `dto.js:4496` | `buildCatalogSessions` | full (forceRefresh) | CLI/legacy |
| `dto.js:4706` | `buildPublicCityPage` | full | legacy city page |
| `dto.js:4825,4882` | `buildPublicLandingPage(Managed)` | full | `GET /api/public/landings/:slug` |
| `dto.js:5130,5138` | `buildPublicEventPage` | full (ветки) | legacy event page |
| `dto.js:6700` | `destinationRows` | full -> destination rows | search/destinations |
| `dto.js:7030,7034` | `publicSessions` / `publicCatalogSessions` | адаптер + single-flight rebuild | все dto.js |
| `dto.js:7097` | `loadCanonicalPublicCatalogSessions` | -> `getPublicCatalogSessions` | adapter |
| `dto.js:8480` | `runLandingAudit` | full (forceRefresh) | CLI-аудит |
| `public-city.dto.ts:146-147` | `scheduleDestinationsRebuild` | full/hard soft | `GET /api/public/destinations` |
| `public-city.dto.ts:242-243` | `scheduleCityPageRebuild` | fallback, если `DAIBILET_CITY_SCOPE_FIRST!=1` | `GET /api/public/cities/:slug` |
| `public-venue-read.js:232` | `getCatalogSessions` | full | venue read |
| `public-venue-read.js:246` | `loadVenuePageCatalogSessions` | soft 2.5 с + scoped hydrate | `/api/public/venues/:slug`, `/locations/:slug` |
| `public-venue-read.js:2818` | venue list next-event | soft 1.5 с (без city scope) | `GET /api/public/venues` |
| `public-venue-read.js:2847` | venue sitemap freshHub | soft 10 с | `/sitemaps/venues.xml` |
| `server-entry.ts:75-76` | prewarm | `buildPublicCatalogDto(empty)` + warm city hub | старт/invalidation |
| `scripts/public-*-parity.ts`, `public-event-parity.ts` | CLI parity | full | только CLI |

## 2. Повторные загрузки одного поколения

| # | Сценарий | Что дублируется | Эффект |
|---|---|---|---|
| 1 | `dto.js:4187 buildPublicSearch` | `publicCatalogSessions` + `destinationRows` (:6700 -> снова `publicCatalogSessions`) | 2 чтения одной генерации на запрос; лишний полный проход (legacy-путь; новый `server-entry.ts` использует Prisma-хендлер) |
| 2 | `/novyj-god` (+city/region), `/kontserty`, `/detyam-i-semyam`: `generateMetadata` и страница | оба вызывают `loadNewYearLandingData` -> `buildNewYearPreviewData` (all + geo) -> `fetchCatalogSnapshot` -> 3 страницы `/api/public/events?landing=...&limit=200&offset=0/200/400`; вне single-flight | 6-12 чтений полного DTO на холодный рендер; параллельные metadata/page могут дублировать одинаковые fetch |
| 3 | Клиент `/api/new-year-ux-preview?index=1` и `?filters` | `buildThematicPreviewIndex` и `buildThematicPreviewData` строят один и тот же снапшот (3 страницы каждый) | +3...+6 чтений; `unstable_cache` 300 с сглаживает только тёплый путь |
| 4 | Home (`/`) + `/events` + `/podborki` | разные cache-key (`getHomeCatalog`, `getCachedCatalog`) -> каждый запрос читает полный DTO на бэкенде (в памяти: фильтр/сорт/фасеты) | N независимых чтений одной генерации |
| 5 | `public-city.dto.ts` при `DAIBILET_CITY_SCOPE_FIRST!=1` | `getPublicCatalogSessionsSoft` + `resolveCatalogSessionsByDestinationKeys` по тому же `catalogCache` | 2 обращения к одной генерации за запрос |
| 6 | `/sitemaps/events.xml` (stock path) | 21 последовательная страница `/api/public/events?limit=200` = 21 чтение полного DTO на генерацию | prepared-путь включён, но lease истёк -> 503 |
| 7 | `GET /api/public/home` + `/api/public/destinations` + `/api/public/landings-catalog` на `/` | каждое — отдельное полное чтение | 3-4 чтения на холодный рендер `/` |

## 3. Узкие маршруты: достаточно ли индекса/подготовленной проекции

| Маршрут | Сейчас | Целевая проекция | Что уже есть | Чего не хватает |
|---|---|---|---|---|
| `/cities/[slug]`, `/regions/[slug]`, city hub | флаг off: `getPublicCatalogSessionsSoft` (full) + index resolve; флаг on: `readPreparedCityCatalogIndex` (destinationIndex+byId) + `readPreparedCityVenueScope` + `destinationsCache`, холодный prepared -> 503 no-store | **City index** | механизм готов, тесты `public-city-handler.test.ts` («cold prepared hub sends no-store 503, while a true miss is still 404») | включить `DAIBILET_CITY_SCOPE_FIRST=1` на проде после прогретого prepared; затем сделать index-first дефолтом; убрать full fallback из city path |
| `/venues/[slug]`, `/locations/[slug]` | `getPublicCatalogSessionsSoft(2500)` + scoped hydrate (Prisma) | **Places index** | city venueScope существует только для city hub; `resolveCatalogSessionsByVenueKeys` использует общий `catalogCache.sessions` | prepared Places/venue projection (venueId/slug -> session ids + card fields) без чтения полного массива; hydrate по venue-scoped ids |
| `/places`, `/places/c/[city]` | `/api/public/venues` (lean SQL + `resolveCatalogSessionsByVenueKeys` или soft full 1.5 с) + `/api/public/destinations` (legacy full) | **Places index + Destinations projection** | `venues` list lean + `scopeProjection` | убрать soft full fallback; destinations читать из prepared index |
| `/novyj-god` (+city/region), `/kontserty`, `/detyam-i-semyam` | 6-12 чтений полного DTO через `/api/public/events?landing=...` (3 страницы x 2-4) | **Landing index** | `unstable_cache` 300 с на (landing, offset) | prepared per-landing snapshot (cards+slots) или landing-эндпоинт на индексе; один read на холодный рендер |
| `/sitemaps/events.xml` | prepared включён (env), но lease истёк -> 503; stock fallback недоступен по контракту | **prepared snapshot + lease** | `prepared-events-sitemap.ts`, `build-prepared-events-sitemap.ts` | продюсер-петля (republish до истечения lease) и/или явная fallback-политика; текущий cut статичный |
| `/sitemaps/venues.xml`, `cities.xml`, `static.xml` | venues: `/api/public/venues?freshHub` (soft full 10 с) + detail по дублям slug; cities/static: destinations/legacy | Places/Destinations snapshot | частично prepared | prepared venues/cities snapshot |
| `/` (home) | 3-4 полных чтения (events+destinations+landings-catalog) | Events index + projections | `unstable_cache` | prepared проекции для home-секций |
| `/events` (национальная Афиша) | полный DTO допустим (глобальная операция) | Events index | in-memory Soft-SWR | фильтр/сорт/фасеты по индексу, без пересборки на запрос |
| `/api/public/stats`, `/home`, `/home/preview`, `/landings-catalog`, `/landings/:slug`, `/promo-blocks` | legacy `dto.js` full reads | проекции (counts, landings index, promo) | кэши 5 мин | prepared-проекции |
| `/api/public/search` | новый `public-search-handler` -> Prisma (0 полного DTO) | — | готово | legacy `dto.js buildPublicSearch` — см. дубли |

## 4. Single-flight для одинаковых одновременных операций

**Уже есть (backend):**
- `public-catalog.dto.ts`: `catalogBuildPromise` (inline/child rebuild single-flight), `catalogDiskPromotePromise` (stat-gated promote), throttle `catalogChildSpawnedAt`;
- `public-city.dto.ts`: `pageBuildPromises` (per cacheKey) + `destinationsBuild`;
- `public-landing.dto.ts`: `pageBuilds`; `public-home.dto.ts`: `homeBuilds`; `dto.js`: `publicCatalogBuildPromise`.

**Нет / дублируется:**
- web `apps/web/app/new-year-ux-preview/preview-data.ts`: `fetchCachedCatalogPage` (unstable_cache) и `fetchCatalogSnapshot` без in-flight single-flight -> параллельные metadata/page/index-запросы дублируют одинаковые fetch;
- `apps/web/app/new-year-ux-preview/new-year-landing-data.ts`: `loadNewYearLandingData` без single-flight (вызывается из metadata и страницы);
- `apps/web/src/server/cached-catalog-data.ts` / `cached-home-data.ts`: `unstable_cache` без явного in-flight объединения холодных параллельных вызовов;
- `dto.js buildPublicSearch`: двойное чтение `publicCatalogSessions` (см. §2.1).

**Предложение:**
1. `apps/web/src/lib/single-flight.ts`: `runSingleFlight(key, fn)` — module-level `Map<key, Promise>`, удаление ключа в `finally`; тест `single-flight.test.ts` (same key -> 1 вызов; разные ключи -> 2; после settle -> новый вызов; rejection очищает map).
2. Применить в `preview-data.ts` к `fetchCatalogSnapshot(landingSlug)` (ключ `thematic-snapshot:${landingSlug}`) и в `new-year-landing-data.ts` к `loadNewYearLandingData(geoSlug)` (ключ `new-year-landing:${geoSlug ?? ''}`); `unstable_cache` остаётся для кросс-запросного кэша.
3. (Опционально) обернуть `getCachedCatalog(query)` ключом `catalog-query:${key}`; backend: убрать двойной вызов `publicCatalogSessions` в `buildPublicSearch` (передать уже полученные `sessions` в `buildPublicDestinationRowsFromSessions`).

## 5. Блокирующие тесты

- `apps/backend/src/catalog-full-read-guard.test.ts`: статический guard по исходникам `apps/backend/src/*.{ts,js}` (кроме `*.test.*`): подсчёт вызовов `getPublicCatalogSessions(`, `getPublicCatalogSessionsSoft(`, `publicCatalogSessions(`, `loadPublicCatalogRows(`; allowlist текущих call-site'ов (файл -> max count + причина). Любой новый вызов вне allowlist или превышение count -> падение теста. По мере PR allowlist уменьшается (city fallback, venue PDP, sitemap stock, legacy dto.js).
- `apps/web/src/lib/narrow-routes-no-full-catalog.test.ts`: узкие web-модули (`cached-city-data.ts`, `cached-venue-data.ts`, `cached-public-surfaces.ts`, `app/cities/[slug]/page.tsx`, `app/venues/[slug]/page.tsx`, `app/locations/[slug]/page.tsx`, `app/places/page.tsx`, `app/places/c/[city]/page.tsx`) не вызывают `/api/public/events` (эндпоинт полного DTO); в `app/sitemaps/[chunk]/route.ts` ветка `events` сначала вызывает `preparedSitemapResponse` (проверка порядка строк).
- Дальше (по мере появления индексов): рантайм-тесты по образцу `public-city-handler.test.ts`: cold prepared -> 503 no-store без вызова full loader; warm -> 200 без full loader.

## 6. PR-план (без изменения production)

| PR | Ветка | Содержимое |
|---|---|---|
| A (этот) | `docs/catalog-full-read-architecture-20261221` | этот аудит: инвентаризация, дубли, целевые индексы, single-flight, план тестов |
| B | `test/catalog-full-read-guard-20261221` | блокирующие guard-тесты (backend + web) + allowlist; регистрация в `test:ts` / `ci-test-files.txt` |
| C | `fix/newyear-preview-singleflight-20261221` | `single-flight.ts` + применение в `preview-data.ts`/`new-year-landing-data.ts` + юнит-тест |
| D (след.) | — | city index-first дефолтом (`DAIBILET_CITY_SCOPE_FIRST` по умолчанию on) + guard на отсутствие full-loader в city; убрать `getPublicCatalogSessions*` fallback из city path |
| E (след.) | — | продюсер events-sitemap (lease refresh loop), тест на истечение/503; prepared venues/cities snapshot |
| F (след.) | — | prepared Places/venue projection для `/venues/[slug]`, `/locations/[slug]`, `/places` |
| G (след.) | — | Landing index для `/novyj-god` и тематических лендингов (убрать `/api/public/events?landing=...` из request path) |
| H (след.) | — | проекции для `/api/public/home`, `/stats`, `/destinations`, `/landings-catalog`, `/landings/:slug`; убрать двойное чтение в legacy `buildPublicSearch` |

## 7. Приложение: факты по prod на 2026-12-21 22:05 UTC

- `DAIBILET_PREPARED_EVENTS_SITEMAP_DIR=/opt/daibilet/var/sitemap-snapshots/events176-cut-1797874720838` (web env) — каталог `deploy:deploy`, `drwxr-x---`; `pointer.json` (watermark 1797876657900) -> current `events-66e76e23-...` manifest `validUntil=1797880257900` (19:14 UTC), previous `events-1d5674b8-...` receipt `validUntil=1797878320838` (18:47 UTC).
- `/sitemaps/events.xml` -> 503 «Sitemap temporarily unavailable» (fail-closed, без fallback к stock-билдеру).
- `DAIBILET_CITY_SCOPE_FIRST` в `.env` отсутствует -> city index-first путь в prod не активен; `DAIBILET_PLACES_CITY_ONLY` также отсутствует.
- Прод-замеры API (для контекста): `/api/public/events?limit=40&sort=popular` 11.84 с (холодный), `/api/public/venues?limit=24` 5.64 с, `/api/public/cities/moskva` 1.02 с, `/api/public/landings-catalog` 0.10 с (данные: см. отдельный отчёт SIGKILL по MSK 2026-12-21).


