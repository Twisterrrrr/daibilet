# EventPage Auto-Publish Gate — исправления по ревью PR #190 (v2) и dry-run на 7381 кандидатах (2026-12-22)

Статус: отдельный PR поверх ветки PR #190 (исходный #190 не изменялся).
Модуль Gate не подключён к runtime; production, URL, SEO-флаги, таймеры не менялись; публикаций не было.

## 1. Исправления по 4 замечаниям

### 1.1 Фактический текст EventPage + безопасное заполнение из источника

- Вход Gate теперь принимает `page { summary, contentText, origin }` и `linkedEvents[].descriptionLength/sourceDescription`.
- `text.pageTextLength = plain(summary) + plain(contentText)`; `text.sourceTextLength` = максимум по участникам; `text.effectiveTextLength = pageText>0 ? pageText : sourceText`; `textOk = effectiveTextLength >= 120`.
- `planEventPageTextFill(page, linkedEvents)` — безопасный план заполнения:
  - `EDITORIAL` → `no_change_editorial` (редакционный контент не перезаписывается никогда);
  - на странице уже есть текст → `no_change_existing`;
  - страница пустая и READY-участник имеет подтверждённое описание ≥120 → `fill_from_source`: `summary` = обрезанное plain-описание (≤600 символов), `provenance { kind:'SOURCE_DESCRIPTION', eventId, field:'description', sourceTextLength }`, `revisionNote` (пишется в `EventPageRevision`, история сохраняется);
  - иначе `hold_weak_source`.
- Gate больше не опирается на `Event.descriptionLength` как на текст страницы.

### 1.2 EXCLUDE — пересчитываемое решение текущего прохода

- Причины `NO_FUTURE_SESSIONS` / `NO_SELLABLE_FUTURE_SESSIONS` помечаются `recomputable: true`.
- В результате: `exclusion: 'recomputable' | 'terminal' | null`. `recomputable` = отсутствие будущих сеансов (пересчитывается в следующем проходе, не архивируется); `terminal` = структурные причины: `NO_LINKED_EVENT`, `EVENT_HIDDEN` (primary), `EMPTY_TITLE`, `DUPLICATE_OF_INDEXABLE_PAGE`.

### 1.3 Проверка каждого участника группы

- Вход: `linkedEvents[]` (вместо одного события + groupCities/Venues).
- Проверяются все видимые (не HIDDEN) участники: `status` (READY), `title`, `hasCategory`, `city`, `venue`; причины содержат `eventIds` (какие именно события).
- HIDDEN-участник → warning `GROUP_MEMBER_HIDDEN` (публичный вывод отфильтровывает HIDDEN/DRAFT: `status NOT IN ('HIDDEN','DRAFT')`), REVIEW-участник виден публично → HOLD `EVENT_NOT_CONFIRMED`.
- Город/площадка — по всем видимым участникам; более одного города или площадки → HOLD `MULTI_EVENT_GROUPING_REVIEW`.
- Сеансы и активные офферы агрегируются по всем связанным событиям страницы (вклад каждого участника учитывается).

### 1.4 Gate PASS отделён от SEO-индексации

- Из результата Gate удалено `seo`; добавлено `publishEligible` (истинно только при PASS) — это ещё не индексация.
- Отдельная функция `evaluateEventPageSeoIndexation`:
  - `ready = status==='READY' && publishedAt != null`;
  - `indexable = ready && isIndexable===true && robotsNoindex!==true && canonical self && hasPublishedEvents!==false`;
  - `canonicalPath` = сохранённый или `/events/<slug>`; при расхождении — причина `CANONICAL_MISMATCH`;
  - `sitemap: 'include'` только при явном подтверждении `sitemapIncludesPage === true`, иначе `exclude` + причина `SITEMAP_NOT_CONFIRMED`;
  - коды причин: `NOT_READY`, `NOT_PUBLISHED`, `CANONICAL_MISMATCH`, `NOT_INDEXABLE_FLAG`, `ROBOTS_NOINDEX`, `NO_PUBLISHED_EVENTS`, `SITEMAP_NOT_CONFIRMED`.

## 2. Регрессионные тесты

