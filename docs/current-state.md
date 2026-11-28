# Текущее состояние Daibilet

> **Актуальность:** верхние датированные разделы ниже содержат последние
> подтверждённые выпуски и аудиты. Разделы от 2026-07 и более старые внизу —
> исторический checkpoint миграции, а не текущий backlog или инструкция для
> выпуска. Для текущих задач см. [Tasktracker.md](./Tasktracker.md), для
> устойчивой архитектуры — [Project.md](./Project.md).

## Последние подтверждённые срезы

## Быстрая SEO-проверка после нового live-среза - 29.11.2026

Read-only проверка публичного API/HTML и sitemap (28.11 21:22-21:24 UTC; 29.11 MSK). Прямое сравнение нормализованных множеств исходного audit snapshot 28.11 11:24 UTC подтверждает: из 4 692 indexable self-canonical URL 528 отсутствовали в sitemap того же snapshot, пересечение составляло 4 164. Новый live sitemap snapshot содержит 4 024 URL против 4 168 в предыдущем snapshot 28.11 11:24 UTC; изменение -144, причины в этой ограниченной проверке не разбирались. Четыре ранее отмеченных `noindex` URL в sitemap теперь все отвечают 200/self-canonical, API сообщает `ENDED` и `purchaseReady=false`, и все четыре отсутствуют в sitemap. Из восьми ранее отмеченных rewrite-карточек API сейчас подтверждает `AVAILABLE/purchaseReady=true` у пяти; две завершены и закрыты `noindex`, одна имеет `NO_UPCOMING/purchaseReady=false`, но остаётся `index` и в sitemap - требуется отдельное решение после проверки sync watermark. `venues.xml` восстановился: HTTP 200, 293 532 байта. Четыре конфликта группировки не разрешены; текущая sitemap содержит оба URL пары 0/2, а по трём другим парам по одному URL; повторная API-проверка части групп получила HTTP 429, поэтому нужна осторожная повторная сверка позже. Production не менялся.

## SEO-аудит публичных Event URL - 28.11.2026

Read-only live-аудит охватил 4 168 уникальных URL свежей sitemap событий, 551 старый canonical из предыдущего аудита и 15 адресов из недавнего diff sitemap; всего 4 709 уникальных адресов в scoped event inventory. В нём 4 692 уникальных индексируемых canonical URL: 4 164 в текущей sitemap, 528 self-canonical вне неё; 4 noindex URL остаются в sitemap, один canonical конфликт. Из старой группы 551 URL: 515 indexable отсутствуют в текущей sitemap, 24 теперь включены, 11 noindex, 1 canonical conflict. Между snapshot за 50 минут 14 URL добавились и 15 сняты; у 4 групп API подтвердил пересечение старых/новых Event ID внутри groupEventIds. Фактическая индексация Google/Яндекс `NOT_CHECKED`. Полный сайт-wide crawl не завершён: venues sitemap ответил 503, поэтому источники ссылок вне каталога событий требуют отдельной проверки. См. [итоговый отчёт](./reports/2026/seo-indexation-report.md), [матрицу URL](./reports/2026/seo-existing-urls-audit.csv) и [backlog](./reports/2026/seo-priority-backlog.md). Production не изменялся.

Редакционный DB-срез на 28.11 11:31 UTC: 7 992 EventPage, 2 012 активных рерайтов; 1 433 редакционный Index + rewrite, 579 редакционный Noindex + rewrite, без рерайта: 0 Index и 5 980 Noindex. Это статус EventPage, не live robots.
## SEO-пилот EventPage без рерайта - live canonical-аудит, 27.11.2026

На read-only срезе production 3 190 кандидатов проверены по публичному HTML: у всех HTTP 200, `noindex, follow`, canonical на старый Event URL; HTML canonical совпал с публичным API. По 3 189 старым URL runtime/API подтверждают доступный индексируемый canonical, одна страница имеет неоднозначную публичную группировку. В проверенном sitemap старый canonical есть у 2 639; ещё 551 отсутствует в sitemap, но отсутствие в карте не равно `noindex`. Потенциал новых canonical без URL-миграции: 0; контрольную группу 100 сформировать нельзя. Фактическое присутствие в поисковых системах не проверялось. Production не изменялся. Полная матрица и отдельная карта возможной миграции: [отчёт 27.11](./reports/2026/seo-no-rewrite-canonical-audit-2026-11-27.md).

## Спецификация SEO-мониторинга EventPage - 28.11.2026

