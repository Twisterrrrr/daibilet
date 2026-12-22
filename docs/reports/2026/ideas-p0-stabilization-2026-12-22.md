# «Идеи»: P0-стабилизация лендингов - итог и handoff (22.12.2026)

**Основание:** [аудит раздела «Идеи»](./ideas-section-audit-2026-12-22.md),
[реестр проверенных URL](./ideas-section-url-inventory-2026-12-22.csv).
**База всех PR:** `origin/feat/next-monorepo` @ `abe0eed6f` (после PR #202).
**Production не менялся.** Деплой не выполнялся.

## 1. Итоговая таблица

| # | Задача | Ветка / коммит | Итог |
|---|---|---|---|
| PR-1 | Sitemap noindex invariant для лендингов | `fix/ideas-p0-sitemap-noindex-invariant-20261222-v2` @ `3434fe1be` | **PASS** (к приёмке) |
| PR-2 | Intent × city: ключ города для каталога | `fix/ideas-p0-intent-city-key-20261222` @ `0d3bf466b` | **PASS** (к приёмке) |
| PR-3 | Московские мультилендинги | отдельный PR не требуется | **PASS** (прод уже исправлен; PR #192 ждёт мержа) |
| PR-4 | Мультилендинг «На выходных» | `feat/ideas-p0-weekend-landing-20261222` @ `9b7d4a2e5` (stacked на PR-2) | **PASS** (к приёмке) |

Проверки: `pnpm --filter @daibilet/web typecheck` → 0 ошибок на каждой ветке;
`pnpm --filter @daibilet/web test:ci` → 462 (PR-1/PR-2) и 484 (PR-4) теста, 0 падений.
`pnpm db:generate` выполнен локально; production-БД не затрагивалась.

> Примечание по ветке PR-1: первая версия ветки (коммит `228194d3f`, старая база)
> была перебазирована на `feat/next-monorepo` @ `abe0eed6f`.
> Force-push запрещён правилами, поэтому создана ветка `-v2`, а устаревшая
> удалена (`git push origin --delete`). PR открывается из `-v2`.

## 2. PR-1 - Sitemap noindex invariant

### Причина (аудит D2, раздел 4)

Шесть URL в sitemap отдавали `noindex, follow`:
`/aktivnyj-otdyh`, `/vypusknye`, `/improv-i-tribyut/ekaterinburg` (`landings`)
и `/novyj-god/moscow`, `/kontserty/moscow`, `/detyam-i-semyam/moscow` (`landings-v2`).

Установлены два разных механизма, а не одна ошибка:

1. **Legacy-чанк читал DTO лендинга другим способом, чем страница.**
   `buildLandingsSitemapEntries` вызывал `fetchLandingPageDto(slug, city)` без
   `revalidateSeconds` → `cache: 'no-store'` (свежий ответ), а маршрут
   `landing-route-page.tsx` читает тот же DTO c `next: { revalidate: 3600 }`.
   Это разные записи data-cache: при изменении каталога sitemap переключался
   на «индексируемо» раньше, чем ISR-HTML страницы (страница отдавала
   `noindex` до 1 часа и дольше при `stale-while-revalidate`).
2. **Инвариант не покрывал лендинги.** `assertSitemapNoindexInvariant`
   проверял только `/events` (`isEventsCatalogSitemapEligibleUrl` возвращает
   `true` для любого не-`/events` пути) и venue-источники. Для лендингов
   проверки не было вообще.

Московские v2-страницы к моменту повторной проверки (22.12, ~12:30 MSK) уже
исправлены в проде: `/novyj-god/moscow` («Найдено 170»), `/kontserty/moscow`
(«Найдено 546»), `/detyam-i-semyam/moscow` («Найдено 47») - все `index, follow`.
Проблема закрыта PR #192 и/или ревалидацией (см. раздел 4).

### Что изменено

- `apps/web/src/server/landing-page.ts` - экспорт
  `LANDING_ROUTE_REVALIDATE_SECONDS = 3600` как общий контракт кэша DTO.
- `apps/web/src/server/landing-route-page.tsx` - использует константу
  (два вызова `fetchLandingPageDto`).
- `apps/web/src/lib/sitemap-data.ts` -
  `buildLandingsSitemapChunk()` возвращает `entries` + карту
  `pathname → indexable`; все три чтения DTO идут с той же константой;
  `buildLandingsSitemapEntries()` оставлен обёрткой;
  `buildSitemapChunkEntries` передаёт решения в инвариант;
  `assertSitemapNoindexInvariant(entries, venueSources?, landingDecisions?)`
  отклоняет лендинг-URL без явного `true` от резолвера.
- `apps/web/src/lib/landing-sitemap-v2.ts` - `buildLandingSitemapV2()` возвращает
  `{ paths, decisions }`; `buildLandingSitemapV2Paths()` сохранён.
- `apps/web/src/lib/landing-sitemap-invariant.test.ts` (новый, в `ci-test-files.txt`) -
  6 регрессионных тестов: v2-выборка, шесть URL из аудита, «непроверенный URL»,
  контракт кэша (страница и sitemap используют одну константу), проброс решений.

### Проверки

- `web:test:ci`: 82 файла, 462 теста, 0 падений.
- `typecheck`: 0 ошибок.
- Ожидаемый эффект в проде после деплоя: sitemap-чанки физически не смогут
  отдать URL, который резолвер считает `noindex` (генерация упадёт с явной
  ошибкой вместо тихого конфликта).

### План отката

Revert одного коммита `3434fe1be`. Публичные URL, canonical и robots не
меняются, данные не мигрируются - откат безопасен.

### Что осталось (не код)

Три legacy-страницы (`/aktivnyj-otdyh`, `/vypusknye`,
`/improv-i-tribyut/ekaterinburg`) сейчас отдают запечённый ранее `noindex`-HTML
(`x-nextjs-cache: STALE`), а sitemap - свежие данные. Это состояние ISR-кэша,
а не логика: после ближайшего веб-деплоя страницы пере-пререндерятся с
актуальным каталогом; при необходимости - точечная ревалидация
(`POST /api/internal/revalidate` с `paths`, см. `docs/operations/thematic-landings-empty-isr.md`
в ветке PR #192).

## 3. PR-2 - Intent × city: ключ города для каталога

### Причина (аудит D1, раздел 5)

11 индексируемых страниц `/podborki/{intent}/{city}` отдавали «0 событий»
(в sitemap, `index, follow`): `besplatno/{saint-petersburg,nizhny-novgorod,perm}`,
`na-vyhodnye/{saint-petersburg,nizhny-novgorod}`,
`segodnya-vecherom/{saint-petersburg,nizhny-novgorod}`,
`do-2000/{saint-petersburg,nizhny-novgorod}`,
`skoro/{saint-petersburg,nizhny-novgorod}`.

Ключ: `/api/public/events?city=` фильтрует по сохранённому slug пункта
назначения (`moskva`, `sankt-peterburg`, `nizhniy-novgorod`), а web передавал
SEO-слаг пути (`moscow`, `saint-petersburg`, `nizhny-novgorod`) → `total: 0`.
Проверка ключа: `moskva` → 1158, `moscow` → 0; `sankt-peterburg` → 1115,
`saint-petersburg` → 0; `Нижний Новгород` → 82, `nizhny-novgorod` → 0.
Тот же разрыв уже был закрыт в `app/[segment]/events/page.tsx` (через DTO города).

### Что изменено

- `apps/web/src/lib/catalog-city-slug.ts` (новый) - чистая функция
  `resolveCatalogCityApiSlugFromDto(publicSlug, cityDtoSlug)`: DTO-слаг главный,
  иначе существующая таблица алиасов `cityLookupSlug`.
- `apps/web/src/server/city-catalog-slug.ts` (новый) -
  `resolveCatalogCityApiSlug(publicSlug, { loadCity })`: переиспользует
  `cityLookupSlug` + `loadCityDto` (как на странице событий города), без нового
  словаря; при недоступности DTO - откат на алиасы.
- `apps/web/app/podborki/[intent]/[city]/page.tsx` - `resolveCityLabel`
  возвращает `apiCitySlug`; оба запроса каталога (metadata и страница) идут с
  `city: apiCitySlug || citySlug`; в `IntentCollectionView` передаётся
  `catalogCity`. SEO-путь, canonical и редиректы остались на публичном слаге.
- `apps/web/src/components/IntentCollectionView.tsx` - проп `catalogCity`,
  `routeCity` для `CatalogShell` (клиентские перезапросы получают правильный
  ключ), ссылка на город в хлебных крошках ведёт на канонический
  `/cities/{slug}` без лишнего 301.
- `apps/web/src/lib/sitemap-data.ts` - `countIntentOffers` считает предложения
  по тому же ключу (раньше счётчики spb/nn/moscow были нулевыми).
- `apps/web/src/lib/catalog-city-slug.test.ts` (новый, в `ci-test-files.txt`) -
  7 тестов: DTO-слаг, откат на алиасы, недоступность DTO, контракт страниц.

### Проверки

- `web:test:ci`: 82 файла, 462 теста, 0 падений. `typecheck`: 0 ошибок.
- Проверка ключа через API: `city=moskva|Москва` 1158, `city=saint-petersburg` 0 и
  `city=sankt-peterburg` 1115 и т. д. - таблица в аудите (раздел 5).

### План отката

Revert коммита `0d3bf466b`. Публичные URL и canonical не менялись.

### Замечание вне скоупа

`/events?city=saint-petersburg` (каталог с query-фильтром) - отдельная
поверхность (`noindex`, клиентская фильтрация); ключ там не проверялся
и в PR-2 не менялся. Кандидат в бэклог.

## 4. PR-3 - Московские мультилендинги: отдельный PR не требуется

Проверено 22.12.2026:

1. **Статус PR #192.** Ветка `fix/thematic-empty-snapshot-isr-20261222`
   (`b70c6de05`, `a5c9f0e87`) в `feat/next-monorepo` **не смержена**
   (последний merge - PR #202). Ветка **чисто мержится** в текущую базу
   (`git merge-tree --write-tree` без конфликтов).
2. **Живое состояние.** `/novyj-god/moscow` - `index, follow`, «Найдено 170»;
   `/kontserty/moscow` - `index, follow`, «Найдено 546»; `/detyam-i-semyam/moscow` -
   `index, follow`, «Найдено 47». Пустого снапшота и `noindex` больше нет
   (страницы отдаются из ISR `STALE`, но с данными).
3. **Механизм фикса** (ревью ветки): `thematic-catalog-snapshot.ts` -
   `isUsableCatalogPage`, `buildThematicCatalogSnapshot`, `loadThematicCatalogSnapshot`;
   `fetchCatalogPage` бросает `ThematicCatalogSnapshotError` на `null`/`{}`/битую
   страницу (не кэшируется), ретрай идёт через `readFreshPage` с отдельным
   ключом; CI-сборка без API работает как раньше; добавлены
   `scripts/check-thematic-landings.mjs` и runbook
   `docs/operations/thematic-landings-empty-isr.md`.

Вывод: код-фикс для московских мультилендингов уже есть и корректен; аудит
подтверждает, что он закрывает причину (аудит D3). Дублировать его не нужно.
**Действие владельцу:** смержить PR #192 (после PR-2/PR-1 - порядок в разделе 7).

Остаточный риск: временная ошибка API на **legacy**-лендингах
(`landing-route-page.tsx`) по-прежнему превращается в `notFound()` → 404 в ISR
(класс проблемы из `apps/web/src/lib/safe-not-found.ts`). В этот этап не
входит, вынесено в риски (раздел 6).


## 5. PR-4 - Мультилендинг «На выходных»

### Причина (аудит D4, раздел 10)

`/podborki/na-vyhodnye` использовал пресет `date=weekend` (любая будущая
суббота/воскресенье) и `sort=popular`: 22.12.2026 первая карточка была «10 апр»,
вторая «23 апр». Страница не отвечала на «что идёт на этих выходных».

### Реализация (без второго каталога)

- `apps/web/src/lib/weekend-window.ts` - расчёт двух окон в календаре города:
  `current` (ближайшие сб+вс; в субботу - сегодня+завтра; в воскресенье - только
  остаток дня) и `next` (следующие сб+вс). Арифметика по гражданским датам:
  месяц/год/високосный переход, локальные подписи «26-27 декабря»,
  «2-3 января 2027».
- `apps/web/src/lib/weekend-events.ts` - чистое распределение строк каталога по
  окнам: принадлежность по локальной дате старта в таймзоне города (а не по
  серверному `from`/`to`), исключение незавершённых/проданных слотов
  (`vacant === 0`), строк без конкретного старта (open-date), дедупликация
  строк одного события по `eventPageSlug/slug/groupKey/id`, сортировка по
  ближайшему старту.
- `apps/web/src/server/weekend-collection.ts` - один запрос к существующему
  `/api/public/events` с буферным диапазоном (`from = current.start - 1`,
  `to = next.end + 1`, `sort=time`, `limit=200`), затем распределение; при
  ошибке каталога - пустые блоки вместо падения.
- `apps/web/src/lib/weekend-seo.ts` - Title/H1/Description с датами окна:
  «На выходных в Москве 26-27 декабря: афиша и билеты | Дайбилет»,
  H1 «На выходных в Москве: 26-27 декабря». Только короткий дефис.
- `apps/web/src/components/WeekendCollectionView.tsx` - один экран, два
  визуально раздельных блока (`data-weekend-block="current|next"`,
  `data-weekend-range`), заголовки «Эти выходные: …» / «Следующие выходные: …»,
  карточки `EventCard` (реальные `<a href="/events/{slug}">` в SSR), счётчики,
  пустые состояния, ссылка «Все события на …» (`/events?from=…&to=…`), блок
  «О подборке», хлебные крошки и чипы соседних интентов.
- `apps/web/app/podborki/[intent]/page.tsx`, `[intent]/[city]/page.tsx` -
  ветка `intent.intent === 'na-vyhodnye'`: рендер `WeekendCollectionView`,
  метаданные с датами; для города окна считаются в `resolveCityTimeZone(cityName)`.
- Тесты: `weekend-window.test.ts` (9), `weekend-events.test.ts` (8),
  `weekend-seo.test.ts` (5) - включая вс→пн, 31.12/01.01, 29.02, таймзоны
  Москвы/Калининграда/Владивостока, слоты, дубли, open-date, sold-out,
  уже начавшиеся сеансы, контракт маршрутов и загрузчика.

### Что осознанно не менялось

- **URL, canonical, sitemap.** Канон остаётся `/podborki/na-vyhodnye` и
  `/podborki/na-vyhodnye/{city}`; `static.xml` не меняется.
- **Политика robots.** Решение об индексации осталось на прежнем основании
  (счётчик intent-пресета), чтобы не разойтись с sitemap-счётчиком
  (`/api/public/catalog/sitemap-count/v1` не принимает `from`/`to`, расширение
  API - вне P0). Как только счётчик sitemap научится окнам, порог можно
  перевести на окна отдельным PR.
- **Мероприятия без точного времени** (open-date) в блоки не попадают: их нельзя
  обещать на конкретные выходные.

### Проверки

- `web:test:ci`: 85 файлов, 484 теста, 0 падений. `typecheck`: 0 ошибок.
- Ручная сверка окон на 22.12.2026 (вторник): `current` = 26-27 декабря,
  `next` = 2-3 января 2027; для Владивостока в момент 27.12 14:00Z `today` =
  28.12 (понедельник) → `current` = 2-3 января 2027.

### План отката

Revert коммита `9b7d4a2e5`. PR-4 стоит на ветке PR-2; при откате PR-2
необходимо откатить и PR-4.

## 6. Актуальный список проблемных URL (22.12.2026, после проверок)

| URL | Статус | Комментарий |
|---|---|---|
| `/aktivnyj-otdyh` | 200, `noindex` (STALE HTML) | в `landings.xml`; конфликт исчезнет после деплоя/ревалидации |
| `/vypusknye` | 200, `noindex` (STALE HTML) | то же |
| `/improv-i-tribyut/ekaterinburg` | 200, `noindex` (STALE HTML) | то же |
| `/novyj-god/moscow`, `/kontserty/moscow`, `/detyam-i-semyam/moscow` | 200, `index` | **исправлено** (данные есть, PR #192 ждёт мержа) |
| 11 intent×city (раздел 3) | 200, `index`, «0 событий» | **исправляется PR-2** (после деплоя) |

## 7. Рекомендуемый порядок merge

1. **PR-1** (`fix/ideas-p0-sitemap-noindex-invariant-20261222-v2`) - инвариант и
   единый кэш-контракт; самостоятелен.
2. **PR-2** (`fix/ideas-p0-intent-city-key-20261222`) - ключ города; самостоятелен.
3. **PR #192** (`fix/thematic-empty-snapshot-isr-20261222`) - без кода аудита;
   мержится чисто, закрывает московские v2-лендинги от рецидива.
4. **PR-4** (`feat/ideas-p0-weekend-landing-20261222`) - stacked на PR-2:
   в PR-4 используется `resolveCatalogCityApiSlug` и `apiCitySlug`. В GitHub
   базой PR указать ветку PR-2 либо мержить после неё и перебазировать на
   `feat/next-monorepo`.
5. После мержа - один веб-деплой: он пере-пререндерит три legacy-страницы
   (снимет остаточный `noindex`) и включит окна «На выходных».

## 8. Оставшиеся риски

1. **Legacy-лендинг: временная ошибка API → `notFound()` → 404 в ISR.**
   `landing-route-page.tsx` не различает «мисс» и «недоступно» (в отличие от
   city/venue/event PDP). Нужен отдельный PR по образцу `safe-not-found.ts`
   (soft-unavailable вместо 404). В P0 не входило.
2. **ISR-лаг на границах суток** у «На выходных»: `revalidate = 300`, поэтому
   после полуночи окно может обновиться с задержкой до 5 минут.
3. **Счётчик robots/sitemap у `na-vyhodnye`** остаётся на прежнем базисе
   (`date=weekend`) - сознательный компромисс до расширения sitemap-count API.
4. **PR #192 не в базе** - до мержа рецидив пустого снапшота теоретически
   возможен при сборке с недоступным API.
5. **`/events?city=`** (query-каталог) - ключ города не нормализуется; вне P0.
6. **Параллельные ветки** по `cityfirst-*`/`sitemap`-аренде: PR-1 меняет
   `sitemap-data.ts` - при новых правках этого файла ожидать конфликт в
   импортах/`assertSitemapNoindexInvariant`.
