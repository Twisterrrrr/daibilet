# EventPage Publication Pipeline — аудит, Auto-Publish Gate, реестр кандидатов (2026-12-22)

Статус: аудит + спецификация + минимальная безопасная реализация (pure-модуль Gate + тесты).
Production, Git base, SEO-флаги, существующие URL и таймеры не менялись; массовая публикация не запускалась.

## TL;DR

- В прод-БД накоплено **7381 DRAFT-кандидатов EventPage** (плюс 3509 READY: 1951 индексируемых и 1558 не индексируемых).
- Кандидаты остаются черновиками не из-за бага, а по конструкции: импорт создаёт **пустую оболочку** (`status=DRAFT`, `summary=null`, `content={"sections":[]}`), а публикация требует `status=READY` и редакционный текст и выполняется **только вручную** через `POST /api/admin/event-pages/:id/publish`.
- Auto-Publish Gate (PASS / HOLD / EXCLUDE) по проверяемым критериям на накопленных черновиках: **PASS 2361 (32.0%), HOLD 347 (4.7%), EXCLUDE 4673 (63.3%)**; среди не-исключённых PASS = 87.2%.
- Рерайт не является обязательным: PASS публикуется с исходным проверенным описанием (`publish_as_is`); редакционная доработка нужна только HOLD-кандидатам с `WEAK_DESCRIPTION` (284 из 347).
- #175 (merged) вводит `seoImportPending` для новых физслотов, но **миграция `20261221143600_physical_event_seo_admission` на прод-БД не применена** (последняя применённая — `20261204120000_eventpage_seo_status_history`, 12.12.2026). #162 — открытый draft, не активирован. #179 — разовый low-signal SEO pilot за флагом.
- Реализация в этом PR: `apps/backend/src/eventpage-auto-publish-gate.ts` + 13 тестов; к публикации/прод-пути модуль не подключён.

## 1. Аудит текущего конвейера

### 1.1 Фактический путь

```
TicketsCloud (scripts/tc-import-catalog.js) / Теплоход (scripts/tep-import-fixtures.js)
  ├─ upsert "Event"            (+ при INSERT нового внешнего события: seoImportPending = true)
  ├─ upsert "EventSession"/"EventOffer"/"EventSourceLink"
  └─ ensureEventPageShells(client, importedEventIds)   scripts/lib/event-page-provision.js
        └─ ensureDraftEventPageForEvent(client, eventId)   apps/backend/src/event-pages.js:1233
              ├─ нет EventPageEvent для eventId?
              ├─ Event HIDDEN / evt_stub_* → skip
              ├─ нет продаваемого будущего сеанса/оффера → skip
              ├─ same-city TC metaExternalId → append к существующей странице (auto-group)
              └─ createAdminEventPage(...)  → EventPage(status=DRAFT, isIndexable=false, summary=null, content={sections:[]})
                                            + EventPageRoute(kind=CANDIDATE, source=event-page-draft, path=/events/<slug>)
                                            + EventPageEvent(position=0, role=PRIMARY)
```

Публикация и статусы:

- `POST /api/admin/event-pages/:id/publish` → `publishAdminEventPage` (`event-pages.js:1398`): требует `status='READY'` и **непустой текст** (`summary` или `content.sections[].body/items`), иначе бросает `EventPage needs editorial text before publishing` / `EventPage must be READY before publishing`; ставит `publishedAt`, пишет ревизию.
- `updateAdminEventPage` (`:1657`): `isIndexable=true` допустим только для `status='READY'`; смена статуса на не-READY сбрасывает `publishedAt`.
- Чтение на фронте: `dto.js` → `readPublicEventPageRouteBySlug` / `readPublishedEventPageForEvent` (`event-pages.js:772`, `:801`); web: `apps/web/src/lib/event-page-url-policy.ts`, `routes.ts`, `sitemap-data.ts`; JSON-LD/HTML — страница `/events/[slug]`.
- `reconcileActiveRewriteIndexability` (`:1422`) — периодическая сверка индексируемости, но только для страниц с `content.activeEditorialText.status = 'ACTIVE_EDITORIAL_REWRITE'`.