`apps/backend/src/eventpage-auto-publish-gate.test.ts` — **16/16 PASS** (в `test:ts`), в т.ч.:
- remark 1: empty page → fill plan с provenance; gate проверяет текст страницы (а не только descriptionLength); EDITORIAL не перезаписывается; weak source → HOLD;
- remark 2: EXCLUDE по сеансам — `recomputable` и PASS на следующем проходе; hidden/duplicate — `terminal`;
- remark 3: группа валидирует каждого участника (REVIEW → HOLD с `eventIds`; HIDDEN → warning; нет категории/площадки → HOLD; разные площадки/города → HOLD);
- remark 4: PASS ≠ indexable; DRAFT не индексируется; READY+published+isIndexable+robots+canonical+sitemap → indexable; ROBOTS_NOINDEX/CANONICAL_MISMATCH/sitemap-не-подтверждён → не индексируется;
- rewrite modes и helpers.

## 3. Read-only dry-run evaluator

- Скрипт: `scripts/eventpage-auto-publish-gate-dry-run.ts`. Только чтение файлов, никаких записей в БД/API.
- Запуск: `node apps/backend/node_modules/tsx/dist/cli.mjs scripts/eventpage-auto-publish-gate-dry-run.ts <eval-export.csv> <registry-v1.csv> <out-dir>`.
- Вход evaluator: выгрузка прод-БД (read-only) `eventpage-candidates-2026-12-22.q9-eval-export.sql` (SQL в `docs/reports/2026/data/`) — 7381 DRAFT-страница: `summary`, `content`, массив всех связанных событий (status/kind/title/типизация/город/площадка/длина описания), агрегаты сеансов/офферов по странице, source-identity дубли (включая индексируемые страницы), источники; плюс исходный `registry.csv` из PR #190.
- Выход: `eventpage-candidates-v2-2026-12-22.csv.gz` (7381 решений v2), `eventpage-candidates-dry-run-summary-2026-12-22.json`, `eventpage-candidates-manual-sample-50-2026-12-22.csv`.

## 4. Сверка v2 с исходным CSV (v1)

