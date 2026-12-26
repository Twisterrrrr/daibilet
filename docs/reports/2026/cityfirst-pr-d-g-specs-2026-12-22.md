# CityFirst: технические спецификации PR-D – PR-G (черновик, 2026-12-22)

> Уточнение 24.12: PR-D/F/G остаются предложениями после isolated CityFirst (#225 @851b6d63, CI 3/3, не merged в main и не deployed); PR-E исторический backlog 21.12, не заявление о текущем состоянии sitemap. Lite #208 merged, flag OFF, D01 отдельный эксперимент HOLD. Не создавать дублирующий reader/pointer/издателя; приёмка на точном source identity, MSK sole publisher, SPB только producer при отдельных GO.

- База: `origin/feat/next-monorepo` @ `9c916fa49`; см. [Unified CityFirst Architecture](./cityfirst-unified-architecture-2026-12-22.md) и [аудит 2026-12-21](./catalog-full-read-architecture-2026-12-21.md).
- Общие ограничения для всех PR: production не менять; MSK/SPB, таймеры, feature flags, деплой, SEO-политику не трогать; не объединять PR в одну ветку; не переписывать работающие механизмы без доказанного выигрыша; сокращение HTTP-запросов не считать доказательством сокращения памяти.
- Общий Definition of Done: backend typecheck + `backend:test:ts`; `web typecheck` (0 ошибок) + `web:test:ci`; guard-ledger PR-B не растёт; ledger городских маршрутов стремится к 0; отдельный PR с точным SHA и критериями ниже.

## PR-D — Events CityFirst

**Цель:** городская выборка events (карточки, фильтры, группировка, счётчики, сеансы, билетные ссылки) без загрузки полного Events DTO.

**Сейчас:** `/moscow/events` -> `resolveCity` (`/api/public/cities/:slug`) + `getCachedCatalog(parseCatalogPageQuery({city}))` -> `/api/public/events?city=...` -> `buildPublicCatalogDto` -> `getPublicCatalogSessions` (1 полное чтение) + фильтр/сорт/фасеты в JS; metadata+page через `unstable_cache` 300 c. Тот же `/api/public/events?city=...` используют: My Day (`/api/public/events?city=...&limit=48&sort=popular`, `?q=`), городские блоки главной (`HomeCityAwareSections`), подборки.

**Контракт:** `readCityProjection(generation, cityKey, 'events')` -> `{ identity, items/pageSlice, total, facets, slots }`; проекция строится из `destinationIndex` (city -> session ids) и карточных полей поколения; hydrate слотов только для запроса страницы (текущие лимиты `hydrateCatalogUpcomingSlots(page, 4)`; для venue-rail 96) через Prisma по выбранным eventIds. Фильтры/сортировки/группировка/фасеты — по тому же контракту, что сейчас (поведение не меняется).

**Scope:** `apps/backend` (резолвер/проекция; `public-catalog.dto.ts` / новый модуль), выбор по `DAIBILET_CITY_FIRST_EVENTS=1`; web-страницы не меняют URL/SEO; при необходимости — прокси web не меняется.

**Non-goals:** национальная Афиша `/events` (без города) — без изменений; URL/canonical/robots/metadata — без изменений; таксономия и landing-правила — без изменений; прод-флаги — не включать.

**Критерии приёмки:**
- parity по городам (Москва, СПб, Казань, Смоленск, регион: МО/ЛО/Татарстан): совпадение множества и порядка карточек, `total`, facets, слотов и purchase/widget ссылок (исключая `generatedAt`) на одном поколении;
- 0 вызовов full-loaders на городском запросе (расширение ledger в `catalog-full-read-guard.test.ts` — только уменьшение);
- cold/expired/missing/corrupt -> 503 no-store без неявного чтения полного DTO;
- guard-тесты и typecheck зелёные; замеры памяти/латентности — отдельным отчётом (не по числу HTTP-запросов).

**Зависимости:** Foundation CityFirst (публикация/lease, `readCityProjection`, generation identity); `destinationIndex` v3.

## PR-E — Events Sitemap lease

**Симптом (факты 21.12):** web env `DAIBILET_PREPARED_EVENTS_SITEMAP_DIR=/opt/daibilet/var/sitemap-snapshots/events176-cut-1797874720838`, `SCOPE=msk-events-176`; `pointer.json` watermark 1797876657900 -> current manifest `validUntil=1797880257900` (19:14 UTC), previous receipt `validUntil=1797878320838` (18:47 UTC); на 22:05 оба истекли -> `/sitemaps/events.xml` **503** (fail-closed, без stock-fallback). Каталог `events176-cut-*` статический, продюсера продления lease нет.

**Цель:** безопасное обновление готового XML (lease), атомарная публикация и откат; тяжёлую генерацию не возвращать на пользовательский запрос.

**Scope:** продюсер (CLI/таймер): генерация бандла из API текущего поколения с receipt (`scope`, `sequence`, `validFrom/validUntil`, `revisions` r2/freshness/eventPage/calendar, `counts`) -> tmp + manifest digest -> atomic pointer rename; lease renewal до истечения; previous retain; `rollback <dir> <scope>` без понижения watermark; router `preparedSitemapResponse` остаётся fail-closed; алерт на остаток lease.

**Non-goals:** membership/lastmod/URL/SEO sitemap — без изменений; stock-генерация в request path — не основной путь; таймеры на проде не менять без владельца.

**Критерии приёмки:**
- 24 ч lease непрерывен (нет 503), принудительное продление проверено;
- parity loc/lastmod prepared vs stock на одном поколении (полный diff);
- атомарность: kill/crash при публикации не портит current; rollback возвращает previous без понижения watermark;
- тяжёлая генерация не выполняется в обработчике пользовательского запроса (тест/лог);
- алерт при `validUntil - now < threshold`.

**Зависимости:** нет (P0 — прод сейчас отдаёт 503).

## PR-F — Places CityFirst

**Цель:** подготовленные городские проекции Places/venues; устранить полное чтение Places/venues на узких маршрутах (`/moscow/places`, `/places/c/[city]`, `/places`, `/venues/[slug]`, `/locations/[slug]`, city-hub venue scope).

**Сейчас:** `venueIndex` (3833 ключа) и `scopeProjection` (venue-hub 500) есть в #142, но флаг off; venues list — lean SQL + `resolveCatalogSessionsByVenueKeys` по полному `catalogCache.sessions` или soft full 1.5 c; PDP — `getPublicCatalogSessionsSoft(2500)` + scoped hydrate (96) Prisma; `/api/public/destinations` — soft full; #166 (Web city-only) и #169 (API canonical scope) — OPEN/Draft, не в prod.

**Контракт:** `city:{cityKey}:places` — проекция (venue id/slug/канонический путь/indexability/counts/nextSlot/координаты) из `venueIndex` + canonical venue snapshot поколения; обобщение `city-venue-projection.js` (не плодить новый формат); generation identity; hydrate слотов только по venue-scoped session ids.

**Non-goals:** семантику и границы #166/#169 не менять (они принимаются после F как контракты поверх CityFirst); URL/SEO — без изменений; общенациональные списки площадок — без изменений.

**Критерии приёмки:**
- parity 7/7/8/8 из #142 (Москва, СПб, Казань, Великий Новгород, МО, ЛО, Татарстан, unknown) + новые города; сравнение без `generatedAt`;
- 0 full-loader вызовов в venues/places/city-hub venue-scope путях (guard-ledger);
- cold/missing/corrupt/expired -> 503 no-store; identity mismatch -> 503;
- typecheck/tests зелёные; SEO/URL без изменений.

**Зависимости:** Foundation CityFirst; можно параллельно с PR-D.

## PR-G — Landing Index

**Цель:** единая подготовленная проекция мультилендингов (Новый год, тематические, городские варианты), устранение повторной сборки metadata/page/client.

**Сейчас:** `new-year-ux-preview/preview-data.ts` -> `/api/public/events?landing=...&limit=200&offset=0/200/400` (3 страницы на снапшот; 6-12 полных чтений на холодный SSR + 3-6 клиентских); PR-C (single-flight) убирает дубли in-flight, но не чтения; `/podborki` -> `/api/public/landings-catalog` + `/api/public/destinations` (legacy full); мультилендинги `/novyj-god/moscow` идут через `[segment]/[segment2]/page.tsx` -> `LandingRoutePage` c `citySlug`; slug'и `festivali`/`teatry` пока не зарегистрированы -> контракт должен быть slug-агностичным.

**Контракт:** `landing:{landingSlug}:{cityKey?}` — подготовленная проекция (карточки + слоты + фасеты + счётчики + входные данные metadata); один read на metadata+page+client (через серверный/API-слой + single-flight); generation identity; city-варианты используют тот же контракт с `cityKey`.

**Non-goals:** URL/canonical/robots/metadata — без изменений; порядок/группировка/фильтры/слоты/цены — без изменений; не объединять с PR-D в одну ветку.

**Критерии приёмки:**
- parity рендера/данных: те же карточки/порядок/группы/фасеты/счётчики/слоты; metadata (title/description/canonical/robots) — без изменений;
- 0 полных чтений в landing path (guard-ledger);
- один snapshot build на запрос (PR-C) и отсутствие дублей metadata/page/client;
- cold/expired/missing -> 503 no-store (или согласованная политика);
- slug-агностичность: тест с произвольным `landingSlug + citySlug`;
- typecheck/tests зелёные; SEO без изменений.

**Зависимости:** Foundation CityFirst; PR-C (single-flight); нормализация `cityKey` из PR-D/PR-F.