### 1.2 Почему кандидаты остаются черновиками

| # | Причина | Где в коде |
|---|---|---|
| 1 | Оболочка создаётся сразу пустой: `summary: null`, `content: { sections: [] }` | `ensureDraftEventPageForEvent` → `createAdminEventPage` (`event-pages.js:1233`/`:1562`) |
| 2 | Публикация требует `status='READY'` | `publishAdminEventPage` |
| 3 | Публикация требует непустой редакционный текст | `publishAdminEventPage` (`hasText`) |
| 4 | Переход DRAFT→READY и `isIndexable=true` доступны только через admin API; автоматического перехода нет | `server.js:944`, `:977`; `updateAdminEventPage` |
| 5 | Даже при тексте publish не проверяет будущие сеансы — SEO-индексация живёт отдельным правилом | `reconcileActiveRewriteIndexability` — только ACTIVE_EDITORIAL_REWRITE |
| 6 | Нет очереди/приоритизации: кандидаты копятся, никто не выбирает, что публиковать | нет кода |

### 1.3 Что проверяется автоматически, а что требует человека

| Автоматически | Вручную (редакция) |
|---|---|
| Создание DRAFT-оболочки и CANDIDATE-роута при импорте | DRAFT → READY |
| Auto-group по TC `metaExternalId` (same city, ровно одна страница) | Текст страницы (`summary` / `content.sections`) |
| Отбор «есть продаваемый будущий сеанс» перед созданием оболочки | `isIndexable`, публикация (`publishAdminEventPage`) |
| Readiness-issues для админки (`buildReadinessIssues`, `dto.js:8307`) | Merge/split страниц, исторические алиасы |
| `reconcileActiveRewriteIndexability` (только ACTIVE_EDITORIAL_REWRITE) | Рерайт описания |
| Sitemap: только `status=READY AND publishedAt IS NOT NULL AND isIndexable AND есть EventPageEvent` | — |
| Web-политика canonical/noindex (`resolveEventPageUrlPolicy`) | — |

### 1.4 Что уже реализовано в #175, #162, #179

| PR | Статус | Суть | Что не сделано |
|---|---|---|---|
| #175 `Keep newly imported physical slots out of search indexing` | MERGED 2026-12-21 12:04Z | `Event.seoImportPending` (миграция `20261221143600_physical_event_seo_admission`), при первом импорте TC/Теплоход ставится `true`; DTO/контракт/web-политика: pending-слот → self-canonical + `noindex`, пока не опубликована EventPage; `eventSitemapSlug` возвращает `null` для pending | **миграция не применена на прод-БД** (последняя `20261204120000`), код #175 на активном MSK-дереве отсутствует |
| #162 `P1: Separate EventPage slot SEO disposition from editorial publication` | OPEN, DRAFT (default behavior unchanged) | Черновик механизма разделения SEO-диспозиции слота и редакционной публикации, 21/21 тестов reviewed-slot policy | Не готов: trusted durable previous-state input, runtime/sitemap интеграция, zero-regression снапшот; флагов/пилотов нет |
| #179 `Protect the existing Low Signal slot during its one-card publication pilot` | MERGED 2026-12-21 16:24Z | Разовый обратимый пилот `low-signal-seo-pilot.ts` за флагом `DAIBILET_LOW_SIGNAL_KEEP_LEGACY_SEO=1` (одна пара legacy→stable сохраняет legacy URL в индексе) | Не общий механизм; удаляется после миграции |

### 1.5 Где меняется SEO-статус слота

