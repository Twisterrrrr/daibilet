# PR #184 — Intl formatter cache — API-only release report (2026-12-22)

Статус: **READY FOR API-ONLY RELEASE** (HOLD снят: CI зелёный, Draft снят, HTTP parity пройден).
Production не менялся; merge и deploy не выполнялись; ожидается отдельный GO владельца.

## 1. SHA и состав релиза

| | Значение |
|---|---|
| PR | https://github.com/Twisterrrrr/daibilet/pull/184 |
| Base (`feat/next-monorepo`) | `9c916fa490395d5f2cdecf94ea36786546f83f35` |
| Head (release candidate) | `b237b7268e18feace4cec41cccb5dfb318c95b50` |
| Коммиты | `b6c310f1f` (кеш форматтеров), `c03003a6b` (типизированные даты в тестах), `b237b7268` (тест подключён к `test:ts`) |
| Draft | снят 2026-12-22; mergeable CLEAN |
| Тип релиза | **API-only** (`apps/backend`), web-артефакт не меняется |

Файлы diff: `apps/backend/src/city-timezone.js`, `apps/backend/src/city-timezone-calendar-cache.test.ts`, `apps/backend/package.json` (+ тест в списке `test:ts`).

## 2. CI на точном SHA

Run `50917389613`, все проверки — SUCCESS:

- validate-build-test — https://github.com/Twisterrrrr/daibilet/actions/runs/50917389613/job/157177195974
- catalog-postgres-integration — https://github.com/Twisterrrrr/daibilet/actions/runs/50917389613/job/157177195932
- buyer-ticket-mail-db-test — https://github.com/Twisterrrrr/daibilet/actions/runs/50917389613/job/157177195138

Локально в worktree head: `pnpm backend:test:ts` — `src/city-timezone-calendar-cache.test.ts` исполняется (`ok 62/63/64`: today/tomorrow/weekend across midnight; date parts across summer/winter midnight; repeated date and weekday reuse one formatter per kind). 405 pass, 7 fail — только `Can't reach database server at 127.0.0.1:5437` (нет локального Postgres в этом прогоне), не связано с PR.

## 3. Доказательства устранения Intl-аллокаций

Снимок: прод `public-catalog-dto.json`, version 3, 4070 сессий, builtAt `2026-12-21T22:32:29Z`, 17 уникальных timeZone.

| Запрос (Москва, 4 facet-прохода) | Base: создано форматтеров | Head: создано |
|---|---:|---:|
| today (первый) | 23 434 | 17 |
| today (повторы 2–5) | 23 434 каждый | 0 |
| tomorrow | 24 634 | 0 |
| weekend | 32 133 | 17 |

## 4. Память (независимый замер, Linux-контейнер node:22-slim, after GC)

| Метрика | Base | Head |
|---|---:|---:|
| RSS peak | 3 139 MiB | 140 MiB |
| PSS after GC | 3 146,6 MiB | 140,3 MiB |
| Anonymous/PSS_Anon after GC | 3 096,5 MiB | 90,0 MiB |
| Heap used after GC | 39,6 MiB | 39,6 MiB |
| Повторные запросы (5×today + tomorrow + weekend) | RSS растёт до ~3,1 GiB | RSS плоский 138–140 MiB, 0 новых форматтеров |

Ограничение: PSS на Windows-хосте недоступен; сокращение HTTP-запросов не является доказательством сокращения памяти — здесь измерены сами аллокации и PSS.

## 5. HTTP parity (base vs head, локальный запуск)

Условия: два процесса (base `9c916fa49`, head `b237b7268`) поднимают реальный `buildPublicCatalogDto` из соответствующих worktree; одинаковый снимок (см. §3); локальный Postgres 17 (миграции применены) с сидом `Event`/`EventSession` из слотов снимка (7565 + 7565), `DAIBILET_CATALOG_REBUILD_MODE=off`.
Сравнение: нормализованный JSON (без `generatedAt`) по SHA-256; отдельно — порядок id, цены (`priceFrom/priceTo`), билетные ссылки (`purchaseUrl`/`widgetUrl`), слоты (`startsAt`).

Всего 18 запросов (Москва / Санкт-Петербург × 9), **18/18 equal=true**, байты совпали (baseBytes = headBytes).

