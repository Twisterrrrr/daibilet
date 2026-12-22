# DAIBILET Lite Events: remediation независимой приёмки — 22.12.2026

Отчёт по независимой приёмке PR #208 (`feat/lite-events-readpath-20261222`).
Аудит выполнен на **`816648c85fa39838270827bc01132ec3a44293a6`** (HEAD ветки PR),
исправления — в отдельной ветке **`fix/lite-events-remediation-20261222`** от
этого же SHA.

Production, MSK, `DAIBILET_LITE_EVENTS`, таймеры и деплой не менялись. R2 остаётся
контрольным путём и механизмом отката: флаг выключен по умолчанию, любая ошибка
поколения уводит запрос в R2 (fail-closed), поколение-указатель откатывается
`lite-events:rollback`.

## 1. Резюме

| Пункт | Статус |
|---|---|
| Аудит реализации (lifecycle, pointer, sha, lease, lock, атомарность, поколения, fallback, повреждённые файлы, восстановление, cache invalidation, многопроцессность, отсутствие чтения общего DTO на Lite read-path) | выполнен |
| Найдено дефектов | 3 подтверждённых |
| Исправлено | 3 (в ветке remediation) |
| Сквозные HTTP-тесты на Linux (Docker) | 9 сценариев |
| Паритет Lite vs R2 по HTTP | 181 запрос, 0 расхождений |
| Остаточные риски | перечислены в разделе 8 |
| Решение | **PASS с условиями** (раздел 10): включение флага — только после отдельного GO владельца и после пересборки поколения |

## 2. Что проверялось

**Аудит кода** (`apps/backend/src/lite-events-*.ts`, `scripts/lite-events-*.ts`,
`public-catalog.dto.ts`, `server-entry.ts`):

- generation lifecycle: `publishLiteEventsGeneration` (temp dir + fsync -> re-read
  sha -> rename -> atomic pointer swap -> adopt verify), `previous` для отката,
  монотонность `sequence`, lease `[validFrom, validUntil)`;
- `pointer.json`: версия, форма ref, поведение при отсутствии/порче, стат-гейт
  читателя, атомарная замена (tmp + fsync + rename);
- SHA-256: манифест и каждый документ проверяются до парсинга; несовпадение ->
  `document_corrupt` -> R2;
- lease: проверка на каждом запросе, истёкший current -> previous -> R2;
- `publisher.lock`: O_EXCL, протухший lock, владение;
- атомарность публикации и переключения поколений при активных запросах;
- fallback на R2 и учёт причин fallback;
- обработка повреждённых файлов (документ города, манифест, указатель);
- восстановление после отказа без рестарта;
- cache invalidation (`refresh=1` уходит в R2 через ту же ручку инвалидации);
- многопроцессная безопасность (публикаторы и читатели);
- отсутствие чтения общего DTO на Lite read-path (`legacyCalls` в аудите).

**Сквозные HTTP-тесты на Linux** (Docker, `node v22.13.1`, pnpm 11.7.0):
`apps/backend/scripts/lite-events-http-audit.ts` поднимает реальный
`createPublicCatalogRouteHandler` на HTTP-сокете по одному процессу на «плечо»
(`--arm lite` / `--arm r2`) и гоняет сценарии через настоящий HTTP.

Сценарии: `parity`, `single`, `waves` (1/4/8/16/32), `switch`, `missing`,
`corrupt`, `lease`, `fsfail`, `source`, `rollback`.

## 3. Замечания

### Замечание 1 (блокирующее, исправлено): дата-пресеты Lite расходились с R2

**Суть.** R2 (`buildPublicCatalogDto`) фильтрует строки снапшота **до** того, как
гидрирует превью слотов из БД (`matchesCatalogQuery` -> `hydrateCatalogBeforeRanking`
-> `composeHydratedCatalogDto`). Продюсер Lite (`lite-events-build`) по умолчанию
гидрирует снапшот целиком (`prepareLiteEventsSessions`) и складывает в компактную
строку уже гидрированные `startsAt`, `timeBucket`, `upcomingSlots`. Читатель
использовал их же для `matchesCatalogQuery`, поэтому пресеты `date=today`,
`tomorrow`, `weekend`, `evening` считали слоты, которых R2 в этом запросе не видит.