1. **Первый импорт**: `INSERT "Event" ... "seoImportPending" = true` (`tc-import-catalog.js:571`, `tep-import-fixtures.js:505`). При `ON CONFLICT DO UPDATE` поле **не перезаписывается** → повторный импорт сохраняет ранее выставленное значение.
2. **Runtime DTO**: `seoImportPending` прокидывается в `PublicSessionDto` (`public-catalog-list-item.ts`, `public-catalog.mapper.ts`, `public-event.dto.ts:387`).
3. **Web-политика** (`event-page-url-policy.ts`):
   - `isPendingPhysical = seoImportPending === true && !(eventPageRoute?.published && !isLegacyAlias)`;
   - pending → `canonical = /events/<own slug>`, `noindex = true`;
   - опубликованная EventPage (не legacy-алиас) → `canonical = /events/<stable slug>`, `noindex = false` (если `eventPageRoute.isIndexable`);
   - legacy-слот-алиас (published page есть, запрошен другой slug) → canonical → stable page, `noindex = true`.
4. **Sitemap** (`routes.ts` `eventSitemapSlug`, `sitemap-data.ts:333`): `eventPageIndexableSlug` → он; иначе `eventPagePublishedSlug` или `seoImportPending=true` → `null`; иначе event slug. Плюс отдельная выборка `EventPage` (`status=READY`, `publishedAt≠null`, `isIndexable`, есть события).
5. **Публикация EventPage** таким образом становится единственной индексируемой страницей события; физический слот остаётся noindex (self-canonical) и не конкурирует в поиске.

### 1.6 Первый и повторный импорт TicketsCloud и «Теплохода»

- **TicketsCloud** (`scripts/tc-import-catalog.js`): `INSERT ... "seoImportPending"=true` (строка 571), `ON CONFLICT (id) DO UPDATE` без `seoImportPending`; после импорта `ensureEventPageShells(client, importedEventIds)` (строка 282).
- **Теплоход** (`scripts/tep-import-fixtures.js`): тот же INSERT (строка 505) и тот же вызов `ensureEventPageShells` (строка 287).
- **Повторный импорт**: обновляет title/slug/description/status/price/venue/city/category и сеансы; `seoImportPending` не трогает; EventPage-оболочка переиспользуется (`EventPageEvent` уже есть → `created:false`), новые события получают новую оболочку.
- **Факт прода (22.12.2026)**: колонки `seoImportPending` в прод-БД нет (см. §2.1), поэтому #175-логика на проде пока не действует.


## 2. Реестр накопленных кандидатов и замеры

### 2.1 Прод-состояние (read-only, MSK `psql`, 22.12.2026 ~00:30 UTC)

| Метрика | Значение |
|---|---:|
| EventPage DRAFT | 7381 |
| EventPage READY + isIndexable + publishedAt | 1951 |
| EventPage READY + NOT isIndexable + publishedAt | 1558 |
| EventPageEvent | 59997 |
| EventPageRoute CANDIDATE (`event-page-draft`) | 10391 (+6 `reused-draft-shell`) |
| Event.status | HIDDEN 99091, READY 83204, REVIEW 5990 |
| EventSourceLink: TICKETSCLOUD / TEPLOHOD | 187999 / 286 |
| Применённая миграция (последняя) | `20261204120000_eventpage_seo_status_history` (12.12.2026); `seoImportPending` в БД отсутствует |

### 2.2 Реестр

Файл: `docs/reports/2026/data/eventpage-candidates-2026-12-22.csv.gz` (856 КБ, 7381 строк, CSV с заголовком; читать `gunzip -c ...`). SQL-выгрузки — рядом (`eventpage-candidates-2026-12-22.q3.sql` и др.), полностью read-only.

Колонки: `candidate_id, candidate_slug, event_id, event_slug, source, source_url, external_ids, city, venue, event_status, sessions_future_sellable, desc_len, decision, reasons, recommendation, write_policy, created_utc`.

Исторические ID (`candidate_id` = EventPage.id, `event_id`), слаг-кандидат и существующий публичный слаг события сохранены; `source_url`/`external_ids` — исходные URL/ID провайдера.

### 2.3 Итоги классификации

