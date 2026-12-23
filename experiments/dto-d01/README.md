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