Спецификация дашборда остаётся пятым артефактом SEO-аудита и обновлена текущим live DB-срезом: [спецификация](./reports/2026/seo-admin-dashboard-spec.md). Пять артефактов подготовлены; runtime, админка, API и schema не менялись. Реализацию дашборда и production rollout согласовать и планировать отдельно. История активаций 7/30 дней по-прежнему не входит в v1.

- **Production, 25.11.2026:** новогодний мультилендинг выпущен; 19/19 URL
  проверены на HTTP 200, canonical, robots, метаданные и серверные карточки.
  Переобход поисковиками отдельно не подтверждён. Отчёт ниже.
- **Events V2:** два документа от 25.11 описывают разные срезы. Аудит исходного
  состояния сделан на базе `3996e111`; реализационный smoke относился к
  отдельной ветке `codex/events-v2-implementation-20261125` от базы `0c6e5d71e`.
  Он подтверждает локальную вертикаль Event + AdmissionProduct, но не staging
  или live. Основной [аудит](./events-v2-audit-2026-11-25.md); реализационный
  план хранится в scratch-копии.
- **Finance:** основной репозиторий описывает границу каталога и finance;
  выпуск финконтура и ЛК ведётся в отдельной finance-ветке. Статус её реализации
  сверять с этой веткой и синхронизировать сюда после интеграции.

### Подтверждённые открытые пункты

- Events V2: завершить staging smoke, mobile review и проверить полноту общей
  выдачи при объёме выше лимита finance projection — [аудит](./events-v2-audit-2026-11-25.md).
- Тематические посадки: завершить live URL-за-URL сверку матрицы sitemap,
  robots, canonical и indexability — [аудит от 18.11](./reports/2026/landing-url-architecture-and-audit-2026-11-18.md).
- Новогодний sitemap: отправка URL на переобход в Search Console и Яндекс
  Вебмастер не подтверждена — [production-отчёт](./new-year-landing-seo-and-performance-2026-11-25.md).
- Ноябрьские URL/PDP решения: часть подтверждена кодом и тестами, но staging
  и безопасные redirect-сценарии не везде закрыты; статусы сведены в
  [decision-log.md](./decision-log.md) и профильные отчёты.

Исторические отчёты ниже сохранены для трассировки. Их старые статусы «открыто»
не считать текущими без повторной проверки.

## Новогодний мультилендинг - SEO и производительность, 25.11.2026