| Решение | Кандидатов | Доля от 7381 | Доля от не-EXCLUDE (2708) |
|---|---:|---:|---:|
| **PASS** | 2361 | 32.0% | 87.2% |
| **HOLD** | 347 | 4.7% | 12.8% |
| **EXCLUDE** | 4673 | 63.3% | — |

HOLD-причины (у одной страницы может быть несколько): `WEAK_DESCRIPTION` 284, `EVENT_NOT_CONFIRMED` 81, `DUPLICATE_SOURCE_IDENTITY` 12, `MULTI_EVENT_GROUPING_REVIEW` 2.
EXCLUDE-причины: `EVENT_HIDDEN` 3682, `NO_FUTURE_SESSIONS` 413 (+490 orphan без связанного события), `NO_SELLABLE_FUTURE_SESSIONS` 88; `DUPLICATE_OF_INDEXABLE_PAGE` 0.

Рекомендуемые действия: `publish_as_is` 2361; `editorial_rewrite_or_enrich` 252; `editorial_confirm_event` 81; `editorial_dedupe` 12; `editorial_grouping_review` 2; `archive_candidate` 3682; `archive_orphan` 490; `archive_until_new_sessions` 413; `hold_no_sellable_sessions` 88.

По источникам: TICKETSCLOUD PASS 2345 / HOLD 346 / EXCLUDE 4149; TEPLOHOD PASS 16 / HOLD 1 / EXCLUDE 34; без источника (orphan) — 490 EXCLUDE.
Топ городов PASS: Москва 761, Санкт-Петербург 507, Екатеринбург 118, Краснодар 85, Уфа 74, Самара 59, Сочи 44, Казань 40, Нижний Новгород 38, Красноярск 38.

### 2.4 Дубли (как считалось)

- Сигнал дубля — **идентичность источника**: одна и та же пара `(source, externalId)` или `(source, metaExternalId)` у разных EventPage. `externalId`-коллизий нет; `metaExternalId` — 3 группы / 28 DRAFT-страниц (все DRAFT, индексируемых дублей нет) → HOLD `DUPLICATE_SOURCE_IDENTITY` (12 из них дожили до HOLD, остальные исключены раньше).
- Совпадение `(city, venue, lower(title))` — **не** признак дубля: 867 групп / 3835 страниц, это в основном серии одноимённых событий (например, «Зоотеатр» в одном зале). В gate не используется, только как информационный отчёт.
- Мультисобытийные страницы: 412 DRAFT-страниц с `linkedEvents>1`; 408 — один город+площадка (валидная группа), 4 — разные площадки (из них 2 дожили до HOLD `MULTI_EVENT_GROUPING_REVIEW`).

### 2.5 Готовность без рерайта

- **Без рерайта готовы: 2361 из 7381 (32.0%)** — PASS (`publish_as_is`), описание уже содержательное (медиана `desc_len` 759 символов, минимум 120).
- **Требуют редакционного вмешательства: 347 (4.7%)** — HOLD; из них 284 связаны со слабым описанием (кандидат на `rewrite_before_publish`), 81 — событие не подтверждено (REVIEW), 12 — дедупликация по источнику, 2 — группировка.
- У PASS-кандидатов медиана будущих продаваемых сеансов = 1.

### 2.6 Примеры (полный список — в CSV)

| candidate_id | candidate_slug | event_status | decision | reasons |
|---|---|---|---|---|
| `0dda2fa0-ea99-4896-bc5e-856eeda64597` | `anton-i-viktoriya-makarskie-zhivaya-vstrecha-v-millerovo` | READY | PASS | — |
| `5e9bddb5-a770-48cd-addb-9a82a76418ac` | `kancler-gi-maiya-kotovskaya-akustika-tver` | READY | PASS | — |
| `6710a0ba-77cb-420d-a9d5-fc3b9a333fa1` | `ledi-nait-muzhskaya-komediya-tolko-dlya-zhenschin-solnechnogorsk` | READY | HOLD | WEAK_DESCRIPTION |
| `7e9e055b-da16-43b7-b598-51dec02a8a7f` | `stendap-koncert-mediinyh-komikov-sankt-peterburg` | READY | EXCLUDE | NO_SELLABLE_FUTURE_SESSIONS |
| `214bb776-52ce-4909-84ab-720a8a25b9d6` | `millennials-postroi-svoyu-lyubov-moskva` | HIDDEN | EXCLUDE | EVENT_HIDDEN |


