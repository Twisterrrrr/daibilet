# DTO D01 — projection & workload benchmark (isolated experiment)

Изолированный эксперимент к handoff **DAIBILET DTO D01** (23.12.2026).
Контрольная база Git: `abe0eed6f5b47b5588d47bdebc70a0c8bafa04d4`.

## Этап 2 (после ревью b5215af72)

Ревью нашло три контрпримера на порте-оракуле и дефект членства групп:

| Дефект этапа 1 | Что сделано на этапе 2 |
|---|---|
| `tags.slice(0,4)`: фильтр по пятому тегу давал 0 вместо 1 | проекция хранит **полный фильтрующий индекс**; границы остались только в карточке (`CARD_OUTPUT_LIMITS`) |
| `subcategories.slice(0,4)`: пятая подкатегория и поиск по ней | то же, `subcategories` не режется |
| `groupEventIds` 2465 → 12 ломал SQL-гидратацию слотов | членство хранится полностью и вынесено в отдельный документ (`toGroupMembership` / `toMembershipIndex`); 12 id остаётся только в карточке |
| оракул был портом | оракул — реальный R2: `buildPublicCatalogDtoFromSessions` (`apps/backend/src/dto-d01-oracle.test.ts`) |
| свой агрегат фасетов | переиспользуется агрегат Lite (`apps/backend/src/dto-d01-lite-aggregates.test.ts`) |
| снимок только на бумаге | стенд с проверкой SHA до копирования (`stand/stage-snapshot.mjs`) |

Границы этапа 2: CityFirst — единственный протокол поколений (новый указатель или
схема generation не создаются), нагрузка на MSK не запускается, нового read-path в
проде нет.

## Этап 3 (после ревью bb9afc7ca)

| Замечание ревью | Что сделано |
|---|---|
| тест R2 отключал реальную DB-гидратацию, хук мог пройти без вызова | хук обязателен (`assert.ok(length > 0)`), плюс новый `apps/backend/src/dto-d01-hydration-db.test.ts`: настоящий Prisma-путь на стенде Postgres, без хука и без `hydrateSlotsFromDb:false`; без `D01_STAND_DATABASE_URL` тест `skip`, не pass |
| экономия от cap-12 больше недействительна | cap отозван: строки хранят полное членство; новый замер — §10 отчёта: listing 61,9 % (с членством) / 55,6 % (без), членство в тяжёлой строке 77–80 %, вынос членства в документ суммарный след **не** уменьшает (+2,7 %) |

Побочная находка: `hydrateCatalogUpcomingSlots` заменяет превью только когда БД дала
больше слотов, чем уже есть в строке — тест без этого условия проверял бы пустую работу.

Стенд для DB-теста:

```bash
docker run -d --name d01-stand-pg -e POSTGRES_PASSWORD=stand -e POSTGRES_USER=stand \
  -e POSTGRES_DB=d01stand -p 5455:5432 postgres:17-alpine
# из packages/db:
DATABASE_URL=postgresql://stand:stand@127.0.0.1:5455/d01stand \
  node ./node_modules/prisma/build/index.js db push --accept-data-loss
D01_STAND_DATABASE_URL=postgresql://stand:stand@127.0.0.1:5455/d01stand \
  node --test apps/backend/src/dto-d01-hydration-db.test.ts
```

## Этап 4 (после ревью 825af4998)

- **Сценарий >12.** В golden-фикстуру добавлена строка: 13 членов группы, пустое
  превью. Второй DB-тест сидирует все 13 `Event` + `ProviderLink`, а `EventSession`
  только у 13-го, и проверяет, что реальная гидратация находит этот сеанс. Там же
  мутация: те же строки со `slice(0,12)` дают 0 слотов — тест не может пройти случайно.
- **Защита стенда.** `D01_STAND_DATABASE_URL` проверяется при импорте файла:
  имя БД обязано начинаться с `d01stand`/`d01_stand`, запрещены `daibilet`/`prod`/`msk`,
  хост только локальный (или `D01_STAND_ALLOW_REMOTE=1` для выделенного стенда),
  `201.24.125.184` отклоняется всегда. Плюс проверка «id ещё не существует» до сида:
  тест не трогает чужую строку, а чистит только засеянное.

## Этап 5 (после ревью df84e4515)

- **Третье плечо на БД.** В тесте `13th group member` теперь три плеча на одном стенде:
  R2 (оракул), **listing-проекция** `toListingRow` (обязана гидратировать сессию 13-го
  участника и совпасть с R2 байт-в-байт) и мутация cap-12 (0 слотов).
- **Точечная очистка.** `seedGroup` возвращает `sessionIds` / `providerLinkIds` /
  `createdSourceId`; `cleanupGroup(prisma, seeded)` удаляет только эти id. Префиксных
  удалений (`startsWith`) больше нет; после прогона стенд пуст: Event/EventSession/
  ProviderLink/Source = 0.

## Этап 6 (после ревью 7e5b62796)

- **Транзакционный сид.** `seedGroup` выполняет проверку чистоты и вставку
  `Source`/`Event`/`ProviderLink`/`EventSession` одной транзакцией; частичное падение
  откатывается целиком. Есть failure injection (`injectFailure: 'events'|'links'|'sessions'`)
  и тест «rollback → zero residue» на одноразовой БД `d01stand`; после прогона стенд
  пуст (`Event/EventSession/ProviderLink/Source = 0`).