**Масштаб** (прод-снапшот `public-catalog-dto.json` v2 от 03.12, 3852 сессии):

| Показатель | Значение |
|---|---:|
| строк с 1 слотом | 3 005 |
| строк с < 4 слотами и провайдером TC/TEP (цели гидрaции) | 3 395 (88%) |
| ключей `city` | 663 |


## 4. Исправления

Все три исправления — внутри модуля Lite, публичные контракты (`/api/public/events`
JSON, кэш-заголовки, SEO-семантика) не менялись.

### 4.1 Паритет дата-пресетов

- `lite-events-types.ts`: в компактную строку добавлены `filterStartsAt`,
  `filterTimeBucket`, `filterUpcomingSlots` — значения снапшота, по которым R2
  фильтрует до гидрaции. Поле пишется только когда гидрированное значение
  отличается; отсутствие поля означает «значение строки совпадает со значением
  фильтра». Схемы поколения подняты до `v2`
  (`daibilet-lite-events-city-v2` / `facets-v2` / `manifest-v2`).
- `lite-events-projection.ts`: `buildLiteEventsProjection({ sessions, filterSessions })`,
  `compactLiteSession(session, filterSource)`, `compactLiteEventRow(session, filterSource)`.
  Карточка и поля ранжирования (`startsAt`, `sessionCount`, `timeBucket`) остаются
  гидрированными, фильтровые — снапшотными.
- `lite-events-reader.ts`: `liteFilterView` собирает вид строки с
  `startsAt/timeBucket/upcomingSlots` из `filter*` и используется для
  `matchesCatalogQuery` и фасетов **только** когда задан `date`-пресет; сортировка,
  карточка и скоринг читают гидрированную строку.
- `scripts/lite-events-build.ts`, `scripts/lite-events-bench.ts`: продюсер передаёт
  `filterSessions: snapshot.sessions`; бенч в режиме `--hydrate` сравнивает с R2,
  который гидрирует **после** фильтрации (как в продакшене).

Поколения схемы `v1` отклоняются (манифест `v2`), то есть старый каталог не будет
прочитан с неверной семантикой: читатель уходит в R2. Поколение нужно пересобрать
(`pnpm --filter @daibilet/backend lite-events:build`).

### 4.2 `publisher.lock`

- `acquirePublisherLock`: протухший lock забирается **атомарным `rename`** в
  сторону (`publisher.lock.stale.<pid>.<uuid>`), содержимое перенесённого файла
  сравнивается с тем, что наблюдалось до `rename`; если lock успели обновить —
  он возвращается на место, публикатор получает `publisher_busy`.
- Владение подтверждается после `open('wx')` (сверка своего `nonce` в файле) и
  перед `release()`: чужой lock не удаляется.
- `rollbackLiteEventsGeneration` берёт тот же lock (`options.lockStaleMs`).

### 4.3 Retention поколений

- `pruneLiteEventsGenerations(dir, pointer, { now, graceMs })` удаляет каталоги
  `gen-*`, которых нет в `current`/`previous`, и брошенные `.tmp-*`.
- Удаление только для каталогов старше grace-окна (по умолчанию 10 минут): читатель,
  который резолвил предыдущий указатель, успевает догрузить документ.
- Вызывается из `publishLiteEventsGeneration` после подтверждения указателя,
  под тем же lock; результат — `pruned: string[]`. Ошибка удаления не валит
  публикацию. `pruneGraceMs` настраивается во входе публикации.

### 4.4 Аудиторская оснастка (не входит в runtime)

| Файл | Роль |
|---|---|
| `apps/backend/scripts/lite-events-http-server.ts` | HTTP-сервер одного плеча: продакшен-обработчик `/api/public/events` + `/__audit/metrics` (RSS/PSS/heap/event-loop lag/CPU/счётчики) |
| `apps/backend/scripts/lite-events-http-audit.ts` | драйвер: генерации из снапшота, сценарии, сравнение с R2, отчёт JSON+NDJSON |