## 3. Auto-Publish Gate (спецификация)

Реализация: `apps/backend/src/eventpage-auto-publish-gate.ts` (pure, без побочных эффектов) + `eventpage-auto-publish-gate.test.ts` (13 тестов). К публикации не подключён.

Вход (`EventPageGateInput`): кандидат (id/slug/status), `linkedEvents`, `groupCities`/`groupVenues`, снимок события (`status`, `kind`, `title`, `hasCategory`, `hasSubcategory`, `hasImage`, `city`, `venue`, `descriptionLength` — plain-text, приоритет override > source > short), `sessionsFutureSellable`, `sessionsFuture`, `activeOffers`, `duplicate { groupPages, groupHasIndexablePage }`.

Выход: `decision: PASS | HOLD | EXCLUDE`, `reasons[]` (code/label), `warnings[]`, `publishableAsIs`, `rewrite { mode, required }`, `seo { indexable, canonical }`.

### 3.1 Критерии

| Критерий | Правило | Код | Решение |
|---|---|---|---|
| Связанное событие | есть Event и `linkedEvents>=1` | `NO_LINKED_EVENT` | EXCLUDE |
| Событие подтверждено | `Event.status = READY` | `EVENT_NOT_CONFIRMED` | HOLD |
| Событие не скрыто | `Event.status != HIDDEN` | `EVENT_HIDDEN` | EXCLUDE |
| Название | непустой title | `EMPTY_TITLE` | EXCLUDE |
| Будущие сеансы | `sessionsFutureSellable >= 1` (или `kind=OPEN_DATE` и `activeOffers>=1`) | `NO_FUTURE_SESSIONS` / `NO_SELLABLE_FUTURE_SESSIONS` | EXCLUDE |
| Типизация | `hasCategory` | `MISSING_CATEGORY` | HOLD |
| Город/площадка | непустые city и venue | `MISSING_CITY` / `MISSING_VENUE` | HOLD |
| Содержательное описание | plain-text длина >= 120 (порог readiness `WEAK_DESCRIPTION`) | `WEAK_DESCRIPTION` | HOLD |
| Покупка | `activeOffers >= 1` | `MISSING_PURCHASE_ENTRY` | HOLD |
| Группировка | при `linkedEvents>1` все события одного города и одной площадки | `MULTI_EVENT_GROUPING_REVIEW` | HOLD |
| Дубль EventPage | группа source-identity с индексируемой страницей | `DUPLICATE_OF_INDEXABLE_PAGE` | EXCLUDE |
| Дубль EventPage | группа source-identity > 1 без индексируемой | `DUPLICATE_SOURCE_IDENTITY` | HOLD |
| Подкатегория/изображение | отсутствуют | `MISSING_SUBCATEGORY` / `MISSING_IMAGE` | warning (не блокирует, как medium readiness) |

Canonical/robots: при PASS gate возвращает `seo { indexable: true, canonical: 'self' }`; при HOLD/EXCLUDE — `indexable: false, canonical: 'inherit'` (страница остаётся черновиком, слот не индексируется).

### 3.2 Семантика решений

- **PASS** — кандидат публикуется автоматически как есть (без рерайта): все обязательные критерии выполнены.
- **HOLD** — кандидат остаётся черновиком и попадает в очередь редакции с машиночитаемой причиной; ничего не публикуется до устранения.
- **EXCLUDE** — публикация нецелесообразна (скрыто/завершено/нет продаваемых сеансов/сирота/дубль живой страницы); кандидат архивируется, URL не создаётся.