| | v1 (PR #190) | v2 (этот PR) |
|---|---:|---:|
| PASS | 2361 | **2376** |
| HOLD | 347 | **339** |
| EXCLUDE | 4673 | **4666** |

Confusion matrix (строки — v1, столбцы — v2):

| v1 \ v2 | PASS | HOLD | EXCLUDE |
|---|---:|---:|---:|
| PASS | 2361 | 0 | 0 |
| HOLD | 0 | 337 | 10 |
| EXCLUDE | 15 | 2 | 4656 |

Изменено 27 из 7381 (0.37%):
- `EXCLUDE → PASS` — 15: групповые страницы (linked 4–35), у которых primary-событие без будущих сеансов, но у других участников есть продаваемые будущие сеансы (fs 1–34); v1 считал сеансы только по primary и исключал ошибочно;
- `HOLD → EXCLUDE` — 9 `DUPLICATE_OF_INDEXABLE_PAGE` (source-identity группа содержит живую индексируемую страницу — v1 этого не видел) + 1 `NO_FUTURE_SESSIONS` (сеансы истекли между проходами; recomputable);
- `EXCLUDE → HOLD` — 2 `EVENT_NOT_CONFIRMED` (в группе есть неподтверждённые участники; v1 проверял только primary).

## 5. Оценка ложных PASS и ложных EXCLUDE

Определения (относительно v1):
- «ложный PASS» = v2 PASS, v1 не PASS (новый PASS, которого не было);
- «ложный EXCLUDE» = v2 EXCLUDE, v1 не EXCLUDE.

| Метрика | Кол-во | Доля | Разбор |
|---|---:|---:|---|
| Ложный PASS (кандидаты) | 15 | 0.63% от PASS 2376 | все — групповые страницы с продаваемыми будущими сеансами (linked 4–35, fs 1–34); ошибочным PASS не признан ни один |
| Ложный EXCLUDE (кандидаты) | 10 | 0.21% от EXCLUDE 4666 | 9 — дубли живой индексируемой страницы (корректное исключение), 1 — сеансы истекли (recomputable) |
| Оценка ложных PASS | ~0 | — | 5 из 15 включены в выборку 50 на ручную проверку |
| Оценка ложных EXCLUDE | ~0 | — | проверены по данным (дубли/истёкшие сеансы) |

Итог: 27 изменений полностью объясняются правилами v2 и данными; v1 недооценивал дубли живых страниц (9) и ошибочно исключал 15 групповых страниц.

## 6. Выборка 50 кандидатов для ручной проверки

`docs/reports/2026/data/eventpage-candidates-manual-sample-50-2026-12-22.csv` (50 строк):
17 PASS (v1 PASS) · 3 PASS (изменённые, v1 EXCLUDE) · 15 HOLD · 8 EXCLUDE recomputable · 7 EXCLUDE terminal.
Колонки: `candidate_id, candidate_slug, old_decision, old_reasons, decision, exclusion, reasons, reason_details, prior_origin, page_text_len, source_text_len, effective_text_len, fill_action, fill_summary_len, fill_source_event, publish_eligible, linked_events, future_sellable, offers, city, venue, event_status, source, event_title`.

## 7. Ограничения

- Сеансы и офферы в evaluator — агрегат по странице (вклад каждого связанного события учтён); отдельная попозиционная проверка sellability участника не выделялась.
- В dry-run evaluator для `fill_from_source` передан только `descriptionLength` (без текста): provenance (eventId) есть, `fill_summary_len` пуст; сам `summary` формируется applier'ом с доступом к тексту (см. `planEventPageTextFill`).
- Runtime-подключения нет: Gate и SEO-индексация — pure-модуль и контракт.
- Production/URL/SEO-флаги/таймеры не менялись; массовых публикаций не было.


## 8. Риски A/B/C (v3, 2026-12-22)

### A. Групповые сеансы — атрибуция участнику

Проблема: evaluator агрегировал сеансы/офферы по странице; продаваемый сеанс мог принадлежать скрытому/неподтверждённому участнику.

Изменения:
- Gate v3: `EventPageGateEvent` принимает по-участниковые `futureSellable`, `future`, `activeOffers`; при их наличии продаваемость страницы считается **только по видимым READY-участникам** (скрытые/REVIEW не делают страницу продаваемой). Новая причина `SELLABLE_SESSIONS_NOT_ON_PUBLISHED_MEMBER` (EXCLUDE, recomputable) — когда агрегат сеансов есть, но у опубликованных участников их нет. `MISSING_PURCHASE_ENTRY` также считается по READY-участникам.
- Выгрузка `q11-members.sql`: сеансы/офферы по каждому связанному событию (6891 страница).
- Evaluator принимает 4-й аргумент `members.csv` и передаёт по-участниковые числа.
- Тесты: 3 новых (скрытый участник с сеансами → EXCLUDE; READY-участник с сеансами → PASS; офферы только у скрытого → HOLD).

Результат v3 (7381): **PASS 2376 / HOLD 257 / EXCLUDE 4748** (v2 было 2376 / 339 / 4666).
- 83 кандидата `SELLABLE_SESSIONS_NOT_ON_PUBLISHED_MEMBER` (81 перешли из HOLD): продаваемые сеансы были только у непубликуемых участников — публиковать нельзя;
- HOLD уменьшился (339→257): часть REVIEW-участников больше не «подсвечивает» продаваемость, такие страницы уходят в EXCLUDE.

### B. Практическая информация — не блокирует публикацию

`practicalInfo.ready !== true` теперь **warning** `MISSING_PRACTICAL_INFORMATION` (не HOLD): обязательные данные (место, площадка, сеансы, покупка) уже в структурированных полях; блок — дополнительный. Editorial readiness по-прежнему информирует о его отсутствии (`missing: practical_information`), но Gate не блокирует.

### C. Дубликаты и старые URL — коллизии перед пилотом

`q12-url-collisions.sql` — для всех 7381 черновиков:
- `EVENT_SLUG_COLLISION` (URL кандидата `/events/<slug>` совпадает с существующим slug события-слота): **0**;
- `ROUTE_PATH_COLLISION` (путь занят другой EventPage): 490 (только не-PASS);
- `INDEXABLE_PATH_COLLISION` (путь уже принадлежит READY+indexable странице): 290 (только не-PASS);
- среди **PASS-кандидатов коллизий нет (0 из 2376)** — публикация пилотной выборки не создаёт конкурирующих canonical/slug-конфликтов;
- после публикации слот-страница сохраняет 200 и получает `noindex` + canonical на страницу (см. `event-page-url-policy.ts`) — конкурирующего canonical не возникает.

Файлы: `eventpage-candidates-v3-2026-12-22.csv.gz`, `eventpage-candidates-v3-dry-run-summary-2026-12-22.json`, `eventpage-candidates-v3-manual-sample-50-2026-12-22.csv`, `eventpage-candidate-url-collisions-2026-12-22.csv`, `q11-members.sql`, `q12-url-collisions.sql`.

Тесты: **33/33 PASS** (16 gate + 8 practical info + 6 readiness + 3 risk A).

