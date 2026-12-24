# Unified CityFirst Architecture (черновик, 2026-12-22)

- Код: `origin/feat/next-monorepo` @ `9c916fa49`; прод-билд `2aa2b147` (21.12).
- Связанный аудит: [catalog-full-read-architecture-2026-12-21.md](./catalog-full-read-architecture-2026-12-21.md).
- Цель: единый слой городских чтений (CityFirst) для всех разделов с выбором города. Каждый публичный запрос получает только необходимую проекцию данных, без повторной загрузки и разбора полного каталога. URL и SEO в этом этапе не меняются.
- Production не меняется; MSK/SPB, таймеры, feature flags и деплой не трогаются.

## 1. Что уже есть (факты на MSK, 2026-12-21)

> Уточнение 24.12: ниже исторический срез, не текущая приёмка. #195/#196/#186/#197 собраны в integration branch (#225): 851b6d63, CI 51603949731 — 3/3 SUCCESS; main ещё не включает #225, runtime wiring и активация не выполнены. Prepared sitemap имеет отдельный принятый цикл; Lite #208 в main с флагом OFF.

- Снапшот `/opt/daibilet/var/cache/public-catalog-dto.json`: **version 3**, 4070 сессий, `indexes`: `destinationIndex` (1103 ключа), `venueIndex` (3833), `slugIndex` (41480), `catalogFacets` (5). Пересборка таймером каждые 8 минут; активное поколение - pointer epoch **518**, sha `e6116b1c…`.
- Прототип #142 (`8b592ebdc`) merged, но **выключен**: `DAIBILET_CITY_SCOPE_FIRST` не задан в `.env`/drop-ins; `DAIBILET_PUBLIC_STARTUP_WARM=0`, `DAIBILET_PUBLIC_PREWARM_BEFORE_LISTEN` не задан; `DAIBILET_PERF_LOG` не задан.
- При флаге on city hub читает только производные in-memory структуры: `catalogCache.byId` (строится в `adoptCatalogCache` **только при флаге on**), `scopeProjection` venue-hub 500 (строится только при флаге on), `destinationsCache`. При отсутствии любого источника - `CitySnapshotUnavailable` -> **503 no-store** `{"error":"city_snapshot_unavailable"}` (без fallback на полный DTO).
- TTL без фонового обновления: venue `scopeProjection` - `expiresAt` 5 мин (`PUBLIC_CATALOG_CACHE_MS`), `destinationsCache` stale 30 мин, `catalogCache.staleUntil` 30 мин -> затем 503.
- `/api/public/destinations` и warm-путь (`scheduleDestinationsRebuild`) даже при флаге on читают полный DTO (`getPublicCatalogSessionsSoft/hard`) - прототип это не покрывает.
- `/sitemaps/events.xml`: prepared-режим включён env (`DAIBILET_PREPARED_EVENTS_SITEMAP_DIR/SCOPE`), но lease истёк (current `validUntil` 19:14 UTC, previous 18:47 UTC) -> 503.
- #166 (Places City Only, Web) и #169 (Canonical City Scope, API) - OPEN/Draft, не в prod; решают корректность городской выдачи, не заменяют CityFirst.

## 2. Две схемы URL (не менять)

| Схема | Примеры | Как резолвится сейчас |
|---|---|---|
| Городские разделы (city-first) | `/moscow/events`, `/moscow/places`, `/moscow/podborki`, `/moscow` (city hub) | `NEXT_PUBLIC_CITY_URL_MODE=city-first` (`isCityFirstUrlMode()`), `isCityFirstLegacyRouteSlug(segment)`; `[segment]/page.tsx`, `[segment]/events/page.tsx`, `[segment]/places/page.tsx`, `[segment]/podborki/page.tsx` |
| Мультилендинги (категория + город) | `/novyj-god/moscow`, `/festivali/moscow`, `/teatry/moscow` | `[segment]/[segment2]/page.tsx` -> `resolveLandingRouteFromLocation` -> `resolveCategoryFirstRoute`; `landingCategoryHref(slug, city)` -> `/{categoryPath}/{city}` для `MULTI_CITY_LANDING_SLUGS`; обратный порядок `/moscow/novyj-god` редиректится (`resolveMisorderedLandingRedirect`) |

