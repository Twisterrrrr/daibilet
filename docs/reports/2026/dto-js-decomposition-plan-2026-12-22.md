# dto.js decomposition — Events отдельно, Places + Admission отдельно (2026-12-22)

Статус: план; код не меняется. Связано с CityFirst Foundation plan и full-read ledger (#186).

> Уточнение 24.12: D01 (изолированный эксперимент perf/dto-d01-stage2-20261223 @76ecdffd) HOLD на интеграцию до доказанного контрольного snapshot/source identity. Main #208 Lite уже предоставляет compact Events listing read-path и compose/filter/facet helpers, флаг OFF. Переиспользовать их контракты; не создавать вторую listing projection, параллельный city pointer или publisher. Listing/detail/schedule/aggregates — границы исследуемых DTO, не активированный runtime. CityFirst #225 @851b6d63 имеет обычный CI 3/3, но не merged в main и не активирован. MSK остаётся единственным издателем и serving; SPB — будущий producer после отдельных разрешений. Admission — самостоятельный домен посещения Place, не подтип Event; публичные URL/checkout/finance неизменны.

## 1. Факты

- `apps/backend/src/dto.js` — **8450 строк, 74 экспорта**; единый «монолит» публичных и admin DTO.
- Full-read ledger (#186): 28 call-sites — `dto.js` **17**, `public-catalog.dto.ts` 3, `public-city.dto.ts` 4, `public-venue-read.js` 4.
- 17 call-sites в `dto.js` (по аудиту #185): warm (368), home (4064), home/preview (4130), stats (4155),
  search legacy (4187) (+ `destinationRows` 6700 → двойное чтение), promo-blocks (4410), landings-catalog (4429),
  buildCatalogSessions (4496), city legacy page (4706), landing page (4825/4882), event legacy page (5130/5138),
  destinationRows (6700), publicSessions (7030), runLandingAudit (8480).
- Потребители: `server.js`/`server-entry.ts` (API-роуты), `public-*` модули, admin-хендлеры, скрипты.
- Ограничения: без изменения поведения; при переносе путей обязателен синхронный апдейт ledger #186 в том же PR
  (иначе guard-тест упадёт по пути к файлу).

## 2. Целевые границы модулей

```
apps/backend/src/catalog/
  shared/            — доступ к каталогу и общие примитивы (без доменных импортов)
  events/            — Events read model
  places-admission/  — Places (venues/cities/destinations) и Admission-часть
apps/backend/src/dto.js  — тонкий фасад (re-export), затем admin/orders — отдельной фазой
```

**shared** (первый шаг, база для всех):
- `catalog-cache.ts`: `getPublicCatalogSessions`, `getPublicCatalogSessionsSoft`, `catalogCache` meta
  (`builtAt`, `epoch`, `snapshotVersion`, `expiresAt/staleUntil`), adopt/promote disk cache;
- общие хелперы: `plainText`, падежи/нормализация, карточки-мапперы (`toPublicCatalogListItem` уже вынесен);
- без импортов из `events/` и `places-admission/` (чтобы не ловить циклы).

**events/**:
- `buildPublicCatalogDto`, `buildPublicCatalogCountDto`, `buildConditionalCatalogFacets`, `buildCatalogSessions`,
  date/price фильтры и сортировки (`public-catalog-date-filter`, `sortNewYearPreviewEvents` — уже отдельные),
  legacy `buildPublicSearch` (Events-часть), landing/event legacy page (`4825/4882/5130/5138`), `runLandingAudit`;
- сюда же — future city projections `collection: 'events'` (PR-D) и `landings` (PR-G) как отдельные reader-модули.

**places-admission/**:
- Places: `destinationRows` (6700), city legacy page (4706), venues list/PDP (`public-venue-read.js`, `public-venue-lean.ts`),
  home/preview destinations-части, destinations/sitemap-связанные;
- Admission: DTO/хендлеры допуска (admission products, ticket numbers/admission routes) — границу фиксируем рядом
  с существующими `admin-admission-products-handler` / admission-роутами, без переноса финансового контура;
- допускается держать Places и Admission в подпапках `places/` и `admission/`, но без взаимных импортов.

**dto.js (фасад)**:
- на время миграции: `export * from './catalog/events/...'` и `export * from './catalog/places-admission/...'`
  + пока неизменённые admin/orders функции; в конце — только ре-экспорты;
- потребители (`server.js`, тесты) не меняют импорт `from './dto.js'` до последней фазы.

## 3. Шаги (каждый — отдельный PR + приёмка)

1. **P1 shared** — вынести `catalog-cache` и общие хелперы; dto.js ре-экспортирует. Ledger обновляется
   (тот же 28, меняется путь). Acceptance: `backend:typecheck`, `backend:test:ts` зелёные; Diff-case: нет изменений
   в `public-catalog.dto.ts`/`public-city.dto.ts`/`public-venue-read.js`; ledger зелёный.
2. **P2 events** — вынести Events-билдеры (DTO/count/facets/search/landing/event legacy/audit). Acceptance:
   parity на фикстурах (ответы API байт-в-байт), ledger не растёт, тесты зелёные.
3. **P3 places-admission** — вынести Places (destinations/city/venues) и Admission-DTO. Acceptance: то же + тест
   `public-city-handler`, `public-venue-*`, `destination-pdp-*` зелёные; ledger не растёт.
4. **P4 фасад** — dto.js = только ре-экспорты + оставшиеся admin/orders; зафиксировать в docs.

## 4. Риски и меры

- **Циклы импортов** (`dto.js` ↔ `event-pages`/`server-entry`): shared без доменных импортов; домены импортируют
  только shared; dto.js — только ре-экспорт.
- **Сдвиг поведения**: parity-фикстуры/снапшоты до/после; запрет «заодно» менять логику.
- **Ledger #186**: переезд файла меняет список путей → апдейт ledger в том же PR; новые полные чтения запрещены.
- **Большой diff**: только перемещение кода + re-export, без переписывания логики (правило аудита: «не переписывать
  большие участки кода без доказанного выигрыша»).

## 5. Definition of done для серии

- dto.js < ~1500 строк (только фасад + admin/orders), `events/` и `places-admission/` независимы по импортам;
- ledger: full-read call-sites ≤ 28 и сосредоточены в `catalog/shared` + подготовленных city-projection reader-ах;
- CI зелёный на каждом шаге; отдельная приёмка владельца по каждому PR.
