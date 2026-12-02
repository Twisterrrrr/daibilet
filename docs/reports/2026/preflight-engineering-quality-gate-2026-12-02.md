# Preflight & Engineering Quality Gate - 02.12.2026

## Резюме

Аудит выполнен для `feat/next-monorepo` на SHA `46cec4c799d743368a3e648395e064025fff4121` (merge PR #82) в отдельном валидном worktree. Production/staging БД читались только read-only SQL; HTTP GET мог прогреть кеши. Деплой, сервисные рестарты и data writes не выполнялись. Семь untracked SEO audit файлов исходного worktree не менялись и не удалялись.

**Кодовый CI baseline зелёный:** GitHub Actions CI run [46962682091](https://github.com/Twisterrrrr/daibilet/actions/runs/46962682091), обе jobs success: Prisma validate/generate/deploy на ephemeral PostgreSQL, backend typecheck/tests, web test allowlist, web typecheck, Next web build, admin build, syntax checks deploy/import scripts. Preflight не добавлял и не запускал повторный тестовый набор локально.

**Production read-only baseline снят 02.12.2026 около 21:04 UTC** по единой БД и срезу `now()`; staging snapshot не обновлялся. Staging заведомо не data parity: snapshot v2 от 13.11 содержит 4 482 DTO groups, 7 695 represented Events и 30 235 represented sessions, тогда как его собственная БД содержит 3 908 Events, 5 EventPages, 547 EventSessions, 1 655 EventOffers и 0 AdmissionProducts. Вызов staging API до ухудшения health вернул `total=4361`; последующие staging health/catalog запросы timed out, а sample PDP consistency проверить не удалось. Snapshot rebuild пропущен как небезопасный на общем хосте и недостаточно представительной staging-БД.

Production API в ходе инцидента автоматически восстановился. Kernel подтвердил отдельный OOM API в 20:04:31 UTC; три более поздних выхода в 20:51:27, 20:56:28 и 21:02:28 UTC systemd пометил как клиентские SIGKILL, не OOM. Источник этих сигналов не установлен. Никаких deploy, restart, migration, sync, staging rebuild или production rebuild этот preflight не инициировал. Операционный контекст, риски и прежние readiness-наблюдения остаются в [current-state.md](../../current-state.md) и [Tasktracker.md](../../Tasktracker.md).

## Метод и ограничения среды

- В среду был внедрён ошибочный `GIT_DIR=D:\coding\daiblet\.git`. Git команды работали после удаления только `GIT_DIR`/`GIT_WORK_TREE` из текущего PowerShell-процесса; глобальные настройки не менялись.
- Создан валидный отдельный worktree `D:\coding\_scratch\2026-12-02\prompt0-preflight`; Git root и worktree registration подтверждены. После `git fetch origin feat/next-monorepo` локальный HEAD, `origin/feat/next-monorepo` и staging checkout совпали на `46cec4c799d743368a3e648395e064025fff4121`.
- В source worktree не вносились изменения. Семь исходных untracked SEO-файлов не открывались для записи, не перемещались и не удалялись. В staging checkout обнаружены существовавшие локальные `M scripts/audit-venue-image-quality.json`, `.staging-access` и две `.next.*` директории; они не тронуты.
- Branch protection API вернул 403 `Resource not accessible by integration`; наличие обязательных checks перед merge не подтверждено. Не изменять settings без владельца/админ-доступа.

## Результаты CI и merge gate

В `.github/workflows/ci.yml` CI запускается на `pull_request` и `push` для основных веток. `validate-build-test` включает backend/web/DB проверки и сборки; `buyer-ticket-mail-db-test` запускает отдельный PostgreSQL DB-тест. Run `46962682091` зелёный на baseline SHA.

Web тесты в CI ограничены allowlist `apps/web/scripts/ci-test-files.txt`; её комментарий оценивает примерно 30 hub/content тестов как требующих обновления. Это подтверждённый пробел полноты, не доказательство дефектов production. В самом workflow комментарии о `ignoreBuildErrors` и неблокирующем web typecheck устарели относительно baseline правил проекта (0 ошибок, флаг снят), хотя команда `pnpm web:typecheck` фактически запускается и её job зелёный. Required-check policy не удалось проверить из-за 403; считать зелёный run эквивалентом защиты merge нельзя.

Последний release run [46947867956](https://github.com/Twisterrrrr/daibilet/actions/runs/46947867956) активировал artifact на MSK после успешного build и swap, но завершился failure: public smoke и post-deploy observation не прошли; шаг Verify был skipped. Поэтому это deployed release без полного post-deploy acceptance, а не подтверждённо неудачный build.

## Baseline каталога и достоверность счёта

| Метрика | Baseline на заданном SHA | Доказательство / ограничение |
|---|---:|---|
| `Event` | 178 220 | Production PostgreSQL, `BEGIN READ ONLY`; полный `COUNT(*)`, 02.12.2026 21:04:43 UTC. |
| `EventPage` | 8 528 | Полный `COUNT(*)`, та же read-only транзакция. По status/indexability: DRAFT/non-indexable 6 515; READY/non-indexable 715; READY/indexable 1 298. |
| `AdmissionProduct` | 0 | Полный `COUNT(*)`; в production на момент среза сущности отсутствуют. |
| `EventSession` | 179 944 | 57 044 с `startsAt >= now()`, 122 900 с `startsAt < now()`; категории взаимно исключаются и покрывают таблицу на время запроса. |
| Активные слоты для публичного каталога | 32 954 | Текущий `ACTIVE_SESSION_SQL` из `apps/backend/src/catalog-availability.ts`: не отключён, не cancelled, sourceStatus не заблокирован и начинается не раньше чем за 15 минут либо сейчас идёт менее 36 часов. Это не подтверждение наличия свободных мест. |
| `EventOffer` | 473 387 | Полный count, включая неактивные предложения; active-only count в этом срезе не снимался. |
| `EventPageEvent` | 44 385 | Уникальны `eventId`; связаны 44 385 Events с 8 135 EventPages. 393 страницы не имеют связанного Event. Отсутствие связи у остальных Events не классифицировалось как дефект, поскольку не каждый каталоговый Event обязан иметь редакционный PDP. |
| Активные рерайты | 2 012 EventPages; 20 303 связанных Event | Определение узкое и воспроизводимое: `EventPage.content.activeEditorialText.status = ACTIVE_EDITORIAL_REWRITE`, с подсчётом Event по `EventPageEvent`. 157 917 Events не связаны с таким активным рерайтом; EventOverride/ручные изменения отдельно в эту метрику не включены. |
| SEO намерение EventPage | 1 002 страниц с `canonicalPath`; из них 689 READY/indexable | DB status/indexability/canonical сгруппированы выше; оставшиеся 313 canonical принадлежат READY/non-indexable. DB хранит намерение, это не число фактически индексируемых live URL. |
| Публичный каталог API | `total=3834` | `GET /api/public/events?limit=1` на production, 02.12 около 20:50Z; HTTP 200. Это отфильтрованный API total, не число строк Event и не сырой размер DTO snapshot. |
| Production DTO snapshot | v3; прежний зафиксированный срез: 3 877 groups, 31 017 represented Events, 32 936 slots | Из существующей DTO stability документации на 29.11. Production worker завершил плановые запуски 02.12 в 20:48 и 20:56 UTC; метрики payload второго запуска отдельно не сохранялись. Счётчики snapshot не равны доступности продажи. |
| Sitemap live | sitemap index HTTP 200; child sitemap не подтверждён | Короткие проверки `/sitemaps/static.xml` не завершились до smoke timeout; полный проход child maps, rendered canonical/robots и число URL не проводился из-за нестабильности API и риска дорогого запроса. |
| Staging snapshot | v2, mtime 13.11.2026 11:06:42 UTC, 23 864 393 bytes; 4 482 groups / 7 695 represented Events / 30 235 represented sessions | Staging API вернул `total=4361` до того, как health начал превышать 2 s timeout. Фильтрация каталога объясняет, почему API total не обязан равняться сырому числу snapshot groups; свежая версия не построена. |
| Staging data parity | Нет | `daibilet_staging`: 3 908 Event, 5 EventPage, 547 EventSession, 1 655 EventOffer, 0 AdmissionProduct. Копирование production DB запрещено условиями задачи; staging API позднее не отвечал на короткий health timeout, sample catalog-to-PDP сверка не завершена. |

Существующие источники: `docs/reports/2026/catalog-dto-rebuild-stability-2026-11-29.md`, `data/ticketscloud/editorial/all-active-eventpage-rewrites-production-2026-11-{24,25,26}.json`, `data/editorial/*`, [current-state.md](../../current-state.md). Они полезны как dated controls, но не объединяются в текущую статистику без новой согласованной выгрузки. Сначала проверить форму ключей на 3-5 строках и сверить 20 записей вторым независимым способом.

### Staging source, isolation and snapshot decision

- Staging API service использует `/opt/daibilet-staging/.env`: DB `127.0.0.1:5438/daibilet_staging`, API port 4001. Production API использует `127.0.0.1:5437/daibilet`. Staging web `.env` задаёт `DAIBILET_API_INTERNAL_URL` и `DAIBILET_PUBLIC_CATALOG_API_INTERNAL_URL` на `http://127.0.0.1:4001`; отдельный production catalog endpoint не был задан. PDP backend route строит Event DTO отдельно через DB-backed `public-event.dto.ts`; catalog list использует `public-catalog.dto.ts` и shared disk snapshot.
- Snapshot default paths из `public-catalog-disk-cache.ts` разрешаются относительно project root: `/opt/daibilet-staging/var/cache/public-catalog-dto.json` и `/opt/daibilet/var/cache/public-catalog-dto.json`. Данные этих файлов физически разделены.
- Production systemd worker timer действует только на `/opt/daibilet`. Staging worker timer отсутствует. Штатный wrapper по умолчанию держит `/var/lock/daibilet-catalog-dto-rebuild.lock`; API child builder по умолчанию использует другой `/var/lock/daibilet-catalog-dto.lock`. Переменные lock override в staging `.env` не заданы, поэтому взаимная координация двух механизмов не доказана. Unit drop-in показывал staging mode `inline`, а runtime лог staging API сообщал `rebuildMode=off`; это drift, не исправлявшийся в Prompt 0.
- Staging snapshot не обновлялся: DB мала и не содержит AdmissionProduct, health/API позднее превышали timeout, а общий MSK-хост испытывал продолжающиеся production API SIGKILL/OOM инциденты. Не запускался ни новый staging worker, ни production build. По условию задачи снят read-only production baseline вместо принудительного повышения staging parity.
- Catalog/PDP consistency для выбранных staging sample IDs не подтверждена: запрос каталога с лимитом 3 превысил 7 s; повторные запросы не выполнялись после выявления health timeout. Не выдавать `total=4361` за результат обновлённого snapshot.

### Production incident during preflight

- Kernel подтвердил cgroup OOM production API в 20:04:31Z 02.12: Node PID 4174547, anon RSS 2 040 804 kB; systemd выполнил auto-restart и API снова слушал порт 4000 в 20:04:38Z.
- В 20:51:27Z и 20:56:28Z systemd отдельно записал SIGKILL `on client request`, не OOM; API автоматически поднялся примерно через 5 секунд. Инициатор SIGKILL не установлен. Второе завершение было через 20 секунд после штатного окончания production DTO timer run; причинность не доказана.
- На момент последующей проверки API снова active, PostgreSQL containers отвечали `pg_isready`, nginx active; отдельный staging API health запрос timed out за 2 s при cgroup current около 1.02 GB / max 1.2 GB. Хост имел около 4.2 GiB available RAM, swap занят почти/полностью. Production `/api/health`, catalog, search и PDP ранее вернули 200; sitemap index вернул 200, child sitemap не подтверждён.
- Отдельные локальные диагностические детали сохранены вне коммита в `_scratch/2026-12-02/prompt0-preflight/production-api-incident-2026-12-03.md`. Никакой service restart/kill не был инициирован этой сессией.

## Подтверждённые дефекты и риски

### P0 - устранить до каталожного Prompt 1

1. **Production release acceptance не замкнут.** Run #46947867956 сделал swap, но smoke получил `999s` для cache TTFB `/sitemaps/static.xml`, несколько body/content assertions провалились, post-deploy observation failed. Логи и причины отмечены в current-state. Не объявлять сборку сломанной; требуется исправить/перепроверить сами acceptance assertions на корректных URL и здравых тайминг-источниках, затем повторить acceptance отдельным контролируемым релизом.
2. **Production API получил cgroup OOM-kill.** В 20:04:31Z kernel указал `oom_memcg=/system.slice/daibilet-api.service` и убитый Node PID 4174547 (anon RSS ~2.04 ГБ); systemd перезапустил API. Ранее в том же release window Nginx/Next видел Googlebot 500/ConnectTimeout. OOM-kill подтверждён, но непосредственный источник роста RSS и его связь с импортом/DTO worker не установлены. Отдельные SIGKILL в 20:51, 20:56 и 21:02 не были OOM; requester не найден.
3. **Cold catalog endpoint возвращает 500 без DTO snapshot.** Более поздние issue #76 comments и три staging-прогона 02.12 (после PR #82): пустой cache path, staging DB, `CATALOG_REBUILD_MODE=off`; `/api/health` 200 за ~1.7s, `/api/public/events` 500 за 5-8ms во всех трёх, отдельный SSR fallback 200, worker собрал snapshot за 1.0-1.3s. Восстановление штатного cache и настройки подтверждено checksum. Данные small-scale (8 sessions), production-scale не проверен. Это воспроизводимый API cold-start дефект; readiness нельзя приравнивать к `/api/health`.
4. **Production configuration drift / OS cron parity.** Зафиксировано в PR #82/current-state: web workflow меняет `.next`, не синхронизируя всё server Git worktree и `/etc/cron.d`; cron line с внешним `flock` блокировал внутренний lock healthcheck PR #81, из-за чего checks каждую минуту пропускались. Drift сохранён root-only архивом на сервере. Слепая синхронизация/`reset --hard` опасна; нужен read-only manifest/hash diff, owner review и точечное reconciled install.

### P1 - перед включением новых сущностей и масштабной обработки

1. **Staging не parity для каталога.** Текущий v2 snapshot содержит 4 482 groups и 30 235 represented sessions, production DTO v3 ранее содержал ~32.9k slots, а staging DB имеет только 547 EventSessions и 0 AdmissionProducts. Staging API health затем превысил timeout, sample PDP consistency не завершена. Не копировать production DB; использовать отдельно согласованный sanitized fixture или изолированный синтетический набор после стабилизации staging API.
2. **Каталог имеет несколько runtime-путей и частичное дублирование бизнес-правил.** `public-catalog.dto.ts` (SQL-backed DTO) и legacy `dto.js` coexist; `server.js` всё ещё импортирует legacy API; новый каталог DTO делегирует/динамически импортирует legacy hydration. Availability вынесена в `catalog-availability.js`, но mapper/grouping/date-selection и DTO hydration пересекают границу. Доказано по imports/comments; точный перечень семантических расхождений требует focused contract matrix. Не объединять архитектуры рефакторингом в Prompt 0.
3. **SEO согласованность требует cross-layer regression matrix.** `scripts/reconcile-eventpage-indexability.mjs` меняет DB indexability и очищает cache/revalidates; backend resolver выбирает READY/published/indexable EventPage; frontend `apps/web/app/events/[slug]/page.tsx` формирует robots/canonical; sitemap generators имеют отдельную выборку. Это существующие централизованные механизмы, но корректность комбинаций (published/indexable/canonical alias/redirect/group linkage) должна быть тестирована одним DTO/URL corpus и проверена live обходом, до массовых изменений.
4. **Критические browser/DB/staging сценарии не покрыты единообразно в CI.** Backend test list широкая, но web allowlist исключает ~30 hub/content тестов; CI не содержит staging cold-start или representative dataset parity smoke. CI зелёный доказывает только перечисленные job steps.

### P2 - управляемость качества

1. **Legacy JS/TS сохраняется осознанно, но граница долговечна.** Node runtime — `server.js`/`dto.js`, read-side постепенно извлечён в TS; ESM `.js` specifiers на `.ts` требуют webpack alias при Next 16. Это миграционный риск, не основание удалять JS/TS или менять webpack в этих prompts.
2. **CI workflow содержит устаревшие комментарии о 140 web type errors и `ignoreBuildErrors`.** Комментарии расходятся с baseline policy; исправлять в отдельной docs/CI правке, чтобы не вводить ревьюеров в заблуждение.
3. **Branch protection неизвестен.** Checks запускаются, но API доступ не позволил прочитать required status contexts/rulesets (403). Администратор должен проверить UI/settings и сделать `validate-build-test` и DB smoke required до merge релизных/каталоговых PR.
4. **Существующие baseline exports неоднородны.** Исторические SQL/CSV и editorial snapshots имеют разные даты/фильтры; не объявлять их текущими фактами и не строить сравнительный процент без определения знаменателя.

### P3 - архитектурные рекомендации после P0/P1

- Разделить process memory budget и ownership API vs catalog worker; по production OOM получить cgroup `memory.events`, `memory.current/peak`, `memory.stat`, `memory.swap.*`, kernel/systemd журнал, heap/RSS и параллельные jobs для одного совпадающего интервала. Уже существующий DTO instrumentation использовать, не дублировать.
- Свести cron installables к одному versioned manifest/script и post-deploy hash verification; не считать успешное обновление git tracked shell script равным установке `/etc/cron.d`.
- Сделать public readiness отдельным контрактом (DB reachable + каталог cache state/route smoke) либо документировать ожидаемые 500 API endpoints при cold cache; не превращать liveness в дорогой DB-heavy probe.
- Оценить тесты по критическим сценариям и URL/canonical/test corpus, а не по общему количеству тестов.

## PR #73-82 и связанные issues

| PR | Результат / аудитное значение |
|---|---|
| #73 | UTC/timezone, полный `groupEventIds`, pagination EventPage; merge `9f51a15`. PR body сообщает backend/Web typecheck и 304/304 backend tests, DB integration 70 sessions. |
| #74 | bounded `Intl.DateTimeFormat` cache; merge `87305d3`; focused tests. |
| #75 | не PR; open issue: Googlebot `/_next/image` 500/504, root cause не подтверждён. |
| #76 | open issue: cold cache. Три новых staging runs подтвердили `/api/public/events` 500 до snapshot и SSR 200; масштаб малый. |
| #77 | backup lifecycle hardening, flock/atomic LATEST/checksum/retention; merge `e9d79f5`. |
| #78 | изоляция backup restore drill от production/shared staging; merge `3131b62`. |
| #79 | pagination EventPage; merge `7eb19f6`, фильтрация/дедуп до пагинации. |
| #80 | open read-only cloud firewall inventory; этот preflight не проверял firewall и не менял его. |
| #81 | API healthcheck double probe, shared deploy lock, cooldown; merge `14e8f1d`. Сам по себе не устраняет доказанный OOM.
| #82 | документация production acceptance/drift; именно baseline SHA данного аудита. |

## Архитектура, контракты и quality gates для Prompts 1-3

- Каталог: `Event` — сущность карточки, `EventSession` — временной слот; Events V2 добавляет `EventPage`/`AdmissionProduct`, но staging validation обязательна. Не считать любой provider session самостоятельным событием.
- Использовать `@daibilet/db` для Prisma и `@daibilet/contracts` для API DTO/schema; не вводить параллельный registry/бизнес-источник. Сохранять IDs, EventPage links, canonical и редакционные overrides.
- Массовые import/content/indexability действия идут через существующие dry-run/reconcile tools; проверять idempotency на repeated fixture run и не писать в prod на этапе реализации.
- SEO acceptance сверяет один и тот же normalized URL/canonical key между DB intention, backend DTO, HTML metadata/robots и всеми sitemap children; дополнительно проверяет HTTP status/redirect target.
- Новые регрессионные тесты должны попасть в конкретные CI allowlists (`apps/backend/package.json` `test:ts`, `apps/web/scripts/ci-test-files.txt`) и быть включены в regression job. CI job success без исполнения нужного файла не засчитывается.
- Для каждой следующей фазы: сначала design/contract review, затем локальная isolated DB fixture + dry run/tests, затем staging parity/cold start, затем независимая review/CI; deploy/merge — отдельное согласование.

## Последовательность исправлений

1. Довести до владельца расследование client-requested SIGKILL (20:51, 20:56, 21:02Z) и OOM-cause с одним timestamped набором kernel/systemd/audit/process evidence. Не связывать с staging или DTO worker без данных.
2. После подтверждения стабильности production отдельно закрыть post-deploy acceptance и проверить release drift/OS cron по archived manifest; не выполнять reset/синхронизацию вслепую.
3. Восстановить staging API health, проверить фактическую datasource/rebuild-mode согласованность и договориться о sanitized/synthetic representative fixture; затем безопасно обновить staging snapshot через штатный wrapper и lock.
4. Выполнить sample-based staging catalog→PDP→SSR consistency; затем проверить sitemap children, canonical/robots/HTTP коды, исправляя нормализацию ключей до полного подсчёта.
5. Администратору проверить branch protection/rulesets и добавить `validate-build-test`/DB smoke в required checks; текущий GitHub API ответ был 403.
6. **GO decision:** `NO GO` для реализации Prompt 1 с массовыми изменениями или data writes. Блокеры: staging API health timeout и отсутствие production-like dataset/AdmissionProduct; catalog-to-PDP consistency не подтверждена; live sitemap child/canonical matrix не снята; production API имел подтверждённый OOM плюс повторные необъяснённые client SIGKILL; обязательные merge checks не проверены. Можно отдельно начинать только дизайн/контракт и локальные fixture tests, без воздействия на данные.

## Что не выполнялось

Локальные install/typecheck/build/tests не повторялись: на baseline SHA независимо подтверждён зелёный GitHub Actions run [46962682091](https://github.com/Twisterrrrr/daibilet/actions/runs/46962682091). Required-check rules не удалось прочитать (403). Production SQL выполнялся в `BEGIN READ ONLY`; production/staging DB не изменялись. Выполнялись HTTP GET smoke-запросы; они могли прогреть process/HTTP cache, но не меняли записи. Не запускались deploy, merge, миграции, импорты, sync, staging/production snapshot rebuild или firewall audit. Staging snapshot не обновлён по причинам в разделе выше. Sitemap index проверен, child map и rendered canonical matrix остаются ограничением. Issues #75, #76 и #80 оставлены отдельными задачами. Семь исходных untracked SEO audit файлов не затронуты. Prompt 0 завершён как исходная точка с явно зафиксированными ограничениями; решение по Prompt 1 — **NO GO** до снятия конкретных блокеров.