Замечание: в текущем реестре `LANDING_SLUG_BY_CATEGORY_PATH` есть `novyj-god`, `kontserty`, `detyam-i-semyam`, `neobychnye-teatry`; slug'и `festivali` и `teatry` **пока не зарегистрированы**. Контракт CityFirst должен быть slug-агностичным (`landingSlug + citySlug`) и покрывать новые категории без изменения URL/SEO.

## 3. Единый контракт CityFirst (без дублирующих механизмов)

**Принцип:** CityFirst - не новый каталог, а единый контракт чтения городской проекции по поколению каталога. Все существующие производные (`destinationIndex`, `venueIndex`, `scopeProjection`, `city-venue-projection`, `prepared-events-sitemap`) остаются частями одного контракта.

> Уточнение контракта: «одно поколение» — одна проверенная идентичность источника, не один физический pointer-файл для всех форматов. #196 реализует изолированный CityFirst pointer v1 (sequence/watermark, payload SHA, validFrom/validUntil); Lite в main использует отдельную существующую схему pointer v3 (manifest SHA, sourceBuiltAt), R2 — действующий MSK catalog_pointer/LKG, prepared sitemap — свой существующий manifest/pointer/revisions. Это разные уже имеющиеся форматы, не взаимозаменяемые файлы. Связь source identity и atomic accept ещё требует review; новый пер-city формат или издатель запрещён. readCityProjection, materialization, rollout-флаги ниже — целевой дизайн, не существующий runtime API.

1. **Поколение (generation identity).** Единственный источник истины - поколение каталога: `{epoch, builtAt, sha}` (pointer) + `snapshot.builtAt`. Любое городское чтение фиксирует поколение и возвращает его с данными; смешивать проекции разных поколений запрещено.
2. **Артефакты одного поколения.** Снапшот v3 (sessions + индексы) + подготовленные городские проекции, материализуемые на публикации/adopt:
   - `city:{cityKey}:events` - карточки, фасеты, счётчики, слоты/ссылки покупки (PR-D);
   - `city:{cityKey}:places` - площадки/локации, счётчики (PR-F; обобщение `city-venue-projection`);
   - `city:{cityKey}:landings` - подборки/лендинги города (PR-G);
   - `city:{cityKey}:facets` - фасеты города (часть Events, отделяемая).
   Цель — принимать проекции одного доказанного источника с lease/expiry и атомарной публикацией по существующему соответствующему контракту. Это не требование общего физического pointer; порядок согласованного accept между форматами ещё не реализован.
