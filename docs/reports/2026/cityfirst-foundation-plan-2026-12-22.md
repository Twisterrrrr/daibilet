# CityFirst Foundation — implementation plan (2026-12-22)

Статус: план, без изменений кода, флагов, таймеров и production.
Опирается на: аудит полного чтения (#185), CityFirst-архитектуру (#188), guard-ledger (#186), EventPage gate (#190/#191).

## 1. Исходные факты

- #142 (City hubs / index-first) merged; production-флаг `DAIBILET_CITY_SCOPE_FIRST` **выключен** — city-страница идёт legacy-путём (soft full DTO).
- Подготовленный индекс уже есть в v3-снапшоте `public-catalog-dto.json`: `destinationIndex` 1103, `venueIndex` 3833, `slugIndex` 41480, `catalogFacets` 5.
- Холодный старт: prepared → `503 no-store` (`city_snapshot_unavailable`) — safe, но без прогрева/фолбэка.
- TTL без фонового обновления: `scopeProjection` живёт до `expiresAt = builtAt + 5 мин`, `destinationsCache`/`catalogCache.staleUntil` 30 мин; фонового цикла обновления CityFirst-источников нет.
- `byId`-карта строится в `adoptCatalogCache` только при включённом флаге → включение флага на «тёплом» процессе без рестарта даёт 503 до следующего adopt.
- Sitemap lease (`events.xml` prepared) истёк (fail-closed 503) — отдельная P0-линия (PR-E), не смешивать с CityFirst.
- Full-read ledger (#186): 28 call-sites — `dto.js` 17, `public-catalog.dto.ts` 3, `public-city.dto.ts` 4, `public-venue-read.js` 4.

## 2. Целевой контракт (единый, без дублирующих механизмов)

`cityProjection = { generation, cityKey, collection, version, builtAt, leaseUntil, items, facets }`
- `collection`: `events` | `places` | `landings`;
- `generation`: `{ epoch, sha256, builtAt, leaseUntil }` из атомарного manifest; страница/ответ привязан к поколению;
- read path: `readCityProjection(generation, cityKey, collection)` — только из подготовленной проекции, **без fallback** на полный DTO;
- cold/expired/corrupt/manifest mismatch → `503 no-store` (fail-closed), а не 0/200 и не full DTO;
- single-flight на загрузку проекции; никаких «частично full DTO» в узких маршрутах.

## 3. Фазы Foundation (каждая — отдельный PR + приёмка)

**F0. Предусловия**
- Проверить parity записей #142 на живом поколении (7/7 городских списков, включая Москву) и зафиксировать baseline.
- Завести имена флагов (все default off): `DAIBILET_CITY_FIRST` (мастер), `DAIBILET_CITY_FIRST_EVENTS`, `_PLACES`, `_LANDINGS`.
- Ledger #186 обновляется в каждом PR, где меняется набор full-read путей (тест должен оставаться зелёным).
- Acceptance: parity-report, ledger-тест зелёный, флаги не включены.

**F1. Публикация и lease проекций**
- Продюсер (таймер/хук после rebuild DTO, ≤5 мин): пишет `var/cache/city/{cityKey}/{collection}.json` + `manifest.json` `{epoch, sha256, builtAt, leaseUntil}`; атомарный rename; предыдущее поколение сохраняется до истечения lease.
- Никаких тяжёлых вычислений в request-path.
- Acceptance: 24 ч без протухшего lease на staging; crash-safety (kill -9 продюсера → старое поколение цело); явный алерт при `leaseUntil - now < 2 мин`.

**F2. Безопасный startup**
- `adoptCatalogCache` строит `byId`/индексы независимо от флага (чтобы flip не давал 503).
- `DAIBILET_PUBLIC_PREWARM_BEFORE_LISTEN=1` (гейт готовности до listen) для CityFirst-источников.
- Acceptance: холодный рестарт API → первый запрос city-проекции 200 (после готовности), без 503-шторма.

**F3. Read path**
- Модуль `city-projection-read` (manifest → verify sha/size/version → проекция; single-flight; fail-closed 503).
- Убрать legacy-ветку `getPublicCatalogSessionsSoft` из city-маршрута при флаге on.
- Acceptance: guard-ledger для city-маршрутов = 0 полных чтений; тесты на expired/corrupt/manifest-mismatch → 503.

**F4. Доменные PR (после F1–F3)**
- PR-D Events (city projection из `destinationIndex` + карточные поля; parity фильтров/порядка/счётчиков/слотов/ссылок).
- PR-F Places (venues scope / `city:{cityKey}:places`; identity/TTL; 7/7/8/8 parity #142); затем #166 (Web city-only) и #169 (API scope).
- PR-G Landings (`landing:{slug}:{cityKey}`; metadata+page+client из одной проекции; single-flight #187-совместимый).
- Acceptance каждого: parity до/после на фикстурах, 0 full-read, SEO-инварианты (canonical/robots/sitemap) без изменений.

**F5. Активация**
- По одному домену, канареечный город (не Москва/СПб), 24 ч наблюдение, откат = флаг off (старый путь не удаляется до принятия).
- Acceptance: 200/503-метрики, latency, отсутствие роста ошибок; отдельный GO владельца на каждый домен.

**F6. Наблюдаемость**
- Счётчики: `city_projection_reads_total{collection}`, `city_projection_503_total{reason}`, `city_generation_age_seconds`, `full_read_narrow_route_total` (через ledger-тест в CI).
- Acceptance: дашборд/лог-строки видны, алерты на 503>N и age>300s.
