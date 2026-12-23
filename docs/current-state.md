# Текущее состояние Daibilet

> 24.12.2026: актуальный канбан — 16 открытых PR (15 рабочих + docs #211); 29 старых PR перенесены без merge в 12 тематических Issues #212–#223. Все remote-ветки сохранены. См. [Tasktracker](./Tasktracker.md) и [backlog audit](./reports/2026/pr-backlog-audit-2026-12-24.md). Production не менялся в ходе уборки.


> **Актуальность:** верхние датированные разделы ниже содержат последние
> подтверждённые выпуски и аудиты. Разделы от 2026-07 и более старые внизу —
> исторический checkpoint миграции, а не текущий backlog или инструкция для
> выпуска. Для текущих задач см. [Tasktracker.md](./Tasktracker.md), для
> устойчивой архитектуры — [Project.md](./Project.md).

## Product Registry targeted implementation - 03.12.2026

В отдельной ветке `codex/product-registry-targeted-20261203` реализованы
валидация TC-записей до записи и savepoint-изоляция явно размеченных ошибок
строки внутри общей транзакции. Ошибки PostgreSQL и неизвестные программные
ошибки прерывают sync; rollback восстанавливает `cityIdCache`. Coverage
успешно импортированных ID обязателен и при partial; полный snapshot с
отклонёнными строками записывается как `FAILED` и не деактивирует отсутствующие
записи.

Редакционный hash version 1 сравнивает только нормализованное описание;
неверсионированные исторические approvals считаются v1, поэтому отсутствующие
исторические title/age не создают ложных `NEEDS_REVIEW`. Hash v2 учитывает
эффективные title, description и age limit, исключает цену/расписание и
сохраняется после принятия нового или повторного rewrite. `NEEDS_REVIEW`
включён в редакционную выборку, а stale batch/marker отклоняются.

Реальные PostgreSQL regressions выполнены в disposable databases, а backend/web
проверки и build — на отдельном clone staging. Production DB, URL и SEO не
менялись. Доступная staging выборка содержит 50 EventPage и 8 762 Event, но не
содержит активных rewrite markers или обязательных Harry Potter/Zoo pages.
Hash-contract diff по этой выборке: old/new status counts совпали (48 PENDING,
2 BLOCKED), changed statuses=0, false NEEDS_REVIEW transitions=0; это не
заменяет проверку реального активного rewrite registry. Подробности и итоговые
gates: [PR #84 review](../data/ticketscloud/editorial/reports/pr84-independent-review-2026-12-03.md)
и [Tasktracker](./Tasktracker.md).

## Последние подтверждённые срезы

- **Уборка канбана после аудита 49 PR, 24.12.2026:** база `feat/next-monorepo` @
  `817362b59` (#206 и #207 merged). Закрыты 4 PR с сохранением ссылок и
  комментариев: #171 (`ALREADY_DELIVERED`, #183 `9c916fa49`), #170 (superseded
  #176 + #180/#182), #72 (superseded #133/#163/#184), #185 (файл дословно в #188).
  Живая работа: Ideas P0 (#192 в составе Ideas, отдельно не выкатывать), Lite
  (#208), #209, CityFirst одной интеграционной веткой `integrate/cityfirst-20261223`
  (#186, #187, #188, #195, #196, #197; #193 - под `pointer.json` + `generations`),
  #199/#201 с единым alerting по #202. Отложенный бэклог: 9 PR (#2, #5, #49, #58,
  #147, #148, #152, #155, #178), финконтур и My Day не трогать до стабилизации.
  Остальные старые PR разложены на дефекты (7), устаревшие решения (6) и
  архитектурные инициативы Astra (10); массовых rebase/merge нет. Production не
  менялся. Детали: [аудит PR](./reports/2026/pr-backlog-audit-2026-12-24.md),
  [Tasktracker](./Tasktracker.md).

- **Legacy Public retirement, 06.12.2026:** PR #105 City/Destinations, #106 Event PDP, #107 Venue PDP, #108 Search и #109 Home/Landings squash-merged в `feat/next-monorepo`; #109 SHA `8dffbb0898b16f8e69242aff3c2b1a73262ea220`, CI run `47637748825` 3/3. Последний запланированный маршрутный блок Public Articles в отдельной ветке: typed owners для list/detail routes и social preview, без изменения DTO/SQL semantics; typecheck PASS, полный backend suite 360 passed / 1 skipped на disposable PostgreSQL, целевые route/social tests 10/10. CI/PR ожидаются. После этого остаётся аудит остаточных runtime dependencies `server.js` / `dto.js` и единого typed access layer. Production/staging/deploy не затрагивались. Агент №5 и PR #101/#104 остаются HOLD. Подробности в [аудите](./legacy-public-isolation.md) и [Tasktracker](./Tasktracker.md).
- **Intl formatter cache и завершение текущей forensic-фазы, 05.12.2026:** PR #97 squash-merged в `feat/next-monorepo`, merge SHA `47c4261c8094cec4c3be47bb7df15beacb1454d6`; CI jobs прошли, production deployment workflow не запускался. Общий LRU на 64 записи охватывает три подтверждённых горячих вызова taxonomy/landing; полный backend suite — 330/330. На одинаковых 3 593 mapper rows и фиксированном JS-времени DTO hashes совпали; локально средний RSS mapper снизился 396.2 → 230.4 MiB, CPU 5.10 → 4.15 с, post-GC heap не изменился. PSS в этом повторе не снимался (Windows); ранее полученные Linux PSS данные сохранены отдельно. Исторический пик RSS 2.48 GiB закрыт как текущая forensic-фаза со статусом **ROOT CAUSE UNRESOLVED**. Не считать результат объяснением исторических OOM. До staging acceptance обязательны full worker A/B (включая snapshot serialization/publication) и parity проверки на согласованной staging fixture; production/staging не менялись. Отчёты и sanitized benchmark summaries: [cache PR report](./reports/2026/intl-formatter-cache-pr-2026-12-05.md), [Intl/ICU audit](./reports/2026/intl-icu-memory-investigation-2026-12-05.md), [artifact summaries](./reports/2026/artifacts/intl-formatter-cache-ab-summary.json). Очередь временных каталогов: [cleanup registry](./cleanup-registry.md).
- **Production API SIGKILL/OOM, read-only срез 03.12.2026 05:10 UTC:** после среза 22:12 были четыре healthcheck SIGKILL (00:05, 02:08, 02:46, 04:52 UTC); новых kernel/cgroup OOM не найдено. Последний API restart 04:52:32, в 05:10 `/api/health` вернул 200. За 8 минут после 05:02 API cgroup вырос примерно с 0.44 до 0.98 GB; Node RSS около 965 MiB, но JS heap/external раздельно не измерялись. В 04:51-04:52 шла независимая web deployment операция, временно совпавшая с последним kill; причинность не установлена. Swap занят 2047/2048 MiB, host memory PSI full avg10 достигал 88-90%; staging API держал 1.03 GiB RAM и 1.63 GiB swap с высоким cgroup PSI. Источник API stalls остаётся неизвестным; release readiness **NO GO**. См. [отчёт](./reports/2026/production-api-sigkill-oom-investigation-2026-12-03.md).
- **SEO Infrastructure / Engineering Quality Gate, staging и deploy follow-up 03.12.2026:** Prompt 0 имеет статус **CONDITIONAL GO**. HTML/RSC раздельно проверены; выявлены bypass `/events?_rsc` и cache poisoning мягким fallback города после API outage. Staging API health превысил timeout, snapshot устарел, EventPage editor→ISR→nginx invalidation и browser prefetch pilot не приняты. Последний штатный Deploy MSK web run `47037921949` успешно развернул свежий origin SHA `d42ceb3980ba72ef17c68ef668cc2965c75e414a` (build ID `NduJbz4-HPt0SZSquPLM0`): build, swap, Verify, sitemap warmup, public smoke и delayed observation прошли. Static sitemap warmup занял 28.79 с, cache-speed gate `<5 с` сохранен. Ранее run `47035121584` показал SSH timeout runner→MSK на порту 22; workflow продолжал SSG без API и падал с `ECONNREFUSED :4000`. PR #88 сделал API tunnel preflight обязательным; при том deploy preflight и весь pipeline прошли. DTO и production nginx не менялись; API stability/OOM RCA остается отдельной задачей. См. [runtime-отчёт](./reports/2026/seo-rsc-ssr-cache-audit-2026-12-03.md) и [Tasktracker](./Tasktracker.md).

- **PR #81 и production-релиз, 02.12.2026:** PR смержен в `14e8f1d9b0065af0128330220fd0a342e70d82a2` после зелёного CI `46941553629`. Штатный web workflow `46947867956` выполнил swap на MSK и активировал Build ID `CYazbTPXjsKJ4U2_9LY8G`; однако завершился с ошибкой на smoke/послерелизных gate-проверках. Public smoke сообщил о проверке cache TTFB `999s` для `/sitemaps/static.xml`; post-deploy crawler smoke получил HTTP 200, но провалил проверки HTML-содержимого главной, `/events`, регионального FAQ и списков площадок/локаций. В отдельном окне crawler health за 19:06–20:06 UTC записал 3 Googlebot 500 и 0 ошибок ссылок.
  - Nginx и Next.js связывают три Googlebot 500 (`/venues/karaoke-holl-solo`, `/venues/yunion`, `/locations/kuzbasskii-avtodrom`, 19:40–19:58 UTC) с `ConnectTimeoutError` к API `127.0.0.1:4000` после 10 секунд. За то же окно access log содержит 3/141 Googlebot 5xx (2,1%), 0/54 YandexBot 5xx и 13/81 Bingbot 5xx; это User-Agent выборка, Googlebot IP из трёх alert-запросов разрешились в `googlebot.com`. Синтетическая повторная проверка этих трёх URL с Googlebot User-Agent после восстановления API получила 404 на каждом; повторных 5xx при этой проверке не было, но сами URL требуют отдельной классификации. Позже, в 20:04:31 UTC, systemd зафиксировал OOM-kill API и перезапустил его (restart counter 1 → 2). Сейчас API и публичные SSR-маршруты отвечают 200; web restarts 0, API restarts после OOM не добавлялись.
  - Найдена несогласованность установки: healthcheck-скрипт PR #81 уже находился в `/opt/daibilet`, но `/etc/cron.d/daibilet-tasks` сохранял внешний `flock` на тот же lock-файл, который берёт сам скрипт. Поэтому каждая минутная проверка завершалась `SKIP: another API healthcheck instance is running`. Cron-файл установлен из merged SHA; его hash совпадает с Git, права `root:root 644`, daemon `cron` active. Изменение внутреннего healthcheck lock подтверждает последовательные cron ticks в 20:10–20:16 UTC; после установки пропусков и рестартов нет, liveness 200.
  - Последний автоматический успешный DTO rebuild завершился в 20:15:08 UTC: snapshot v3, 3 877 карточек, 31 017 представленных Event, 32 936 слотов, 24 799 260 байт, SHA-256 `470698bf6988df73ded76c710f7d0dc6b8ca3747e8b7a0d6845949cfafd6f385`. Issue #76 остаётся открытым: readiness/холодный старт и причины API timeouts/OOM требуют отдельной работы. Откат web не выполнялся: приложение сейчас отвечает штатно, а открытые проблемы не получили доказанной связи с изменениями PR #81. Релиз считать **развёрнутым, но не прошедшим полный post-deploy acceptance**.
- **Preflight & Engineering Quality Gate:** staging на момент приёмки использовал DTO snapshot v2 и только 8 сеансов; production — v3 и 3 879 карточек / 32 942 представленных слота. Такой staging-каталог не репрезентативен для проверки нового контракта и нагрузки. В production также сохранялся локальный drift: `deploy/msk-web` меняет `.next`, но не синхронизирует весь Git worktree и `/etc/cron.d`; поэтому локальные изменения переживают релизы, а OS-level cron требует отдельной установки. Все изменённые/untracked файлы перед этим выпуском сохранены и классифицированы в root-only архиве `/var/backups/daibilet/production-drift/20261202T191000Z`. Эти пробелы перенесены в актуальный backlog Tasktracker; pipeline/refactor в этой задаче не выполнялся.
- **Тематические лендинги, production на 29.11.2026:** релиз `e58546ead`
  включает `/novyj-god`, `/kontserty` и `/detyam-i-semyam`. В динамической
  `landings-v2.xml` опубликовано 68 URL: все 68 проверены на HTTP 200,
  self-canonical, `index, follow`, Title, H1 и SSR-карточки; пересечений с
  legacy `landings.xml` нет. Подробности: [отчёт релиза](./reports/2026/thematic-landings-release-2026-11-29.md).
- **DTO-каталог, production на 29.11.2026:** инструментирование выпущено
  (`e4ffc6e94`). За 13 попыток: 9 полностью успешны, 3 timeout до публикации,
  1 timeout после публикации (`attempt_result=ok`, wrapper `124`). Один запуск
  без maintenance прошёл за 37,7 с с sampled peak RSS 2,28 ГБ; предыдущий
  успешный запуск совпал с maintenance на 1 с и занял 38,4 с. Это не доказывает
  влияния/отсутствия влияния maintenance; live cgroup-счётчики отдельного
  запуска без maintenance не сняты. В локальной ветке CLI теперь вызывает
  `disconnectPrisma()` через `finally`; целевые тесты и backend typecheck прошли.
  Production не менялся. Причина 91-секундного хвоста пока не доказана. См. [отчёт DTO
  stability](./reports/2026/catalog-dto-rebuild-stability-2026-11-29.md).
- **Медиа событий, read-only аудит 29.11.2026:** `EventSession` не хранит
  обложки по каждой строке; event assets занимают около 236 MiB, точных SHA-256
  дублей нет. 283 файла без найденных текущих ссылок оставлены на месте; три
  DB-ссылки ведут к отсутствующим generated-файлам в `HIDDEN`/`CANDIDATE`
  сущностях. См. [аудит обложек](./reports/2026/event-image-storage-audit-2026-11-29.md).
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
- Новые тематические URL отправлены в публичный sitemap, но запрос на
  переобход в Search Console и Яндекс Вебмастер не подтверждён — [релизный
  отчёт](./reports/2026/thematic-landings-release-2026-11-29.md).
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