## 5. Тесты

### 5.1 Юнит/интеграционные (Windows, Node v22.20.0)

```
cd apps/backend
node --import tsx --test src/lite-events-hydration-parity.test.ts \
  src/lite-events-parity.test.ts src/lite-events-generation.test.ts \
  src/lite-events-service.test.ts src/lite-events-publisher-lock.test.ts
```

| Тест | Что проверяет | До фикса | После |
|---|---|---|---|
| `date presets keep R2 filter semantics when the producer hydrates the card slots` | паритет дата-пресетов при гидрaции (замечание 1) | **fail** (18/48) | ok |
| `Lite city queries are byte-identical to the R2 catalog pipeline` | 183 запроса, `JSON.stringify` без `generatedAt` | ok | ok |
| `Lite keeps physical slot ids and TC/TEP purchase fields` | id слотов и поля провайдеров | ok | ok |
| `Lite surface is frozen: national, ids, search, date range and refresh stay on R2` | границы поверхности | ok | ok |
| `superseded generations are pruned and the grace window protects fresh ones` | retention (замечание 3) | fail (нет `pruned`) | ok |
| `abandoned temporary generation directories are cleaned up after the grace window` | `.tmp-*` после падения | fail | ok |
| `a live publisher.lock is never stolen and a stale one is reclaimed` | владение lock (замечание 2) | ok/частично | ok |
| `concurrent publishers in separate processes serialise on publisher.lock` | 5 реальных процессов: у каждого успеха свой sequence | — | ok |
| `racing publishers on the same sequence produce exactly one adopted generation` | 5 процессов на sequence=1: ровно один adopted, без `.tmp-*` | — | ok |
| `publish, resolve, rollback and sequence rules` / `expired current falls back to previous` / `corrupt document is rejected by sha; corrupt current manifest falls back to previous` / `city documents load single-flight...` | lifecycle, lease, sha, кэш | ok | ok |
| service: flag off / flag on parity / unsupported + broken documents fall back / missing generation | флаг и учёт fallback | ok | ok |

Итог: **19 / 19** тестов зелёные; `pnpm --filter @daibilet/backend typecheck` — 0 ошибок.

### 5.2 Сквозные HTTP-тесты (Linux, Docker)