Выпуск `a9bf3c2d5` задеплоен на MSK через [Deploy MSK web #45597350223](https://github.com/Twisterrrrr/daibilet/actions/runs/45597350223). После деплоя проверены 19/19 URL в `landings-v2.xml`: HTTP 200, self-canonical, `index, follow`, Title/description/H1 и карточки в серверном HTML. Для национальной страницы 461 программа в каталоге округляются в meta как «более 400 программ». Компактный индекс: 89 720 байт gzip, API 157 мс; production HTML 19 URL: медиана 863 мс, p95 1 194 мс. Typecheck и 391 веб-тест прошли. Подробные результаты и ограничения замеров: [отчёт](./new-year-landing-seo-and-performance-2026-11-25.md). Отправку переобхода в Search Console/Яндекс Вебмастер отдельно не подтвердили.

## EventPage rollout - 03.11.2026

Production contains 2,166 private EventPage drafts with direct links to 2,167
Event IDs (1,558 SINGLE pages and 608 RECURRING pages; one North Venice page
links two event records). All are noindex and have no canonical or publication
timestamp. Code SHA `8ba1bc930` passed full CI and isolated staging smoke, but is
not yet enabled in production. The staging catalog is smaller/staler than prod;
do not use a production-only EventID slug there as a route parity check.
Production deployment must preserve the dirty `/opt/daibilet` worktree; the
standard web workflow uses `git reset --hard` and is therefore not safe for that
worktree. Full status and remaining gates: [EventPage rollout report](./eventpage-rollout-status-2026-11-03.md).

## EventPage и карточка события - 27.10.2026

Коммит `d641b54e3` выложен на каталог MSK. Additive-миграция применена.
Вкладка «Подробности» в карточке события поддерживает EventPage-черновик,
редакционные блоки H3, предпросмотр, версии и явную публикацию текста на
текущем URL. Публичный runtime показывает только EventPage со статусом `READY`
и `publishedAt`; до публикации действует прежний fallback. URL, canonical,
robots и sitemap не менялись. Вкладка «Продажи» фильтрует заказы по Event ID,
читая каталог и финансовый контур раздельно.

Новый одиночный EventPage-черновик получает slug без кода билетной системы и с
суффиксом slug города (если его ещё нет). При совпадении в том же городе
выделяется первый свободный `-2`, `-3` и т. д. Многогородская страница не
получает суффикс города. Это внутренние адреса черновиков, не публичные URL.
В dry-run среза sitemap от 27.10: из 4 250 сопоставленных Event с активными
сеансами и офферами 89 групп (222 Event ID) остаются с совпадающими
кандидатами «без кода + город». Полный список —
[CSV для ручного разбора](./eventpage-slug-collision-review-2026-10-27.csv).
Совпадение slug не объединяет события; связи и публичные маршруты меняются
только по проверенной карте.

Контентный staging содержит 27 одиночных записей. Read-only проверка публичного
API: 20 точных Event ID доступны, 1 вернул 404, 6 ответов ограничены HTTP 429 и
нуждаются в повторной проверке. Четыре записи имеют статус `review_required`.
Черновики не создавались и тексты в API не записывались; публикация и SEO-
изменения не выполнялись. Подробности: [EventPage foundation](./event-page-foundation-2026-10-27.md)
и [карта URL](./event-pdp-url-map-current-2026-10-27.csv).

Остаток SEO-аудита: production crawler-smoke обнаружил 404 для прошедшего
URL события, которое ещё попало в sitemap. Нужно сверить такие URL с Search
Console/Вебмастером и каталогом, затем назначить постоянный 301/308 только при
точном соответствии целевой странице. URL без аналога нельзя массово
перенаправлять; до завершения карты canonical, sitemap и редиректы не меняем.
Прошедшие события ради устранения 404 не восстанавливаем.

## Places - выпуск 15.10.2026

На MSK выпущена модель родительского типа и подтипа Places, обновлены `/places` и бейджи PDP. Применены 1 383 уверенно классифицированные импортированные Venue; 112 строк редакционного Excel связаны с существующими Venue, 784 созданы скрытыми. 701 строка остаётся на сверке; новые PDP с непроверенными изображениями не публиковались. Детали, smoke, ограничения и инструкция Cline: [отчёт о выпуске](./reports/2026/places-release-2026-10-15.md) и [handoff Places](./places-taxonomy-cline-handoff-2026-10.md).

## Проверенный выпуск 08.10.2026

R12 выпущен на финансовый sandbox `.159` (`7f756a58a`); R13 и три коммита
Cline выпущены на каталог MSK (`c18b97259`). CI и web deploy успешны,
timer писем активен. Проверки и отдельные открытые критерии Stage 0:
[отчёт R12/R13](./reports/2026/stage0-r12-r13-release-2026-10-08.md).

Снимки ниже относятся к указанным в них историческим датам.

**Обновлено:** 2026-08-07  
**Ветка:** `feat/next-monorepo`  
**Prod live (DNS):** `201.24.125.184` (МСК `msk-1-vm-5a5i`) · Next `:3001` · API `:4000` · PG Docker `:5437` · TLS nginx · **catalog truth**  
**Роли:** `.184` battle catalog (+ **единственный web build**) · `.159` battle finance · [spb-finance-host.md](./spb-finance-host.md)  
**Web deploy canon:** MSK-only - `BRANCH=feat/next-monorepo ./deploy/scripts/deploy-prod-next.sh` на `daibilet-msk` (или CI Deploy MSK web)  
**Catalog ↔ finance projection:** [catalog-finance-projection.md](./catalog-finance-projection.md) · P0 PurchaseProjection · P1 public read client · P2 venue/city UI · no wide internal sales until P0  
**СПб 4 ГБ Intelligent Hoopoe (`213.171.7.16`):** **труп** - снят из inventory (MIG.9.7 ✅); wipe VM в Timeweb = owner  
**СПб 8 ГБ:** `85.193.80.159` Diligent Polydeuces - primary finance/checkout/supplier

> Детальные чеклисты: [Tasktracker.md](./Tasktracker.md)  
> Эталонные slug виджетов: [widget-etalon-slugs.md](./widget-etalon-slugs.md)

---

## Инфра-снимок перед переездом СПб → МСК (2026-07-29) - historical

| | СПб prod (тогда) | МСК цель |
|--|----------|----------|
| IP | `213.171.7.16` (ныне труп) | `201.24.125.184` (бывш. `81.19.135.200` снят - TCP22 filtered) |
| SSH | `daibilet_staging_key` (legacy) | `daibilet_msk80_key` / alias `daibilet-msk` |
| Git `/opt/daibilet` | `618fdd6` | `8588ccf` (отстаёт) |
| RAM / disk | 3.8 Gi / 49G ~55% | 7.8 Gi / 77G ~8% |
| web + api + nginx | ✅ | ✅ |
| Postgres `:5437` | ✅ Docker healthy | ❌ нет контейнера |
| TLS `:443` | ✅ | ❌ нет certbot/letsencrypt |
| `https://daibilet.ru` | ✅ 200 (DNS сюда) | не в DNS |
| API `/api/public/stats` local | OK | 500 (нет БД) |

**Готовность к DNS-cutover (на дату снимка):** нет. Нужны PG+restore, pull HEAD, TLS, nginx parity, smoke - см. чеклист в migration-doc. **Cutover выполнен 2026-07-30; `.16` retired.**

---

## Сводка по этапам

| Этап | Фокус | Прогресс | Блокер закрытия |
|------|--------|----------|-----------------|
| **0** | Post-cutover hardening: smoke, widgets, admin, backfill | **✅** | Browser + Admin smoke ✅ 2026-07-22; TEP orders ⏸ (нет API у партнёра) |
| **1** | Public parity: поиск, breadcrumbs, city FAQ/SEO | **~90%** 🔄 | about/crumbs/multi ✅; 1.3.7 editorial ongoing |
| **2** | SEO foundation: sitemap + SSR JSON-LD | **~90%** 🔄 | venue LD ✅; Rich Results smoke ⏳ |
| **3+** | F5 dto retire, Phase G finance (СПб host) | ⏳ | F5.0 map ✅; runtime после E5 |

**Легенда статусов:** ✅ done · 🔄 in progress · ⏳ todo · 🚫 blocked · ⚠️ deferred

---

## Prod сейчас (2026-07-14)

| Компонент | Статус | Примечание |
|-----------|--------|------------|
| nginx → Next public | ✅ | cutover 2026-07-10 |
| `www` → apex 301 | ✅ | nginx patch 2026-07-14 + Next middleware |
| Admin list pagination (cities/landings/…) | ✅ | page envelopes + UI pager |
| Compact dashboard metrics | ✅ | grouped catalog = public stats |
| Catalog lean DTO / no list widgets | ✅ | hydrate page-only |
| City/landing SSR trim (≤48 lean) | ✅ | |
| Teplohod account checkout fallback | ✅ | не teplohod.info/event 404 |
| `/api/public/stats` warm after sync | ✅ | + key cities/landings revalidate |
| Backend/admin/web typecheck | ✅ | |
| `pnpm deploy:preflight` | ✅ | |

| Мультисобытие `mergeGroupKey` | ✅ | schema+DTO+admin+HP scripts; в tip lineage |

### Production-green gate (Codex audit 4d0fc7e → fix)

| Check | Статус |
|-------|--------|
| `pnpm --filter @daibilet/backend typecheck` | ✅ |
| `pnpm --filter @tours/admin build` | ✅ |
| `pnpm --filter @daibilet/web typecheck` | ✅ |
| `pnpm --filter @daibilet/web build` | ✅ (без БД: empty fallbacks на home/cities/venues) |
| Prisma validate + generate | ✅ |
| `/api/public/stats`, `/destinations` | ✅ |
| `/robots.txt`, `/sitemap.xml` | ✅ |
| `pnpm deploy:preflight` | ✅ новый скрипт |

**Deploy (MSK-only, 2026-08-01):**

```bash
# preflight (на MSK с DATABASE_URL)
pnpm deploy:preflight

# prod Next на том же хосте (stop web → build → start)
BRANCH=feat/next-monorepo ./deploy/scripts/deploy-prod-next.sh
# heap default 5120Mi (`apps/web/scripts/next-build.mjs` + NODE_OPTIONS).
# Не билдить с чужого хоста - только MSK / CI.

# smoke
PUBLIC_BASE=https://daibilet.ru API_BASE=http://127.0.0.1:4000 WEB_BASE=http://127.0.0.1:3001 \
  bash scripts/launch-prod-smoke-next.sh

# widgets API (авто)
npm run check:widgets -- --base https://daibilet.ru
```

---

## Исторический checkpoint миграции — 2026-07 (не актуальный backlog)

Следующие этапы, таблицы статусов и next steps перенесены без удаления из
старого checkpoint. Они фиксируют состояние миграции на июль 2026 года и не
должны использоваться как текущая приёмка или план работ.

### Этап 0 — что осталось закрыть на дату checkpoint

### Browser smoke (4 slug из [widget-etalon-slugs.md](./widget-etalon-slugs.md))

| Slug | Провайдер | API `check:widgets` | Browser «Купить» |
|------|-----------|---------------------|------------------|
| `tc-6a266b49465e94f72b4ef8f6-interaktivnaya-vystavka-nyuton-park` | TC | ✅ 2026-07-13 | ✅ 2026-07-22 |
| `tc-6a3582f0bbd948da83dece6e-kombo-kvest` | TC | ✅ 2026-07-13 | ✅ 2026-07-22 |
| `progulka-ot-prichala-kitai-gorod-do-prichala-kievskii-826` | Teplohod | ✅ 2026-07-13 | ✅ 2026-07-22 |
| `centralnaya-krugovaya-rechnaya-progulka-ot-parka-zaryade-ves-centr-za-chas-683` | Teplohod | ✅ 2026-07-13 | ✅ 2026-07-22 |

**Критерий OK:** hard refresh → «Купить» → модал TC / iframe Teplohod без console error.  
**Закрыто 2026-07-22** (ручное подтверждение на prod).

### Admin smoke (`http://127.0.0.1:4000` + static admin)

| Проверка | Статус |
|----------|--------|
| Basic auth / realm login | ✅ 2026-07-22 |
| Sources: TC + Teplohod status visible | ✅ 2026-07-22 |
| Events: список + override save | ✅ |
| Orders: реальные ExternalOrder, не mock | ✅ TC; TEP ⏸ |
| Sync trigger / last sync timestamp | ✅ 2026-07-22 |
| Тестовая покупка → ExternalOrder | ✅ 2026-07-22 |

**Закрыто 2026-07-22** (ручное подтверждение на prod).

### `tc:sync` backfill prod

| Вариант | Статус | Условие |
|---------|--------|---------|
| **A.** Запустить `npm run tc:sync` на prod с token | ✅ 2026-07-13 | 17356 events, 17082 widgetUrl |
| **B.** Осознанный defer | ✅ 2026-07-13 | до sync; см. [decision-log.md](./decision-log.md) |

---

### Этап 1 — gaps на дату checkpoint (исторический)

| Задача | Статус | Где |
|--------|--------|-----|
| **HeaderSearch** в шапке Next | ✅ | `HeaderSearch.client.tsx` + `/api/public/search` |
| **Event breadcrumbs** | ⏳ | `/events` ✅; `/events/[slug]` ⏳ |
| **Event JSON-LD** (`Event`, `Offer`, `BreadcrumbList`) SSR | ✅ | `structured-data.ts` + event RSC |
| **City FAQ + SEO text** SSR | ✅ | FAQ + SEO text на indexable cities |
| **City JSON-LD** (`FAQPage`, `BreadcrumbList`) SSR | ✅ | RSC + thin → без FAQPage |
| `/about` | ⏳ | route отсутствует в `apps/web` |

**Уже есть:** `generateMetadata` event/city, catalog breadcrumbs, `/help` + FAQ JSON-LD, landings JSON-LD (client).

---

### Этап 2 — старт на дату checkpoint (исторический)

| Задача | Статус | Примечание |
|--------|--------|------------|
| `app/robots.ts` | ✅ | Allow `/`, Sitemap → index; Googlebot/Yandex allow |
| `app/sitemap.xml` index | ✅ | → `/sitemaps/{static,events,cities,venues,landings,blog}.xml` |
| sitemap events / cities / venues / landings / blog | ✅ | chunked urlsets; cities/venues без thin |
| SSR JSON-LD event page | ✅ | `<script type="application/ld+json">` в RSC |
| SSR JSON-LD city page | ✅ | FAQPage + BreadcrumbList; thin → noindex |
| canonical / www policy audit | ⏳ | nginx + metadata cross-check |

Очередность: [spbboats-next-prisma-extraction.md § Step A](./spbboats-next-prisma-extraction.md).

---

## Архитектура (кратко)

```
apps/web     — Next 15 SSR/ISR (:3001 prod)
apps/backend — server.js + dto.js sync/admin (:4000)
apps/admin   — Vite SPA (static)
packages/db  — Prisma
```

Read path: `@daibilet/backend/public-read` → `public-*.dto.ts` (+ частично dto.js).

---

### Next steps на дату checkpoint (исторический список)

1. **Этап 0 smoke:** ✅ browser 0.2 + admin 0.3 (2026-07-22). Дальше — gaps этапа 1 / L.3 TC nightly sync.
2. **Этап 1:** event/city breadcrumbs + JSON-LD SSR (один PR).
3. **Deploy:** `pnpm deploy:preflight` + выкат HeaderSearch / multievent.

---

## Связанные документы

- [Tasktracker.md](./Tasktracker.md) — чеклисты с ✅/🔄/⏳/🚫/⚠️
- [Project.md](./Project.md) — архитектура F1–F5
- [phases/phase-f3-cutover-checklist.md](./phases/phase-f3-cutover-checklist.md)
- [seo-public-mvp.md](./seo-public-mvp.md)
- [launch-qa-and-deploy.md](./operations/launch-qa-and-deploy.md)