Страницы не публикуются «ради количества URL»: PASS — только при всех обязательных критериях, включая содержательное описание и будущий продаваемый сеанс.

## 4. Рерайт описания — необязательный режим

| Режим | Когда | Влияние на gate |
|---|---|---|
| `publish_as_is` | PASS: исходное проверенное описание уже содержательное | по умолчанию для PASS, рерайт не требуется |
| `rewrite_before_publish` | добровольный рерайт до публикации; обязателен только при HOLD с `WEAK_DESCRIPTION` | для PASS не требуется; для HOLD `WEAK_DESCRIPTION` — рекомендуемый путь |
| `publish_then_rewrite` | страница публикуется, текст улучшается отдельной задачей | PASS остаётся PASS, рерайт не блокирует |

Требования:
1. Отсутствие рерайта не является причиной HOLD (`resolveEventPageRewriteMode`: для PASS `required=false` при любом запрошенном режиме).
2. Рерайт не меняет фактические данные (даты, сеансы, площадку, город, билетные ссылки) — рерайт применяется только к текстовым полям; факты берутся из источника.
3. Неудачная генерация/проверка рерайта не блокирует публикацию исходной качественной EventPage (HOLD по `WEAK_DESCRIPTION` → публикация не выполняется, но при PASS ошибка рерайта не откатывает публикацию).
4. Обновление текста опубликованной страницы не меняет canonical и robots (они зависят от slug/status/isIndexable, не от текста).
5. Все версии текста сохраняются с возможностью отката — существующая `EventPageRevision` (`version`, `content`, `changeNote`, `createdBy`, `createdAt`), каждый publish/update уже пишет ревизию.
6. Повторный рерайт не создаёт дубль EventPage: рерайт — это update существующей страницы (по её id), не create.

Доли: готовы к публикации без рерайта — **2361 (32.0%)**; требуют редакционного вмешательства — **347 (4.7%)** (см. §2.3, §2.5).


## 5. Безопасная публикация (спецификация, реализация не входит в PR)

Инварианты:
- Все операции идемпотентны и адресуются по `EventPage.id` (не create-by-slug); повторный запуск не создаёт новую страницу и не меняет `updatedAt`, если состояние не менялось.
- Новый физический слот всегда остаётся `noindex` (self-canonical), пока не опубликована EventPage.
- Опубликованная EventPage — единственная индексируемая страница события.
- Публикация EventPage не должна молча менять SEO-статус ранее существовавших URL: legacy/исторические пути остаются доступными, canonical ведёт на stable slug только при `READY + publishedAt + isIndexable`; при снятии индексации canonical/robots меняются только для этой страницы.

| Сценарий | Поведение |
|---|---|
| Автопубликация готовой EventPage | gate PASS → `status=READY` + `publishedAt=now` + `isIndexable=true` + `summary=source description` (publish_as_is), ревизия `auto-publish gate PASS`; повторный запуск — no-op |
| Повторный импорт | upsert событий/сеансов; оболочка/страница не дублируется (`EventPageEvent.eventId` unique); опубликованная страница не сбрасывается и не перепубликуется |
| Повторная обработка кандидата | gate детерминирован; уже PASS-страница не пересоздаётся; при смене решения — только HOLD/EXCLUDE → ничего не меняется для live-страниц |
| Новые сеансы после публикации | публикация не требуется; новые сеансы наследуют страницу; слоты остаются noindex вне published page |
| Исчезновение всех будущих сеансов | страница снимается с индекса (`isIndexable=false`), URL остаётся 200; не удаляется; повторный PASS при появлении сеансов возвращает индексацию (по правилу, как `reconcileActiveRewriteIndexability`) |
| Рерайт/обновление описания | update текста + ревизия; canonical/robots не меняются; откат — из `EventPageRevision` |
| Откат публикации | `status` → DRAFT/снятие `isIndexable` (или восстановление предыдущей ревизии); история ревизий сохраняется; новые URL не создаются |