```
cd apps/backend
node --import tsx scripts/lite-events-http-audit.ts \

### 5.3 Проверки, обязательные по приёмке

| Требование | Как проверено | Результат |
|---|---|---|
| одиночный запрос | `single`: холодный и прогретый запрос к каждому плечу | см. 7.1 |
| 4, 8, 16, 32 параллельных клиента | `waves`: 48 запросов на волну, 5 волн на плечо | см. 7.2 |
| холодный и прогретый кэш | `single` (холодный — первый запрос процесса) + прогретая волна в `waves` | см. 7.1 |
| смена поколения при активных запросах | `switch`: 8 клиентов, 160 запросов, публикация нового поколения на 20-м ответе | см. 7.3 |
| отсутствие поколения | `missing`: пустой каталог поколений | 200, R2, `generation:missing` |
| повреждённое поколение | `corrupt`: подмена документа города и манифеста | 200, R2, `document_corrupt` / `generation:corrupt`, восстановление после возврата файлов |
| истёкший lease | `lease`: lease 3 с, запрос после истечения | 200, R2, `generation:expired`, восстановление после публикации нового поколения без рестарта |
| отказ файловой системы | `fsfail`: удалённый документ (ENOENT), `pointer.json` заменён каталогом | 200, R2, восстановление |
| отказ источника данных | `source`: R2-плечо недоступно (`--fail-legacy`), ошибка продюсера | Lite отвечает из поколения; сбой продюсера не двигает указатель |
| восстановление после ошибки | все сценарии выше возвращают `servedLite=1` без рестарта процесса | подтверждено |
| сравнение Lite и R2 по JSON, билетам, сортировкам, фильтрам, пагинации, фасетам | `parity`: 181 запрос, побайтовое сравнение без `generatedAt` | 0 расхождений |
| отсутствие чтения общего DTO на Lite read-path | `legacyCalls` в каждом сценарии сверяется с учтёнными fallback | 3 вызова = 3 учтённых fallback (запросы вне поверхности) |

## 6. Измерения

Все числа ниже сняты внутри контейнера Linux (Docker Desktop на Windows-хосте),
Node v22.13.1. Плечи — отдельные процессы; метрики процесса снимаются через

### 6.1 Генерация (продюсер, Linux, снапшот 03.12)

| Показатель | Значение |
|---|---:|
| сессий в снапшоте | 3 852 |
| событий после проекции | 3 807 |
| ключей `city` | 653 |
| файлов поколения | 235 |
| размер по манифесту | 27 282 888 Б (26.0 МиБ) |
| размер на диске | 27 380 710 Б (26.1 МиБ) |
| сборка проекций (`buildMs`) | 1 769 мс |
| публикация (`publishMs`, fsync + sha + rename + pointer) | 3 013 мс |
| удалено при публикации (`pruned`) | 0 (первое поколение) |

Смена поколения (`switch`): публикация 3 815 мс, 160 запросов при 8 клиентах,
`served=160`, ни одного ответа вне множества {R2(gen1), R2(gen2)}, `legacyCalls=0`,
`generationSwitches=2`, `pointerReloads=2`, `cityDocumentLoads=6`
(144 cache hits), `documentParses=8`, `bytesRead` 27.2 МБ.

### 6.2 Одиночный запрос (холодный / прогретый)

| Плечо | холодный | прогретый |
|---|---:|---:|
| Lite | 494 мс | 66 мс |
| R2 (replay) | 248 мс | 159 мс |

Холодный Lite включает первый разбор документа города и национального
facet-индекса (~9.8 МБ, `documentParses=2`). У плеча R2 разбор 22.5-МБ снапшота
происходит при старте процесса, то есть **до** измерения, поэтому его «холодный»
показатель занижен.

### 6.3 Волны (48 запросов на волну, прогретый кэш)

Прогон A (наименьшая посторонняя нагрузка на хост):

| C | Lite p50 | Lite p95 | Lite p99 | R2 p50 | R2 p95 | R2 p99 | Lite/R2 p50 |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 170 мс | 467 мс | 528 мс | 239 мс | 451 мс | 514 мс | 0.71 |
| 4 | 759 мс | 1 863 мс | 1 991 мс | 674 мс | 1 582 мс | 2 008 мс | 1.13 |
| 8 | 1 594 мс | 3 198 мс | 3 625 мс | 833 мс | 2 342 мс | 3 096 мс | 1.91 |
| 16 | 1 300 мс | 5 810 мс | 5 935 мс | 2 361 мс | 3 102 мс | 5 086 мс | 0.55 |
| 32 | 3 300 мс | 8 087 мс | 8 383 мс | 4 727 мс | 6 814 мс | 7 127 мс | 0.70 |

Ошибок клиента: Lite 0 во всех волнах, R2 — 4 на C=32.

Прогон B (тот же код, хост занят другими агентами):

| C | Lite p50 | Lite p95 | Lite p99 | R2 p50 | R2 p95 | R2 p99 | Lite RSS/PSS/heap | R2 RSS/PSS/heap | Lite loop / lag p95 | R2 loop / lag p95 | Lite CPU | R2 CPU |
|---:|---:|---:|---:|---:|---:|---:|---|---|---|---|---:|---:|
| 1 | 350 мс | 802 мс | 1 537 мс | 290 мс | 924 мс | 1 146 мс | 244 / 207 / 101 МБ | 196 / 160 / 65 МБ | 98.6% / 780 мс | 47.8% / 12 мс | 19 447 мс | 18 909 мс |
| 4 | 452 мс | 1 294 мс | 1 616 мс | 518 мс | 2 175 мс | 2 766 мс | 236 / 199 / 100 МБ | 197 / 161 / 62 МБ | 97.9% / 895 мс | 57.4% / 5 мс | 7 006 мс | 9 804 мс |
| 8 | 2 151 мс | 4 169 мс | 5 185 мс | 1 992 мс | 5 978 мс | 12 056 мс | 238 / 201 / 97 МБ | 199 / 163 / 59 МБ | 98.7% / 1 996 мс | 56.0% / 1 мс | 13 629 мс | 18 008 мс |
| 16 | 3 141 мс | 14 704 мс | 15 506 мс | 5 099 мс | 9 107 мс | 9 322 мс | 240 / 203 / 104 МБ | 199 / 163 / 68 МБ | 99.0% / 1 864 мс | 52.0% / 1 мс | 15 445 мс | 16 830 мс |
| 32 | 3 147 мс | 7 998 мс | 8 155 мс | 4 067 мс | 5 415 мс | 7 000 мс | 208 / 171 / 83 МБ | 200 / 163 / 69 МБ | 98.1% / 993 мс | 46.5% / 1 мс | 8 452 мс | 7 536 мс |

**Про разброс.** Два прогона одного и того же кода на одном хосте дают разницу
p50 до 2.6x (Lite C=1: 170 мс / 350 мс), а на C=8 порядок плеч меняется. Хост
общий: параллельно работают другие агенты и Next-dev, а Docker Desktop делит CPU
виртуальной машины. Поэтому числа волн годятся только для порядка величины и для
факта «плечи сопоставимы по стоимости запроса»; сравнение «Lite быстрее в N раз»
из этого прогона не следует.

**Про 95–99 перцентили Lite.** В обоих прогонах Lite держит event loop на 98–99%
(`loopUtil`) и даёт lag p95 до 1–2 с, тогда как R2 — 46–57% и lag p95 ~1–12 мс.
Это ожидаемо: у Lite вся работа на запрос синхронная (фильтр + фасеты по строкам
города и по национальному индексу), у R2 заметная часть времени уходит на
асинхронную сборку/гидрaцию, которая loop не блокирует. Практический вывод для
эксплуатации: Lite нельзя ставить в один процесс с чем-то ещё latency-чувствительным,
и на C≥16 хвост p95/p99 у него определяется именно блокировкой loop.

### 6.4 Чтение с диска и разборы (Lite)

Замер по счётчикам store, волна C=1 (48 запросов, 3 разных города в работе):

| Счётчик | Значение |
|---|---:|
| `pointerChecks` | 49 |
| `pointerReloads` | 1 |
| `cityDocumentLoads` / `cityDocumentCacheHits` | 3 / 46 |
| `facetDocumentLoads` / `facetDocumentCacheHits` | 1 / 48 |
| `documentParses` | 4 |
| `bytesRead` | 15 100 407 Б (≈315 КБ на запрос) |
| fallback (все причины) | 0 |

Для сравнения: R2-плечо на каждый запрос прогоняет 22.5-МБ снапшот (3 852 сессии)
через фильтр + 5 проходов фасетов + сортировку. На 48 запросов это ~1.08 ГБ
входных данных против 15.1 МБ у Lite.

### 6.5 Количество fallback (по сценариям)

| Сценарий | fallback | причина |
|---|---:|---|
| `parity` (181 запрос) | 1 | `query:search` (единственный запрос вне поверхности Lite) |
| `waves` (240 запросов на плечо) | 0 | — |
| `switch` (160 запросов) | 0 | — |
| `missing` | 2 / 2 | `generation:missing` |
| `corrupt` (документ города) | 1 | `error:LiteEventsGenerationError` (`document_corrupt`) |
| `corrupt` (манифест) | 1 | `generation:corrupt` |
| `lease` (после истечения) | 2 | `generation:expired` |
| `fsfail` (документ удалён) | 1 | `error:Error` (ENOENT при чтении документа) |
| `fsfail` (`pointer.json` — каталог) | 1 | `generation:corrupt` |
| `source` (R2 недоступен, поколение валидно) | 0 | — |

`/__audit/metrics` (RSS/PSS из `/proc/self/smaps_rollup`, heap, event-loop
utilization и лаг 20-мс таймера, CPU через `process.cpuUsage`, счётчики store).

  --snapshot /work/_snapshot.json --work /work/_audit --out /out \
  --requests 48 --concurrency 1,4,8,16,32 --lease 900000
```