- **Ворота снимка.** `stand/check-snapshot.mjs` проверяет только идентичность файла
  (размер 27 431 369 B, SHA `a1ddfe97…`): `verdict` всегда `HOLD`, `fileIdentity`
  отдельно `PASS/FAIL`, `provenance` всегда `UNVERIFIED`. Прежний `--pointer-evidence`
  (проверка непустой строки) убран — это не доказательство указателя; происхождение
  остаётся за CityFirst #196 и подтверждается владельцем. golden-фикстура отклоняется.
  Контрольного снимка в окружении нет → п.2 и п.3 остаются **HOLD**, golden24 не
  подменяет снимок.
- **Границы.** D01 — предметные проекции; Lite — listing/facets; CityFirst #196 —
  единственный generation/pointer/lease. Runtime wiring, флаги, merge и deploy
  запрещены до отдельного GO.

## Границы






- Ничего не подключено к runtime: нет импортов из `apps/*`, нет флагов, нет
  wiring в `apps/web`, нет изменений Prisma-схемы, generation/pointer и
  production-путей.
- Эксперимент только читает файл снимка (disk v2/v3 `public-catalog-dto.json`)
  и пишет результаты в `out/` (gitignored).
- Production не менялся. Feature flags OFF.

## Что здесь есть

| Файл | Назначение |
|---|---|
| `lib/measure.mjs` | чтение/парсинг снимка, retained heap после GC, RSS/PSS (`/proc/self/smaps_rollup`), event-loop lag, перцентили |
| `lib/snapshot.mjs` | guard формата v2/v3, сверка SHA с контрольным снимком, parse-замеры |
| `lib/projections.mjs` | карта зависимостей полей + сборщики проекций listing / schedule / detail / aggregate |
| `lib/reference-listing.mjs` | порт текущего read-path (фильтры, фасеты, сортировки, карточка) — оракул parity |
| `bench-retained.mjs` | D01.2: retained heap одной проекции в свежем процессе |
| `bench-baseline.mjs` | D01.1: размер, десериализация, heap, RSS/PSS, cold/warm, SQL, lag, смена поколения |
| `bench-projection.mjs` | D01.2/D01.3: размеры и память проекций, per-product schedule-срезы |
| `bench-load.mjs` | D01.4: 1/4/8/16 клиентов, same/mixed/distinct |
| `bench-budget.mjs` | D01.2/D01.3: бюджет на **реальных** байтах полей контрольного снимка из аудита |
| `parity.test.mjs` | D01.5: parity проекций против полного ряда (13 проверок, включая три контрпримера ревью) |
| `stand/stage-snapshot.mjs` | перенос снимка на изолированный стенд: SHA-256 проверяется до копирования |
| `stand/README.md` | правила стенда: CityFirst — единственный протокол поколений, нагрузка не на MSK |
| `fixtures/evidence-aggregates.json` | сжатые агрегаты проверенного `evidence.json` аудита |
| `fixtures/golden-v3-snapshot.json` | 24 строки-крайних случая для parity |
| `fixtures/generate-fixture.mjs` | генератор профильного снимка, откалиброванный по аудиту |

## Запуск на Linux (MSK/любой хост с Node 22)

```bash
# 1. Контрольный снимок (read-only, путь как в аудите)
SNAP=/opt/daibilet/var/cache/public-catalog-dto.json
sha256sum "$SNAP"   # ожидается a1ddfe97057c551e0876d3ff758a88e713ba46603ab53396eb0bdccef46c4685

# 2. D01.1 baseline
node --expose-gc experiments/dto-d01/bench-baseline.mjs "$SNAP" \
  --label control --out experiments/dto-d01/out/baseline-control.json

# 3. D01.2 / D01.3 проекции
node --expose-gc experiments/dto-d01/bench-projection.mjs "$SNAP" \
  --out experiments/dto-d01/out/projection-control.json

# 4. D01.4 нагрузка
node experiments/dto-d01/bench-load.mjs "$SNAP" --clients 1,4,8,16 --seconds 10 \
  --out experiments/dto-d01/out/load-control.json

# 5. D01.5 parity (на снимке и на golden-фикстуре)
node --test experiments/dto-d01/parity.test.mjs

# 6. D01.2/3 бюджет по байтам аудита
node experiments/dto-d01/bench-budget.mjs --out experiments/dto-d01/out/budget.json
```

PSS читается только на Linux (`/proc/self/smaps_rollup`); на Windows/macOS поле
будет `null`, остальные метрики считаются.

## Что уже доказано и что нет

- **Доказано кодом и parity-тестами:** проекция listing не теряет ни одного поля,
  которое читает listing read-path; output (порядок, total, фасеты, карточка)
  совпадает с полным рядом на матрице из 15 запросов.
- **Доказано аудитом (байты контрольного снимка):** бюджет полей, доля
  `description` (26,4% файла), вклад `groupEventIds` в тяжёлые строки.
- **Не доказано:** соответствие контрольного снимка активному serving-указателю
  (аудит §1) и сами замеры latency/heap на контрольном снимке в этом окружении —
  снимка здесь нет. Поэтому все локальные числа помечены как архивные
  (`archival: true`) и получены на профильной фикстуре.

## Профильная фикстура

`fixtures/generate-fixture.mjs` собирает v3-снимок, откалиброванный по аудиту:

- 4 232 строки, 204 города, таксономия по фактическим долям;
- суммы `sessionCount` 41 254 (аудит 40 659) и `groupEventIds` 40 075 (аудит 39 338);
- превью-слоты: p50 1, p95 8, max 9;
- 20 самых тяжёлых реальных продуктов сохранены с измеренными значениями;
- бюджет `description` откалиброван на 7 230 157 B аудита (7 522 936 B).

Тексты синтетические. Числа фикстуры нельзя выдавать за production-замеры.
