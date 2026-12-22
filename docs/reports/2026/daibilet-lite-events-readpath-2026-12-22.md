# DAIBILET Lite: компактный read-path Афиши (Events) — 22.12.2026

Черновик для независимой приёмки. Изолированная ветка `feat/lite-events-readpath-20261222`
от `origin/feat/next-monorepo` @ `abe0eed6f` (включает #184, bounded Intl-календарь).
Production, MSK, feature flags, таймеры и деплой не менялись; merge не выполнялся.

## 1. Что это

Второй, компактный путь чтения для `GET /api/public/events` в пределах
городской Афиши. Продюсер (вне MSK) строит из одного неизменного R2-снимка
неизменяемое поколение компактных городских проекций: на каждый ключ `city`
готовая карточка списка (`toPublicCatalogListItem`) плюс минимум ключей для
фильтрации, сортировки и фасетов. Публичный reader читает только документ
запрошенного города (точечное чтение) и не разбирает общий DTO
(`public-catalog-dto.json`, ~17-22 МБ, ~3.8-4.1 тыс. сессий) на каждый запрос.

Затронут только Events-каталог. Places, sitemap, rewrite, импорт, EventPage
(#206/B) и CityFirst этапы (#195–#197) не затронуты.

## 2. Переключатель и откат

| Ручка | Значение |
|---|---|
| `DAIBILET_LITE_EVENTS` | `1` включает Lite; по умолчанию **OFF** (`0`/пусто/`true` = выключено) |
| `DAIBILET_LITE_EVENTS_DIR` | каталог поколений; по умолчанию `<repo>/var/cache/lite-events` |
| `pnpm --filter @daibilet/backend lite-events:build` | собрать и опубликовать поколение из R2-снимка |
| `pnpm --filter @daibilet/backend lite-events:rollback` | вернуть указатель на предыдущее поколение |

Пока флаг OFF, сервис не делает даже `stat` каталога поколений: запрос идёт
в R2 ровно как раньше. Пока флаг ON, каждый запрос либо отдан из активного
поколения, либо ушёл в R2; причина fallback считается и пишется в лог
(rate-limited), стоимость fallback не скрывается.

Откат: `DAIBILET_LITE_EVENTS=0` (env-drop-in + рестарт API) — полный возврат на
R2; либо `lite-events:rollback` — указатель возвращается на предыдущее
поколение без рестарта (статистика указателя обновляется на запросе).
Битая/просроченная генерация: читатель берёт `previous`, затем R2.

## 3. Файлы

| Файл | Роль |
|---|---|
| `apps/backend/src/lite-events-types.ts` | wire-типы поколения, манифеста, указателя, sha256 |
| `apps/backend/src/lite-events-projection.ts` | снимок -> компактные городские документы + национальный facet-индекс |
| `apps/backend/src/lite-events-generation.ts` | публикация поколения: temp+fsync, sha, atomic pointer, lease, lock, rollback |
| `apps/backend/src/lite-events-store.ts` | reader-хранилище: stat-gate указателя, single-flight, sha-проверка, LRU по поколению |
| `apps/backend/src/lite-events-reader.ts` | сборка ответа поверх тех же функций R2 (`matchesCatalogQuery`, `sortCatalogSessions`, `composeHydratedCatalogDto`) |
| `apps/backend/src/lite-events-service.ts` | флаг, счётчики fallback, проводка в обработчик |
| `apps/backend/src/lite-events-fixture.ts` | синтетический фикстур (паритет + bench) |
| `apps/backend/scripts/lite-events-build.ts` | CLI продюсера (вне MSK) |
| `apps/backend/scripts/lite-events-rollback.ts` | CLI отката указателя |
| `apps/backend/scripts/lite-events-bench.ts` | воспроизводимый A/B (волны, смены поколений, остаток) |
| `apps/backend/src/public-catalog.dto.ts` | аддитивно: `composeHydratedCatalogDto`, `buildPublicCatalogDtoFromSessions`, `buildCatalogCitiesFacet`, экспорт `matchesCatalogQuery`/`sortCatalogSessions` |
| `apps/backend/src/server-entry.ts` | `buildPublicCatalog: liteEventsCatalog.buildCatalog` |
| `apps/backend/package.json` | скрипты `lite-events:*`, новые тесты в `test:ts` |

## 4. Контракт замороженной поверхности

Lite обслуживает городские запросы Афиши: `city` задан и не `all`, без `ids`,
`q`, `from/to` и `refresh=1`. Внутри поверхности — любые поддерживаемые
фильтры (`category`, `tag`, `landing`, `excludeLanding`, `destination`,
`date` пресеты, `minPrice`/`maxPrice`/`priceMax`, `ageMax`), все сортировки
(`time`, `price`, `price_asc`, `price_desc`, `popular`, `departing_soon`,
`random`) и пагинация (`limit`, `offset`, `page`).

Вне поверхности (fallback на R2, считается по причинам): `city` отсутствует или
`all`, `ids`, `q`, `from/to`, `refresh=1`.

## 5. Поколение, публикация, lease

```
<dir>/pointer.json                                   { version: 1, current, previous }
<dir>/generations/gen-<seq>-<sha16>/manifest.json    { sequence, builtAt, validFrom, validUntil, facets, cities }
<dir>/generations/gen-<seq>-<sha16>/facets.json       национальный компактный индекс (фасет cities)
<dir>/generations/gen-<seq>-<sha16>/cities/c-<n>.json документы городов (одинаковые наборы строк дедуплицируются)
```

Публикация: временный каталог + fsync каждого файла -> обратное чтение и
проверка sha256 каждого файла -> `rename` в неизменяемое имя ->
атомарная замена `pointer.json` (tmp+fsync+rename) -> повторное чтение
указателя (иначе откат указателя и `adopt_verify_failed`). Параллельная
публикация закрыта `publisher.lock` (O_EXCL, протухший lock забирается).
Монотонность: `sequence` строго больше текущего и предыдущего. Хранятся
максимум два поколения (current, previous) — время жизни двух поколений не
раздувается. Lease `[validFrom, validUntil)` проверяется на каждом запросе.

Reader: `stat(pointer.json)` -> при изменении перечитать указатель; активное
поколение проверяется по sha манифеста и lease; документ города — по sha из
манифеста; разбор JSON только при загрузке документа (кэш по поколению,
LRU на 8 городов, при смене поколения кэш старого поколения сбрасывается).
Одновременные загрузки одного документа склеиваются (single-flight).

## 6. Паритет

- `apps/backend/src/lite-events-parity.test.ts`: 588 запросов (5 значений `city`,
  включая точное имя «Москва» и неизвестный город × 6 категорий × 6 значений
  `date` × 3 сортировки + все 7 сортировок × 5 смещений + фильтры цены/возраста/
  тега/лендинга/направления + пустые результаты). Для каждого запроса
  `JSON.stringify` ответа Lite (без `generatedAt`) совпадает с ответом R2
  (`buildPublicCatalogDtoFromSessions` на том же снимке). Отдельно проверены
  физические `upcomingSlots[].id` и поля TC/TEP.
- Паритет конструктивный: Lite вызывает те же `matchesCatalogQuery`,
  `sortCatalogSessions`, `orderHydratedCatalogPage`, `buildConditionalCatalogFacets`
  и `composeHydratedCatalogDto`, что и R2; различается только источник строк
  (компактный документ города вместо полного DTO), предвычисленная карточка и
  источник фасета `cities` (национальный компактный индекс).
- Bench сверяет 40 запросов на реальном снимке: 0 расхождений.

## 7. A/B

Скрипт: `apps/backend/scripts/lite-events-bench.ts`. Оба арма работают на одном
неизменном снимке и одних часах; арм R2 — in-process replay
`buildPublicCatalogDtoFromSessions(..., { hydrateSlotsFromDb: false })`, арм Lite —
`createLiteEventsCatalogService` (флаг ON) поверх опубликованного поколения.
Без HTTP, без БД, слоты заморожены (как в готовом индексе).

### Подготовка снимка (продюсер, реальный R2-снимок от 03.12: 22.5 МБ, v2, 3852 сессии)

| Этап | мс |
|---|---:|
| чтение и разбор снимка | 631 |
| сборка проекций (`buildLiteEventsProjection`) | 1 148 |
| публикация поколения (fsync, sha, rename, pointer) | 3 035 |
| итого | ~4.8 с |

Результат: 3 807 событий, 653 ключа `city`, 235 уникальных документов, 27.3 МБ.

### Приёмка смены поколения (5 смен, seq 2..6)

| Показатель | Значение |
|---|---|
| публикация поколения | 1 168–1 426 мс |
| приёмка (первый запрос после смены: указатель, манифест, документ города, ответ) | 131–271 мс |
| перезагрузка указателя и манифеста без документа города (`lastAdoptMs`) | 5.1 мс |

### Подача (волны 1/4/8/16/32, 80 запросов на волну, один процесс)

| C | R2 p50, мс | R2 p95, мс | Lite p50, мс | Lite p95, мс | R2 wall, с | Lite wall, с |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 129.9 | 418.3 | 88.5 | 204.6 | 13.6 | 8.1 |
| 4 | 473.9 | 637.7 | 391.2 | 450.5 | 9.5 | 7.5 |
| 8 | 1 119.7 | 1 654.4 | 751.9 | 886.4 | 11.9 | 7.4 |
| 16 | 2 348.3 | 3 320.8 | 1 477.9 | 1 721.4 | 12.5 | 7.5 |
| 32 | 3 270.8 | 3 901.7 | 2 880.0 | 3 744.6 | 9.0 | 8.1 |

Утилизация event loop 99.8–100% в обоих армах: выигрыш идёт за счёт меньшего
объёма работы на запрос, а не параллелизма; на C=32 оба арма упираются в CPU.
Холодный первый запрос: R2 191.2 мс, Lite 140.5 мс.

### Память (отдельный процесс на арм, `--expose-gc`, тот же снимок, 80 запросов)

| Точка | R2 RSS/heap, МБ | Lite RSS/heap, МБ |
|---|---|---|
| baseline процесса | 87 / 9 | 88 / 9 |
| после загрузки данных | 160 / 55 | 128 / 28 |
| после 80 запросов | 178 / 73 | 171 / 56 |
| после GC и 1.5 с простоя | 178 / 56 | 166 / 49 |

В bench-процессе (`both arms`): после 60 с простоя 305.4 МБ RSS / 216 МБ heap,
после 120 с — 305.7 / 216 (роста нет; в процессе остаётся массив сессий,
перечитанный для смен поколений). PSS/anonymous: `null` (на Windows нет
`/proc/self/smaps_rollup`).

### Счётчики Lite-арма (401 запрос, 6 поколений)

`pointerChecks 124`, `pointerReloads 6`, `generationSwitches 6`,
`cityDocumentLoads 8` (398 cache hits), `facetDocumentLoads 6` (400 cache hits),
`documentParses 14`, `bytesRead 59.4 МБ`, полных чтений DTO — 0, SQL — 0,
fallback — 0.

## 8. Ограничения и что не доказано

- Числа сняты на Windows, Node v22.20.0 (в QA-отчёте прототипа — Linux,
  Node 22.23.1); PSS/anonymous недоступны.
- Оба арма — in-process replay без HTTP-слоя, без Prisma-гидрации слотов и без
  БД; снимок от 03.12 (v2, 3852 сессии), не прод-снимок на 22.12.
- Сравнение с QA-отчётом прототипа (1 354→15 мс, 216→44 МиБ) напрямую не
  переносится: прототип отдавал полностью предвычисленные ответы для 80
  замороженных ключей. Здесь на компактных строках per-request выполняются
  фильтры, сортировки и фасеты R2-семантики, включая национальный
  `facets.cities` (проход по ~3.8 тыс. строк на запрос) — это главный остаток
  стоимости и следующий шаг оптимизации.
- Lite фиксирует слоты и цены на момент генерации. R2 (при `hydrateSlotsFromDb`)
  читает слоты из БД на запросе; при расхождении БД и снимка ответы разойдутся
  до следующей генерации. В этом PR R2 остаётся контролем; частота генерации и
  TTL — параметр эксплуатации.
- `DAIBILET_TEMP_HIDE_HP_COMBO` перечитывается на запросе (как в R2);
  `sort=random` зависит от календарного дня (как в R2).
- Не входит в PR: генерация вне MSK как сервис (systemd/cron + доставка
  каталога поколений), HTTP-сквозной A/B на Linux с PSS, переключение флага,
  предвычисленные корзины фасетов, любые изменения Places/sitemap/rewrite/импорта.
- Lite не является доказательством устранения всех SIGKILL: он снижает объём
  разбираемого полного DTO и работу на запрос, но не заменяет пересборку
  каталога и не проверялся под боевым трафиком.

## 9. CI и проверки

- `pnpm --filter @daibilet/backend typecheck` — 0 ошибок.
- `pnpm --filter @daibilet/backend test:ts` — включает новые
  `lite-events-parity.test.ts`, `lite-events-generation.test.ts`,
  `lite-events-service.test.ts`.
- Воспроизведение:
  ```bash
  pnpm --filter @daibilet/backend lite-events:build -- --out <dir> --snapshot <public-catalog-dto.json>
  node --expose-gc --import tsx apps/backend/scripts/lite-events-bench.ts \
    --snapshot <public-catalog-dto.json> --out <dir> --requests 80 \
    --concurrency 1,4,8,16,32 --switches 5 --residual 60,120
  ```
- Изолированный прототип из ZIP (synthetic): `node make-synthetic-index.mjs`,
  `node bench.mjs` → 80/80 parity cases, SHA индекса совпал.