Окружение: контейнер Linux (Docker Desktop), Node v22.13.1, pnpm 11.7.0, снапшот
`public-catalog-dto.json` v2 от 03.12 (22 544 417 байт, 3852 сессии). Оба плеча
поднимаются отдельными процессами и отвечают через продакшен-обработчик

## 7. Сравнение R2 и Lite

### 7.1 Функциональное сравнение (HTTP, снапшот 03.12, замороженные слоты)

| Критерий | R2 (контроль) | Lite | Совпадение |
|---|---|---|---|
| JSON ответа (`/api/public/events`), 181 запрос | эталон | — | **0 расхождений** (`JSON.stringify` без `generatedAt`) |
| карточки (items) | 2 865 | 2 865 | да |
| слоты в карточках | 6 809 | 6 809 | да, включая физические `id` и `eventId` |
| типы событий | `RECURRING`, `SINGLE`, `OPEN_DATE` | те же | да |
| провайдеры покупки | `TICKETSCLOUD`, `TEPLOHOD` | те же | да |
| сортировки | `time`, `price`, `price_asc`, `price_desc`, `popular`, `departing_soon`, `random` | те же | да |
| фильтры | `category`, `tag`, `landing`, `excludeLanding`, `destination`, `date`-пресеты, `minPrice`/`maxPrice`/`priceMax`, `ageMax` | те же | да |
| пагинация | `limit`, `offset`, `page`, `offset` за пределами выдачи | та же | да |
| фасеты | `cities` (против соседних фильтров), `categories`, `subcategories`, `catalogLists`, `landings`, `priceSteps` | те же | да |
| границы поверхности | `city` обязателен, без `ids`/`q`/`from`/`to`/`refresh` | вне поверхности — делегирование в R2 | да (`city=all` 200/200, `q` → R2) |
| кэш-заголовки | `public, max-age=60, s-maxage=300, stale-while-revalidate=600` | те же (один `sendPublicJson`) | да |
| учёт fallback | — | каждый вызов R2 = учтённый fallback | да (`legacyCalls 1 = accounted 1`) |