3. **Reader.** Один резолвер: `readCityProjection(generation, cityKey, domain)` -> `{identity, data}` | `Unavailable`. Реализация переиспользует `destinationIndex`/`venueIndex`/`byId`/`scopeProjection`; узкий маршрут **никогда** не вызывает `getPublicCatalogSessions*`/`publicCatalogSessions`/`loadPublicCatalogRows`.
4. **Single-flight.** In-flight dedupe по ключу `(generation, cityKey, domain)` (для web - `runSingleFlight` из PR-C); фоновый публикатор - single-flight, один на поколение.
5. **Флаги.** Один корневой флаг `DAIBILET_CITY_FIRST=1` (совместим с `DAIBILET_CITY_SCOPE_FIRST`) + поэтапные под-флаги по доменам (`..._EVENTS`, `..._PLACES`, `..._LANDINGS`) для rollout. `NEXT_PUBLIC_CITY_URL_MODE` остаётся только про URL, не про источник данных.
6. **Отказы.** Холодный/истёкший/повреждённый/несовпадающее поколение -> `503 no-store` (`city_projection_unavailable`) без неявного чтения полного DTO. Явная fallback-политика (ограниченный soft-fallback) - только по отдельному решению владельца, не по умолчанию. Web-слой корректно обрабатывает 503 (без 500).
7. **Публикация и lease.** Продюсер: пересборка/материализация проекций <= 5 мин (меньше TTL `scopeProjection`), атомарная запись + pointer, lease с продлением; алерты на истечение; старт API - prewarm-гейт (`PREWARM_BEFORE_LISTEN`/`STARTUP_WARM`) до listen.
8. **Согласованность.** `byId`/индексы создаются при adopt независимо от момента включения флага (или резолвер строит их лениво один раз с single-flight), чтобы включение флага без рестарта/без adopt не давало 503.
9. **Единственный экземпляр механизма.** `city-venue-projection.js` (из #142) обобщается до общей проекции города; не создавать параллельные `city-index` файлы/форматы. `prepared-events-sitemap` - частный случай публикации поколения (lease + pointer).

## 4. Матрица готовности CityFirst по разделам

Колонки: (1) есть ли подготовленный индекс; (2) используется ли в prod; (3) флаги; (4) полных чтений сейчас; (5) fallback на общий каталог; (6) холодный старт; (7) отсутствующий/повреждённый индекс; (8) согласованность поколений.

| Раздел | 1. Индекс | 2. Prod | 3. Флаги | 4. Полных чтений сейчас | 5. Fallback | 6. Холодный старт | 7. Нет/битый индекс | 8. Поколения |
|---|---|---|---|---|---|---|---|---|
| **Городские хабы** (`/moscow`, `/cities/[slug]`) | да: `destinationIndex` + `byId` + `scopeProjection` + `destinationsCache` | **нет** (флаг off) | `DAIBILET_CITY_SCOPE_FIRST`; `NEXT_PUBLIC_CITY_URL_MODE=city-first` | flag off: `getPublicCatalogSessionsSoft` (1) + index resolve по тому же `catalogCache`; flag on: 0 в city-пути (destinations/warm - полный) | flag on: нет (503); flag off: soft full | flag on: 503 до warm/adopt; startup warm off (`DAIBILET_PUBLIC_STARTUP_WARM=0`) | fail-closed 503; v1-снапшот без `destinationIndex` -> 503; TTL: venue 5 мин, catalog/destinations 30 мин -> 503 | `source`/`venueSource` identity в page-cache; mismatch -> 503; pointer epoch 518 |
| **Events (город)** (`/moscow/events`) | частично (`destinationIndex` city->session ids), но API не использует | нет | `NEXT_PUBLIC_CITY_URL_MODE=city-first` (web) | `/api/public/events?city=` -> `buildPublicCatalogDto` -> `getPublicCatalogSessions` (1) на запрос; metadata+page через `unstable_cache` 300 с; + `loadCityDto` (city, full при flag off) | да: всегда полный каталог + JS-фильтр | полный rebuild/promote (SQL `loadPublicCatalogRows`) | n/a (нет индекса в пути) | `catalogCache` 30 мин stale; rebuild 8 мин; `generatedAt` |
| **Places** (`/moscow/places`, `/places/c/[city]`, `/places`, `/venues/[slug]`, `/locations/[slug]`) | частично: `venueIndex` в снапшоте; `scopeProjection` 500 только при флаге | нет | `DAIBILET_CITY_SCOPE_FIRST` (только scopeProjection); `DAIBILET_PLACES_CITY_ONLY` — OPEN #166 (web), #169 (API), не в prod | `/api/public/venues?city=`: index по `catalogCache.sessions` (полный массив в памяти) или soft full 1.5 с; PDP: `getPublicCatalogSessionsSoft(2500)` (1) + scoped hydrate; `/api/public/destinations`: soft full (1) | да: soft full / `resolveCatalogSessionsByVenueKeys` | полный promote каталога при первом вызове; prepared нет | n/a; ошибки -> soft full/503 | `scopeProjection` привязан к hub-entry (5 мин); identity в city |
| **Search и autocomplete** (`/api/public/search`, `/api/public/venues?…`) | не нужен: Prisma SQL (`public-search-handler` -> `public-search.dto.ts`, `ACTIVE_SESSION_SQL`) | да | — | search: 0 полного DTO (legacy `dto.js buildPublicSearch` не используется `server-entry`, но остаётся 2 чтения в legacy-пути); autocomplete venues: 0-1 soft full (при явном city — index) | SQL (live DB) | n/a | n/a | live DB (не снапшот) — допустимо; не смешивать с проверками по снапшоту |
| **Подборки** (`/podborki`, `/podborki/c/[city]`, `/moscow/podborki`) | нет (legacy `buildPublicLandingsCatalog` из `dto.js`) | да (legacy full) | `NEXT_PUBLIC_CITY_URL_MODE`; `resolvePodborkiCityMetaPilot` (pilot-города) | `/api/public/landings-catalog` (1 полный), `/api/public/destinations` (1 soft full) на рендер; кэш 5 мин | да: полный | полный rebuild/кэш | n/a | legacy-кэши 5 мин; identity нет |
| **My Day** (`/my-day`) | нет | — | — | клиент: `/api/public/events?city=...&limit=48&sort=popular` (1 полный на запрос), `/api/public/events?city&q` (1), `/api/public/venues?family&city&limit=500` (lean + soft full для next-event), `/api/day-route/matches` (Prisma) | да: полный events | полный promote | n/a | снапшот поколение |
| **Мультилендинги** (`/novyj-god/moscow`, `/festivali/moscow`, `/teatry/moscow`) | нет; `festivali`/`teatry` пока не в реестре slug'ов | — | — | через landing preview: 6-12 полных чтений на холодный рендер + 3-6 клиентских (см. ниже) | да: полный | полный | n/a | `unstable_cache` 300 с; `generatedAt` |
| **Новогодние и тематические** (`/novyj-god`, `/kontserty`, `/detyam-i-semyam` + city) | нет | да (полный) | — | 6-12 холодных + 3-6 клиентских (`/api/public/events?landing=...&limit=200`); PR-C single-flight убирает дубли, не чтения | да: полный | полный | n/a | `unstable_cache` 300 с на (landing, offset) |
| **Главная + городские блоки** (`/`, `HomeCityAwareSections`) | нет | да (полный) | — | `/`: 3-4 полных чтения (events+destinations+landings-catalog); городской блок: `fetch('/api/public/events?city=...&limit=40&sort=popular')` — 1 полный на запрос | да: полный | полный | n/a | `unstable_cache` 300 с + теги |
| **Sitemap events** (`/sitemaps/events.xml`) | да: `prepared-events-sitemap` (manifest+pointer+lease) | env включён, но **lease истёк** -> 503 | `DAIBILET_PREPARED_EVENTS_SITEMAP_DIR/SCOPE` | prepared: 0; stock-путь: 21 страница = 21 полное чтение | prepared: нет (fail-closed); stock: полный | n/a (prepared); stock — полный | истёкший/битый lease -> 503 без stock fallback | manifest revisions + sequence/validUntil; предыдущее поколение (previous) |
| **Destinations / home / stats / landings** (служебные) | нет (legacy `dto.js`) | да | — | `/api/public/destinations` (1 soft full), `/api/public/home` (1), `/api/public/stats` (1), `/api/public/landings/:slug` (1) | да: полный | полный | n/a | legacy-кэши 5 мин |

## 5. Обновлённая карта полного чтения (28 call-sites, ledger PR-B)

Полный DTO = `getPublicCatalogSessions*` / `publicCatalogSessions` / `loadPublicCatalogRows` (без вычета объявлений функций):

| Файл | Call-sites | Где |
|---|---:|---|
| `dto.js` | 17 | 368 warm; 4064 home; 4130 home/preview; 4155 stats; 4187 search (+6700 destinationRows double); 4410 promo-blocks; 4429 landings-catalog; 4496 buildCatalogSessions; 4706 city page legacy; 4825/4882 landing page; 5130/5138 event page legacy; 6700 destinationRows; 7030 publicSessions; 8480 runLandingAudit |
| `public-catalog.dto.ts` | 3 | soft wrapper (:467), refresh/count (:498/:520), hydrate helper |
| `public-city.dto.ts` | 4 | destinations rebuild (:146-147), city flag-off fallback (:242-243) |
| `public-venue-read.js` | 4 | getCatalogSessions (:232), venue PDP soft 2.5s (:246), venues list soft 1.5s (:2818), venues sitemap freshHub 10s (:2847) |

Итого **28**. Маршруты/потребители — см. §1–4 и [аудит 2026-12-21](./catalog-full-read-architecture-2026-12-21.md). Целевое значение ledger для узких городских маршрутов — **0** (городские чтения не должны попадать в этот список; записи `dto.js` допустимы только для национальной Афиши/глобальных операций).

Дубли поколения (кратко): legacy search 2 чтения; landing metadata+page (6-12 cold, PR-C убирает дублирование in-flight, не чтения); client index+filters (3-6); home 3-4; city flag-off soft+index; stock sitemap 21.

## 6. Очерёдность реализации (предложение, после согласования)

| Шаг | Работа | Зависимости | Критерий приёмки |
|---|---|---|---|
| 0 | PR-A (#185 docs), PR-B (#186 guards), PR-C (#187 single-flight) | — | ревью+мерж владельцем; guards зелёные; ledger=28; typecheck 0 |
| 1 | **Foundation CityFirst** (владелец approves): публикация/lease городских проекций (<=5 мин), безопасный startup (prewarm-гейт), `byId` при adopt, единый `readCityProjection`, флаги `DAIBILET_CITY_FIRST` + доменные под-флаги, alerting на lease/TTL | шаг 0 | ни один узкий маршрут не вызывает full-loader (guard); cold/expired/corrupt -> 503 без неявного full-fallback; generation identity проверяется; 24ч без 503 |
| 2 | **PR-E Events Sitemap lease** (P0: prod `/sitemaps/events.xml` = 503 с 19:14) | независимо | lease не истекает 24ч; parity loc/lastmod vs stock на одном поколении; атомарная публикация + откат; нет тяжёлой генерации на request path |
| 3 | **PR-D Events CityFirst** (`/moscow/events`, `/api/public/events?city=`, My Day events, home city blocks) | шаг 1 | parity карточек/фасетов/счётчиков/слотов/ссылок для N городов (Москва, СПб, Казань, Смоленск + регионы); 0 full-loader вызовов; guard ledger не растёт; URL/SEO без изменений |
| 4 | **PR-F Places CityFirst** (`/moscow/places`, `/places/c/[city]`, `/places`, `/venues/[slug]`, `/locations/[slug]`) | шаг 1 (можно параллельно с D) | parity 7/7/8/8 + новые города; no soft full на узких маршрутах; identity/TTL/503 как в контракте |
| 5 | **PR-G Landing Index** (`/novyj-god`, `/kontserty`, `/detyam-i-semyam`, мультилендинги `/novyj-god/moscow` и др., `/podborki`) | шаг 1 (можно параллельно с D/F) | parity HTML/данных/metadata/slots; 0 чтений полного каталога в landing path; slug-агностичный контракт (покрывает `festivali`/`teatry` без правок SEO) |
| 6 | **#166 Web city-only**, **#169 API canonical city scope** | после F (Places) | границы городской выдачи совпадают с city-only контрактом; тесты `places-city-only`/`canonical-city-scope` зелёные |
| 7 | Аудит после включения: ledger=0 для городских маршрутов, метрики памяти/латентности, отчёт | 3-5 | отдельный отчёт; сокращение HTTP-запросов не считается доказательством сокращения памяти |

Ограничения этапа: production не менять; MSK и SPB не трогать; таймеры и feature flags не менять; не деплоить; не менять SEO-политику; не объединять PR в одну ветку; не переписывать работающие механизмы без доказанного выигрыша; не считать сокращение HTTP-запросов доказательством сокращения памяти.