Запрещено: массовая публикация без отдельного разрешения владельца; автоматическая публикация HOLD-кандидатов; удаление страниц/роутов; смена slug опубликованной страницы без редиректа.

## 6. SEO-регрессионные тесты (матрица «до/после»)

Для каждого сценария (PASS-публикация, повторный импорт, новый сеанс, исчезновение сеансов, рерайт, откат) сравнивать:

| Артефакт | Что проверять |
|---|---|
| HTML | 200, отсутствие ошибок, контент страницы/карточки |
| canonical | не изменился у ранее существовавших URL; у опубликованной — self; у слотов — self |
| robots | опубликованная страница не `noindex`; pending-слот и legacy-алиас — `noindex`; нет случайного `noindex` |
| sitemap | появилась новая индексируемая страница ровно один раз; слоты не добавились; старые URL на месте |
| JSON-LD | структура валидна, факты (название, площадка, даты, цены, билетные ссылки) совпадают с источником |
| внутренние ссылки | ссылки из каталога ведут на стабильный URL опубликованной EventPage |
| билетные ссылки | точные `purchaseUrl`/`widgetUrl` без подмены |
| доступность старых URL | 200/301 как ранее, без новых 404/503 |

Отдельно: запрос с User-Agent Googlebot; коды 200/404/503; проверка отсутствия случайного `noindex` в `meta robots`.

Существующие тесты, на которые опирается матрица: `apps/web/src/lib/event-page-url-policy.test.ts`, `apps/web/src/lib/routes.test.ts`, `apps/web/src/lib/low-signal-seo-pilot.ts` (пилот), `apps/backend/src/event-pages.test.js`.

## 7. План миграции накопленных черновиков

1. **Этап 0 (сейчас, без изменений прода)**: владелец ревьюит этот отчёт, PR с gate-модулем и реестром; CI на PR зелёный.
2. **Этап 1 (dry-run)**: скрипт-оценщик (SQL из §2 + gate) прогоняется на прод-БД read-only, формирует отчёт PASS/HOLD/EXCLUDE и сверяется с этим документом.
3. **Этап 2 (пилот, отдельный GO)**: пакет из 20–50 PASS-кандидатов одного города (предпочтительно не Москва/СПб), публикация через существующие admin endpoints с `changeNote='auto-publish gate PASS (pilot)'`; SEO-матрица §6 до/после; 24 ч наблюдение.
4. **Этап 3 (расширение)**: пакеты по 100–200 PASS (батчи, идемпотентно), HOLD — в редакционную очередь, EXCLUDE — архив (без удаления; статус/пометка).
5. **Этап 4**: включение автоматического прохода по новым кандидатам (после миграции #175-миграции на прод-БД и подтверждения на пилоте), только PASS, с журналом решений gate.
6. **Этап 5**: мониторинг 7/28 дней: индексация, дубли, canonical-ошибки, 404/503.

Ограничения этапов 2–5: отдельное разрешение владельца на каждый этап, production-флаги и таймеры не меняются без GO.

## 8. Ограничения

- Классификация — по прод-БД (read-only) и source-identity дублям; совпадения по названию не считались дублями.
- Слоты считались по `EventSession`/`EventOffer` с фильтром `isActive`, `cancelledAt IS NULL`, `startsAt >= now()-15min`, исключая sale-blocked `sourceStatus`; фильтр совпадает с readiness/`reconcileActiveRewriteIndexability`.
- `seoImportPending` на проде не проверялся как колонка — её нет; поведение pending-слотов на проде сейчас обеспечивается только канонической политикой (см. §1.5).
- Массовая публикация не выполнялась; production/Git base/SEO-флаги/таймеры/URL не менялись.
- Модуль Gate не подключён к runtime; PR — минимальная безопасная основа (pure-модуль + тесты + реестр).