Вне сравнения остались два запроса: национальная выдача (без `city`) и `city=all`.
Оба делегируются в R2; контрольное плечо аудита (replay без БД) на национальной
выдаче отдаёт 500 (`hydrateSlotsFromDb=false` требует гидрaции до ранжирования) —
Lite отдаёт то же (500/500), то есть делегирование подтверждено, а сам ответ R2 в
аудите не проверялся.

### 7.2 Что обеспечивает паритет

- Lite вызывает те же функции: `matchesCatalogQuery`, `sortCatalogSessions`,
  `orderHydratedCatalogPage`, `buildConditionalCatalogFacets`,
  `buildCatalogCitiesFacet`, `composeHydratedCatalogDto`.
- Фасеты считаются по тем же наборам: измерения по городу — по строкам города,
  `cities` — по национальному компактному индексу.
- Карточка (`item`) — предвычисленный `toPublicCatalogListItem`.
- Порядок операций совпадает: фильтр по снапшоту -> гидрaция -> ранжирование (замечание 1).

### 7.3 Расхождения, которые остаются по дизайну

| Что | R2 | Lite | Статус |
|---|---|---|---|
| Слоты и цены | из БД на каждом запросе | на момент генерации | документировано; R2 — контроль и откат |
| Свежие слоты после генерации | видны сразу | до следующей публикации | параметр эксплуатации |
| Память процесса | RSS ~200 / PSS ~163 / heap ~65 МБ | RSS ~238 / PSS ~201 / heap ~100 МБ | Lite держит документы в памяти |
| Диск | — | +2 поколения × 27 МБ (не больше — после фикса) | закрыто замечанием 3 |


## 8. Остаточные риски

