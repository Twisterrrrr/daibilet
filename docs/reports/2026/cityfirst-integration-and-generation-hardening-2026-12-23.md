# CityFirst: последовательная интеграция #195/#196/#186/#197 и hardening поколений (2026-12-23)

Статус: интеграционная ветка `integrate/cityfirst-20261223`, production не меняется. Флаги,
server wiring, web-изменения, миграции и деплой не выполнялись. Новых схем поколений,
publisher или параллельного pointer не создано: контракт остаётся один -
`pointer.json` + `generations/` из #196 (та же форма, что у prepared Events sitemap).

## 1. Что вошло и в каком порядке

База: `origin/feat/next-monorepo` = `abe0eed6f5b47b5588d47bdebc70a0c8bafa04d4` (Merge #202).

| Шаг | PR | HEAD PR | Merge-коммит интеграции | Конфликты |
|---|---|---|---|---|
| 1 | #195 foundation step 1 | `08d35bba7` | `8549339264` | нет (clean) |
| 2 | #196 generation publisher, lease, readiness | `160bc07a8` | `ae1185be4d` | нет; #196 уже содержит #195 предком (`merge-base pr/195 pr/196 = 08d35bba7`) |
| 3 | #186 catalog full-read guard ledger | `270e8e5f1` | `0304ee56f9` | `apps/backend/package.json` (`test:ts`), разрешён объединением |
| 4 | #197 DTO taxonomy map | `f8d0ab8b9` | `2b151e8e00` | нет; `docs/reports/README.md` - разные разделы, ort смёржил сам |

### 1.1 Разрешение конфликта `apps/backend/package.json`

Строка скрипта `test:ts` - одна длинная строка, поэтому любой параллельный PR конфликтует с ней.
При merge #186 взята **объединённая** строка: список #195/#196 плюс
`src/catalog-full-read-guard.test.ts` в начале. Проверка после правки: 65 файлов = 62 базовых +
3 новых (`catalog-full-read-guard.test.ts`, `city-first-generation.test.ts`,
`cityfirst-foundation-guard.test.ts`), маркеров конфликта нет, переводы строк остались LF.

## 2. Закрытые замечания #196 (retention, lock, read memoization)

Модуль `apps/backend/src/city-first-generation.ts` остаётся изолированным: его никто не
импортирует, env-флагов и wiring нет. Контракт публикации не менялся.

| Замечание | Решение в коде | Тесты |
|---|---|---|
| Retention: каталог `generations/` рос неограниченно | `pruneCityFirstGenerations(dir, { now, pointer, keepYoungerMs, tmpMaxAgeMs })`: оставляет только `current`/`previous`, удаляет осиротевшие payload-файлы и брошенные `*.tmp-*` (включая `pointer.json.tmp-*`). Вызывается под publisher lock после успешного verify; при нечитаемом pointer поколения не удаляются | `publishing prunes orphaned generations and abandoned temp files, keeping current and previous`; `pruning keeps generations when the pointer is unreadable` |
| Stale lock: `kill -9` продюсера навсегда блокировал публикации | `publisher.lock/lock.json = { pid, acquiredAt }`; `CITY_FIRST_LOCK_STALE_MS = 10 мин`; lock старше окна освобождается один раз и попытка повторяется, живой lock не трогается (`publisher_busy`). Без `lock.json` возраст берётся по mtime каталога. Порог переопределяется `lockStaleMs` в `publishCityFirstGeneration` | `a live publisher lock is never stolen, while a stale lock from a crashed publisher is reclaimed`; `a stale lock directory without an owner record is reclaimed by its own timestamp` |
| Read memoization: каждое чтение читало и хешировало payload до 64 МБ | In-process memo в `readGeneration` по полному пути файла + `size:mtimeMs`; при любом изменении файла запись инвалидируется и sha256 перепроверяется. Экспортированы `clearCityFirstGenerationReadCache()` и `getCityFirstGenerationReadCacheStats()` (`entries/hits/misses`) для тестов и будущих метрик; лимит 4 записи | `reads are memoized per unchanged file and re-verified after any file change` |

Публичный API модуля: `validateCityFirstPayload`, `publishCityFirstGeneration`,
`readCityFirstGeneration`, `checkCityFirstReadiness`, `rollbackCityFirstGeneration`,
`pruneCityFirstGenerations`, `clearCityFirstGenerationReadCache`,
`getCityFirstGenerationReadCacheStats`, константы `CITY_FIRST_POINTER_FILE`,
`CITY_FIRST_GENERATIONS_DIR`, `CITY_FIRST_PUBLISHER_LOCK`, `CITY_FIRST_LOCK_FILE`,
`CITY_FIRST_LOCK_STALE_MS`, ошибка `CityFirstGenerationError`.

Тестов в `city-first-generation.test.ts`: 17 (было 12, добавлено 5).

## 3. Согласование #188/#193 с контрактом generation/pointer из #196

- **#188 (unified city-locality read architecture)** уже описывает нужный контракт: «один контракт
  чтения городской проекции по поколению каталога», «`prepared-events-sitemap` - частный случай
  публикации поколения (lease + pointer)», «не создавать параллельные city-index файлы/форматы».
  Противоречий с #196 нет, править не требуется.
- **#193 (foundation plan), F1** описывает другой формат:
  `var/cache/city/{cityKey}/{collection}.json` + `manifest.json {epoch, sha256, builtAt, leaseUntil}`.
  Это второй механизм относительно #196 и #188. Решение зафиксировано в `docs/decision-log.md`
  (2026-12-23): контракт - `pointer.json` + `generations/`, городские проекции материализуются
  внутри payload поколения; per-city `manifest.json` из #193 не вводится. #193 требует правки
  F1/F2 перед merge (PR #193 в эту интеграцию не входил и не менялся).
- **#197** ссылался на ledger `catalog-full-read-guard.test.ts`, которого не было в базе; после
  шага 3 файл в базе, ссылка валидна. В шапку #197 добавлена строка о факте интеграции и ссылка
  на этот отчёт.

## 4. Guard-ledger #186

- Ledger перенесён без потери ограничений: `ALLOWED_FULL_READS` (dto.js 17, public-catalog.dto.ts 3,
  public-city.dto.ts 4, public-venue-read.js 4 = 28), правило shrink-only, тест `ledger entries
  stay in sync`, плюс web-тест `narrow-routes-no-full-catalog.test.ts` (2 проверки) и запись в
  `apps/web/scripts/ci-test-files.txt` (строка 90).
- Пересчёт после интеграции: dto.js 17, public-catalog.dto.ts 3, public-city.dto.ts 4,
  public-venue-read.js 4; новые файлы #195/#196/#186/#197 - 0 вызовов полного каталога.
  Ledger-тест зелёный.

## 5. Проверки на интеграционной ветке

Окружение: Node 22.20.0, pnpm 11.7.0, `pnpm install --frozen-lockfile`, `pnpm db:generate`.
Для DB-тестов поднимался временный контейнер `daibilet-cityfirst-qa-pg-20261223`
(`postgres:17-alpine`, порт 5437, без volume) и применялся `pnpm db:deploy`; после прогона
контейнер удалён. Production и его БД не затрагивались.

| Проверка | Результат |
|---|---|
| `pnpm backend:typecheck` | exit 0, 0 ошибок |
| `pnpm backend:test:ts` (с локальной PostgreSQL) | 438 тестов: 436 pass, 0 fail, 2 skipped |
| те же тесты без БД (контроль) | 438 тестов: 7 fail, все с `Can't reach database server at 127.0.0.1:5437` - среда, не регрессия |
| целевые файлы: `city-first-generation`, `cityfirst-foundation-guard`, `catalog-full-read-guard`, `public-cache-bounds`, `public-venue-read`, `public-city-venues` | 59 pass, 0 fail |
| `apps/web` `narrow-routes-no-full-catalog.test.ts` | 2 pass |
| `pnpm web:test:ci` | 457 тестов: 457 pass, 0 fail |

По шагам интеграции: после каждого merge проверялись маркеры конфликтов и `git status` (clean),
после шагов 1-4 прогонялись целевые наборы; финальный полный прогон - на итоговом HEAD.
Production-конфиги, `server-entry.ts`, `server.js`, env-флаги, web-исходники и Prisma-миграции
не изменялись.

## 6. Что намеренно не сделано (следующие отдельные PR)

1. Продюсер поколений (вызов `publishCityFirstGeneration` из фонового цикла после rebuild DTO).
2. Startup-гейт `checkCityFirstReadiness` в `server-entry.ts`.
3. Reader wiring в `public-city.dto.ts` (замена чтения `catalogCache` на поколение).
4. Метрики/алерты (`source=previous`, `leaseRemainingMs`, 503 по причинам).
5. HTTP parity Москва/СПб/Казань/Смоленск и независимые нагрузочные тесты (RSS/PSS/cgroup).
6. Выделение `apps/backend/src/dto/shared/` - только после согласования taxonomy (#197) и
   foundation.

Критерии приёмки следующих шагов - в #193 (F4-F6) и в разделе 7 отчёта #196.

## 7. Обновление после независимого QA (HOLD по 66af993d)

Независимый QA (Linux, `DOT-CityFirst-66af993d-independent-repro.zip`) выдал HOLD по этой
интеграции: три регрессии hardening-коммита (retention удалял пин-нутое поколение, memo отдавал
старое содержимое при замене файла того же размера/mtime, stale-lock отбирался у живого
процесса) и базовая линия (откат watermark, будущий `builtAt`, дробный watermark, расхождение
`builtAt` pointer и payload). Исправление и повторный прогон тех же сценариев - в
[`cityfirst-qa-hold-fixes-2026-12-23.md`](./cityfirst-qa-hold-fixes-2026-12-23.md). Числа §2 и
§5 этого отчёта относятся к состоянию `66af993d6`; после исправления тестов в
`city-first-generation.test.ts` 27, `backend:test:ts` - 448 (446 pass, 2 skipped).