| Запрос | total | items | base, ms | head, ms |
|---|---:|---:|---:|---:|
| moskva all | 1129 | 50 | 705,5 | 683,4 |
| moskva today | 65 | 50 | 2323,4 | 183,3 |
| moskva tomorrow | 111 | 50 | 2435,7 | 173,6 |
| moskva weekend | 480 | 50 | 3237,1 | 241,4 |
| moskva from=2026-12-22 to=2026-12-22 | 65 | 50 | 356,1 | 282,7 |
| moskva from=2026-12-23 to=2026-12-23 | 110 | 50 | 1774,0 | 295,2 |
| moskva from=2026-12-26 to=2026-12-27 | 133 | 50 | 462,5 | 301,3 |
| moskva from=2026-12-25 to=2026-12-28 | 195 | 50 | 546,5 | 339,3 |
| moskva from=2026-12-31 to=2027-01-01 | 57 | 50 | 235,7 | 188,8 |
| sankt-peterburg all | 1110 | 50 | 166,7 | 149,9 |
| sankt-peterburg today | 85 | 50 | 2902,9 | 190,6 |
| sankt-peterburg tomorrow | 94 | 50 | 2955,2 | 165,4 |
| sankt-peterburg weekend | 585 | 50 | 4294,0 | 227,8 |
| sankt-peterburg from=2026-12-22 to=2026-12-22 | 81 | 50 | 332,2 | 222,3 |
| sankt-peterburg from=2026-12-23 to=2026-12-23 | 89 | 50 | 343,1 | 235,6 |
| sankt-peterburg from=2026-12-26 to=2026-12-27 | 191 | 50 | 510,7 | 300,4 |
| sankt-peterburg from=2026-12-25 to=2026-12-28 | 260 | 50 | 714,8 | 359,6 |
| sankt-peterburg from=2026-12-31 to=2027-01-01 | 72 | 50 | 273,7 | 225,7 |

Замечания:
- `from/to` в API читает `EventSession` из БД (не снимок), поэтому parity по диапазонам осмысленен только с сидом; пустая БД давала 0/0 тождественно у обеих сторон.
- `all` почти не меняется по времени (date-фильтр не задействован); ускорение проявляется именно на `date=` пресетах и `from/to` (2,3–4,3 с → 0,17–0,24 с).

## 6. Ограниченность кеша форматтеров

- `Map`, лимит 64 записи, ключ `kind:timeZone` (`date-parts`/`weekday`), FIFO-вытеснение, non-string TZ не кешируется (валидация `Intl` сохранена).
- 20 рабочих зон: warmup 40 созданий, далее 30 циклов — 0 новых; heap after GC стабилен.
- Все 418 IANA-зон × 3 раунда: 836 созданий/раунд (кеш 64 < 418 → корректное вытеснение), heap after GC стабилен, RSS между раундами не растёт.

## 7. Что НЕ проверено

- Полный e2e через Next web SSR (HTML) — не входит в API-only scope.
- PSS на Windows-хосте (только Linux-контейнер).
- Поведение под конкурентной нагрузкой (стресс) — не заявляется.
- Parity на прод-данных после деплоя — отдельный release-gate, см. §9.

## 8. План отката

- Изменения только в `apps/backend/src/city-timezone.js` + тест (+ строка в `package.json`). Нет миграций, схемы, флагов, таймеров и персистентного состояния.
- Кеш — in-memory (сбрасывается рестартом процесса).
- Откат: `git revert` коммитов PR (или передеплой предыдущего API-артефакта), только `daibilet-api`; web-артефакт не трогается.
- Выдача base и head байт-в-байт идентична (§5), поэтому откат output-нейтрален.
- Проверка после отката: `/api/health` 200, `/api/public/events?city=moskva` 200, новые ошибки в логах отсутствуют.

## 9. Критерии production-приёмки (API-only)

1. Владелец: merge PR #184 в `feat/next-monorepo`; CI на merge-коммите зелёный.
2. Деплой только API-артефакта (`daibilet-api`); web-артефакт не меняется; флаги/таймеры не меняются.
3. Post-deploy smoke: `/api/health` 200; `/api/public/events` Москва/СПб × `date=today|tomorrow|weekend` + 2 from/to-диапазона → 200, diff с pre-deploy (кроме `generatedAt`) пустой.
4. 24 ч наблюдения: RSS/PSS стабильны, `daibilet-api-health` без SIGKILL, без новых 503; число форматтеров на запрос — 0 после прогрева.
5. Причинность исторических SIGKILL этим PR не заявляется.

## 10. Ближайший шаг

GO владельца на merge и API-only deploy по §9; до GO production не меняется.