1. **Слоты заморожены на момент генерации.** Расхождение с R2 растёт со временем
   после публикации. Нужен регламент частоты; lease — единственный автоматический
   предохранитель (истёк -> весь трафик в R2).
2. **`pointer.json` без fsync каталога.** Замена атомарна (tmp + fsync файла +
   rename), но durability самого rename не подтверждается fsync каталога: при
   жёстком отключении питания возможен откат к предыдущему указателю. Поведение
   безопасное (R2 или `previous`), но не «ровно один раз».
3. **У повреждённого документа нет negative-кэша.** Пока поколение не
   перепубликовано, каждый запрос этого города заново читает файл, считает sha и
   уходит в R2 (учтённый `fallbackError`): до перепубликации стоимость запроса
   удваивается. Отдельного счётчика «сколько запросов уже упало на этом документе» нет.
4. **`publisher.lock` остаётся файловым.** Гонка закрыта проверкой содержимого и
   подтверждением владения, но полноценного CAS (как `flock`/`fcntl`) нет. Тест на
   5 реальных процессах подтверждает сериализацию, но не доказывает её для всех расписаний.
5. **Event loop блокируется на запрос.** Lite даёт 98–99% утилизации loop и lag
   p95 до 1–2 с при C≥8 (R2: ~50% и lag p95 ~1–12 мс). Национальный фасет `cities`
   — проход по ~3.8 тыс. строк на запрос — главная статья стоимости. Следующий шаг:
   предвычисленные корзины фасетов, отдельной задачей.
6. **Числа производительности сняты на общем Windows-хосте с Docker Desktop.**
   Разброс между прогонами одного кода — до 2.6x по p50. Для утверждения «Lite
   быстрее» нужен изолированный стенд; здесь утверждается функциональная приёмка и
   сопоставимость стоимости запроса.
7. **Поколения схемы v2 обязательны.** Поколение, собранное до фикса (v1), будет
   отклонено как `generation:corrupt` и уведёт трафик в R2, пока продюсер не
   пересоберёт поколение.
8. **Многопроцессная безопасность покрыта частично.** Читатель в каждом процессе
   делает `stat(pointer.json)` на запрос — проверено. Совместная работа нескольких
   публикаторов и читателей одним тестом не воспроизводилась (гонялись только
   публикаторы), так как генерация идёт вне MSK.

## 9. Изменённые файлы и воспроизведение

Ветка `fix/lite-events-remediation-20261222`, коммиты поверх `816648c85`:

| Файл | Что |
|---|---|
| `apps/backend/src/lite-events-types.ts` | схемы поколения v2, поля `filter*` |
| `apps/backend/src/lite-events-projection.ts` | `filterSessions`, `applyFilterSource`, `compactLiteSession/EventRow(session, filterSource)` |
| `apps/backend/src/lite-events-reader.ts` | `liteFilterView`, фильтр и фасеты по снапшотным значениям |
| `apps/backend/src/lite-events-generation.ts` | lock (rename + подтверждение владения), `pruneLiteEventsGenerations`, lock в rollback |
| `apps/backend/src/public-catalog.dto.ts` | аддитивная опция `hydrateSlots` для аудита |
| `apps/backend/scripts/lite-events-build.ts`, `lite-events-bench.ts` | продюсер передаёт снапшотные фильтры, бенч гидрирует после фильтра |
| `apps/backend/src/lite-events-hydration-parity.test.ts` | регрессия замечания 1 |
| `apps/backend/src/lite-events-publisher-lock.test.ts` | регрессия замечания 2 (5 реальных процессов) |
| `apps/backend/src/lite-events-generation.test.ts` | +2 теста retention |
| `apps/backend/scripts/lite-events-http-audit.ts`, `lite-events-http-server.ts`, `lite-events-publish-child.ts`, `apps/backend/src/lite-events-audit-support.ts` | оснастка аудита |

Воспроизведение:

```bash
# 1. юнит-тесты
cd apps/backend
node --import tsx --test src/lite-events-hydration-parity.test.ts src/lite-events-parity.test.ts \
  src/lite-events-generation.test.ts src/lite-events-service.test.ts src/lite-events-publisher-lock.test.ts

# 2. сквозной HTTP-аудит на Linux
node --import tsx scripts/lite-events-http-audit.ts \
  --snapshot <public-catalog-dto.json> --work /work/_audit --out /out \
  --requests 48 --concurrency 1,4,8,16,32 --lease 900000

# 3. только фолт-сценарии
node --import tsx scripts/lite-events-http-audit.ts --snapshot <...> --out /out \
  --scenarios corrupt,fsfail,lease,missing,source
```

## 10. Решение

**PASS с условиями.**

Функциональная приёмка пройдена: паритет с R2 на 181 запросе по HTTP без
расхождений; все заявленные отказные сценарии закрываются в R2 (fail-closed) и
восстанавливаются без рестарта процесса; fallback учтён (каждый вызов R2 = учтённая
причина); общий DTO на Lite read-path не читается. Три найденных дефекта
исправлены в отдельной ветке и покрыты тестами, `typecheck` — 0 ошибок,
19/19 юнит-тестов и 10/10 HTTP-сценариев зелёные.

Условия перед включением `DAIBILET_LITE_EVENTS=1` (решает владелец, отдельный GO):

1. Пересобрать поколение исправленным продюсером (схема v2) на актуальном
   снапшоте; убедиться, что `lite-events:build` прошёл.
2. Задать регламент публикации и lease; `generation:expired` не должен быть
   штатным состоянием.
3. Включить флаг сначала на одном процессе/стенде с наблюдением за
   `fallbackError` / `fallbackNoGeneration` / размером каталога поколений.
4. Отдельной задачей — предвычисление фасетов (снятие 3.8-тыс. прохода на запрос)
   и измеримый прогон на изолированном стенде.

Production rollout — только после этого GO. Ветка PR #208 не мержится и не
объединяется с #206, #207, #209; R2 остаётся контрольным путём и механизмом отката.


`createPublicCatalogRouteHandler` по настоящему HTTP.

| `apps/backend/scripts/lite-events-publish-child.ts` | дочерний процесс публикатора для многопроцессного теста lock |
| `apps/backend/src/lite-events-audit-support.ts` | загрузка снапшота, детерминированный дублёр гидрaции слотов, подвыборка сессий |
| `apps/backend/src/lite-events-hydration-parity.test.ts` | регрессия замечания 1 |
| `apps/backend/src/lite-events-publisher-lock.test.ts` | регрессия замечания 2 (включая реальные OS-процессы) |

`buildPublicCatalogDtoFromSessions` получил аддитивную опцию `hydrateSlots`
(аудиторский хук, в продакшене не задаётся): она позволяет контрольному плечу R2
сохранить прод-порядок «фильтр по снапшоту -> гидрaция -> ранжирование» без БД.

**Воспроизведение до фикса** (`lite-events-hydration-parity.test.ts`): 18 из 48
запросов расходились, первый — `{"city":"moskva","date":"tomorrow","sort":"time"}`
Lite `total=5` против R2 `total=3`.

### Замечание 2 (безопасность, исправлено): владение `publisher.lock`

**Суть.** Протухший lock забирался через `unlink` + повторный `open('wx')`:
два публикатора могли оба пройти проверку протухания, один удалял lock свежего
владельца, и оба продолжали публикацию (TOCTOU). `release()` удалял файл lock без
проверки владельца, поэтому публикатор, у которого lock забрали, удалял чужой
lock. `rollbackLiteEventsGeneration` вообще не брал lock и мог переписать
указатель, который только что приняла публикация.

### Замечание 3 (эксплуатация, исправлено): поколения копились без retention

**Суть.** Адресуемы только `current` и `previous`, но каталоги `gen-*` старше
`previous` не удалялись никогда: реальное поколение — 27.3 МБ, публикация раз в
N минут даёт сотни МБ в сутки. Каталоги `.tmp-*` после падения публикатора тоже
оставались. При требовании AGENTS.md «корневая ФС production не выше 70%» это
прямой источник роста диска.
