# SEO Infrastructure: RSC и SSR cache audit - 03.12.2026

## Статус

**Prompt 0: CONDITIONAL GO.** Runtime-проверки на staging подтвердили штатный HTML/RSC-рендер для выбранных маршрутов и несколько cache-дефектов. Условный допуск не означает готовность редакционной инвалидации или полной приемки: staging API не прошел финальный health timeout, каталогный snapshot сильно устарел, а EventPage detail для кандидатов не отвечал. Позднее, по явному разрешению владельца, был запущен штатный production web deployment для свежего SHA `46cec4c799d743368a3e648395e064025fff4121`; результаты приведены ниже. DTO, продуктовая модель и редакционные записи не менялись.

## Среда и ограничения

- Staging обновлен штатным `deploy/scripts/deploy-staging-next.sh` до `46cec4c799d743368a3e648395e064025fff4121`; после `git fetch origin feat/next-monorepo` SHA staging и origin совпал.
- Next.js 16.4.6 webpack build завершился успешно: TypeScript прошел, сгенерировано 256 статических страниц. Миграция `20261124120000_venue_editorial_title` применялась к `daibilet_staging` на `127.0.0.1:5438`. API направлен на staging loopback `127.0.0.1:4001`.
- Был сделан и проверен backup staging DB. Production DB/API не использовались для сценариев отказа.
- Staging nginx получил отдельную cache zone, повторяющую runtime-политику production: default proxy cache key, TTL 30 минут для 200, stale при upstream error/timeout/update, background update, cache lock и `X-Cache-Status`. Basic Auth и `X-Robots-Tag: noindex, nofollow` сохранены. Изменение применено только к staging vhost/zone; production-конфигурация не редактировалась.
- После деплоя web health отвечал 200 и сервисы были активны. Финальный запрос API health на `127.0.0.1:4001` не уложился в 4 секунды; процесс API оставался активным, но его память была близка к лимиту. Причины не расследовались: анализ API OOM остается отдельной задачей.
- API сообщил о snapshot `builtAt=2026-11-13T11:06:40.869Z`, `rebuildMode=off`, который старше `staleUntil`. Пересборка DTO и синхронизация каталога исключены из этой работы.

## Последующая проверка production deploy

По разрешению владельца запущен штатный [Deploy MSK web run 46975096722](https://github.com/Twisterrrrr/daibilet/actions/runs/46975096722) на свежий origin SHA `46cec4c799d743368a3e648395e064025fff4121`. Между предыдущим deploy SHA `14e8f1d9b0065af0128330220fd0a342e70d82a2` и этим SHA в diff были только `docs/Tasktracker.md` и `docs/current-state.md`; web-код не менялся.

- Build, upload artifact, атомарный swap и warmup venue sitemap прошли. Post-deploy observation также прошел: web/API active, API health HTTP 200 за 2.9 мс, web robots HTTP 200 за 5.3 мс, disk 68%, API memory около 734 MB.
- Deployment smoke снова упал только на cache-speed проверке `/sitemaps/static.xml`: первый запрос превысил 60-секундный лимит (`999`), второй через 3 секунды занял 21.38 с при пороге 5 с.
- В том же run crawler URL assertions для Googlebot и YandexBot прошли. Read-only [Crawler health run 46977666572](https://github.com/Twisterrrrr/daibilet/actions/runs/46977666572) позднее прошел всю crawler matrix. В нем `/sitemaps/static.xml` дал 0.486/0.475 с; все повторные cache-speed значения были ниже 5 с. Прямой запрос после deploy также показал `X-Cache-Status: HIT`, `Cache-Control: public, s-maxage=3600`; первый TTFB был 11.75 с, следующий - 0.116 с.
- Значит, подтверждено окно медленной выдачи после очистки cache при swap, а не постоянное отсутствие cache: deployment workflow после swap прогревает venue sitemap, но static chunk впервые запрашивается в public smoke. Сам статический route объявлен `force-dynamic`/`revalidate=0`, поэтому первый ответ зависит от nginx proxy cache; его builder последовательно перебирает intent × city count checks. Это правдоподобный источник дорогой холодной генерации, но количество/длительность отдельных upstream-запросов не снимались, поэтому причинность к 21-секундному хвосту не доказана.
- Первый запуск crawler monitor в run 469776 обнаружил 9 накопленных Googlebot 5xx и 0 ReferenceError за интервал с 05:56 UTC. Монитор сдвинул watermark; повторный attempt того же run прошел успешно, новых событий после watermark не найдено. Crawler matrix в обоих attempts была зеленой.
- После добавления static sitemap warmup deployment run `46981548686` завершился на более раннем public health gate: `/`, `/events`, `/cities` вернули 200, `/api/health` ответил 502. Позднее post-deploy live probe и прямой loopback probe к API оба вернули 200; public health после краткого интервала ответил за 0.15 с. Состояние указывает на transient 5xx, но причина на уровне API не исследовалась (это отдельная задача API OOM/performance).

В PR #83 добавлен static sitemap warmup после swap с таймаутом до 120 с перед public smoke, сохранив cache-speed gate `<5 с`; warmup venue прошёл за 32.52 с, static за 51.10 с в run `46981548686`. Cache-speed smoke после этого не выполнялся: preceding API health gate ответил 502. PR #85 добавил ограниченные повторные попытки API health до 30 с, сохранив требование HTTP 200. Итоговый deploy run `47037921949` прошел оба gates; детали приведены в следующем разделе. Первый static warmup занимает 28.79 с, поэтому холодный origin path и upstream calls нужно профилировать до изменения порога или генератора.

### CI и финальная deployment-проверка

- Run `47035121584` на SHA `644581b8e32763d051a06c7a715365f9c7a3cfe7` завершился до artifact/swap: SSH из GitHub runner к MSK завершился `Connection timed out` на порту 22. Workflow ошибочно трактовал неудачный optional tunnel как warning и продолжал build; SSG затем падал на `/novyj-god/moscow` с `ECONNREFUSED 127.0.0.1:4000`. Production не менялся этим запуском.
- В PR #88 workflow изменен так, чтобы при невозможности открыть tunnel или подтвердить API health build завершался на preflight; неполный artifact не доходит до SSG/upload/swap. PR прошел CI и смержен. Это исправляет ложный путь продолжения, но не маскирует сетевую недоступность runner→MSK.
- После `git fetch origin` стандартный [Deploy MSK web run `47037921949`](https://github.com/Twisterrrrr/daibilet/actions/runs/47037921949) запущен на свежий SHA `d42ceb3980ba72ef17c68ef668cc2965c75e414a`, совпавший с `origin/feat/next-monorepo`; build ID `NduJbz4-HPt0SZSquPLM0`. В этот раз SSH/API preflight прошел, затем build, swap и Verify завершились успешно.
- После swap venue sitemap warmup: HTTP 200 за 3.65 с; `/sitemaps/static.xml`: HTTP 200 за 28.79 с. Public smoke: `/`, `/events`, `/cities`, `/api/health`, `/api/public/cities/moskva` вернули 200. Delayed observation через 5 минут прошел: web/API active, web robots 200 за 5.3 мс, API health 200 за 4.8 мс, disk 68%. Workflow завершился success. Cache-speed smoke в логе завершился успешно; исходная граница `<5 с` не ослаблялась.
- API restart counter на observation был 1; причину не исследовали, так как API OOM/stability RCA остается отдельной задачей.

## Runtime-результаты

### HTML, RSC и nginx cache

| Маршрут / вариант | HTTP и тип | Размер тела | Cache-наблюдение |
|---|---:|---:|---|
| `/events` HTML | 200, `text/html` | 840,157 B | nginx MISS → HIT; noindex |
| `/events?_rsc=...` | 200, `text/x-component` | около 331,968 B | BYPASS при повторных запросах |
| `/events?date=...` | 200 | — | BYPASS согласно query policy |
| `/moscow` HTML | 200, `text/html` | около 1.02 MB | MISS → HIT; self-canonical, noindex |
| `/moscow` RSC | 200, `text/x-component` | около 573 KB | HIT после прогрева; варианты разделены через `Vary` |
| площадка `/venues/bar-restoran-douglas-duglas` HTML | 200, `text/html` | 423,533 B | MISS → HIT; self-canonical, noindex |
| та же площадка RSC | 200, `text/x-component` | 242,650 B | MISS → HIT |

HTML и Flight-ответы не смешивались при чередовании запросов. RSC-ответы для города и площадки содержали `Vary: rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch, Accept-Encoding`. Наблюдались app cache headers `s-maxage=300` с очень длинным `stale-while-revalidate` (около года) для каталога/города и `s-maxage=7200` с аналогичным stale окном для EventPage-маршрутов.

**Подтвержденный дефект:** production map для `/events` считает любой query string cache bypass, включая Next `?_rsc=...`. Поэтому HTML прогревается, а RSC каталога не кешируется. Минимальная рекомендация: сузить условие bypass для пользовательских фильтров так, чтобы оно отдельно учитывало `_rsc` и необходимые router headers; проверить HTML и каждый RSC-вариант регрессионным тестом. Production не менялся.

### Отказ API и восстановление

Перед тестом проверены staging env и привязки: API `127.0.0.1:4001`, DB `127.0.0.1:5438`, отдельные staging services. Был остановлен только `daibilet-api-staging.service`; API восстановлен в `finally`, health затем отвечал 200.

| Сценарий | Поведение во время отказа | После восстановления |
|---|---|---|
| Прогретый `/moscow` и venue PDP | HTML 200, nginx HIT, корректный H1/canonical/noindex | остаются полноценными |
| Непрогретый `/kazan` | мягкий fallback HTTP 200 и nginx MISS; RSC fallback также 200 | origin Next уже отдавал полный город, но nginx продолжал отдавать fallback HIT более 372 секунд |
| Непрогретый `/venues/ds-olimp` | HTML/RSC HTTP 500, nginx MISS, ошибочный ответ не сохранен | полноценный HTML восстановился примерно за 1.83 с |

Для `/kazan` были идентифицированы по cache key и удалены ровно два файла staging cache (HTML и RSC). После адресной очистки полный HTML вернулся за 104 мс, затем MISS → HIT; полный RSC также восстановился и кешировался. Это подтверждает, что успешный HTTP 200 fallback может загрязнить nginx cache и пережить восстановление API. Минимальная рекомендация: не кешировать деградированный fallback либо обеспечить его адресную инвалидацию при восстановлении источника; добавить regression test «API отказ → fallback → API восстановлен → полный HTML/RSC через nginx».

### Каталог и EventPage invalidation

- Staging API список вернул 25 event slug; detail endpoint не дал успешного ответа для этих 25 точных slug. Это наблюдение снято на сильно устаревшем snapshot и не трактуется как дефект DTO.
- Две опубликованные EventPage (`krim-plin-moskva`, `ekskursiya-na-lenfilm`) не отдали полноценную detail-страницу: запросы к API зависали/таймаутились, SSR показывал временную недоступность без canonical. События в staging не редактировались.
- Поэтому runtime-инвалидацию после редакционного обновления EventPage подтвердить не удалось. Существующая операция `OPS.EVENT-REVALIDATE` описывает процедуру и прошлый успешный прогон; новая staging acceptance для контентного изменения остается открытой, а не дублирует саму процедуру.

## RSC prefetch pilot

Для одной подтвержденной venue PDP HTML был 423,533 B, RSC Flight при `Next-Router-Prefetch: 1` — 242,650 B. Первый запрос prefetch получил nginx MISS примерно за 182 мс, повторный HIT — примерно за 174 мс. Обычный RSC-вариант имел тот же объем; замер был протокольным HTTP сравнением.

Не собирался вариант каталога с `prefetch=false`, не измерялись браузерное время клика/перехода и нагрузка на массовом длинном списке. Pilot частичный; глобальный prefetch не отключался. Для завершения нужна изолированная staging UI-ветка с выборочным `prefetch=false`, browser navigation timings и счетчиками запросов/байтов при обычном `next/link` и при отключении prefetch на массовых карточках.

## Предложения и регрессия

1. Ограничить `/events` query bypass так, чтобы RSC Flight мог кешироваться отдельно от HTML и пользовательских фильтров.
2. Исключить мягкий fallback 200 из nginx proxy cache либо инвалидировать его при восстановлении backend.
3. После обновления staging API/snapshot повторить каталог → PDP и редакционную EventPage update → Next ISR revalidate → nginx invalidation → HTML/RSC проверки.
4. Завершить выборочный prefetch pilot в браузере; оставить штатное поведение `next/link` для остальных ссылок.
5. Регрессия должна проверять `Content-Type`, body/canonical/robots, `Vary`, независимый cache status HTML/RSC, повторный запрос, API outage/recovery и редакционную инвалидацию.

## Остаточные блокеры Prompt 0

- Финальный API health staging превысил таймаут; причина не исследовалась и должна оставаться отдельной задачей API OOM/performance.
- Staging catalog snapshot устарел; каталог/detail и EventPage данные недостаточны для acceptance. DTO rebuild/sync в scope не входили.
- Не подтверждена редакционная ISR/nginx-инвалидация EventPage.
- Не завершен browser-level prefetch=false pilot.

## Targeted fixes: 03.12.2026

Локальная реализация выполнена в изолированной ветке поверх свежего `origin/feat/next-monorepo` SHA `79a8e07421292cc38f299865c5a6f8e475a26971`; production и staging конфигурации не менялись.

- **Fallback cache safety — локальный fix готов, runtime acceptance заблокирована.** В `app/cities/[slug]/page.tsx` временная недоступность больше не возвращается успешной fallback-страницей: render выбрасывает ошибку до создания нового HTML/RSC 200. Это должно оставить успешный ISR entry нетронутым при revalidation error, а 200-only nginx cache не должен принять outage response. Добавлен regression guard. На staging не повторялись отказ и recovery: API health loopback превысил 4 с, swap был полностью занят; отказные прогоны небезопасны до восстановления health/headroom и повторной проверки изоляции.
- **RSC cache isolation — локальный nginx patch готов, runtime acceptance заблокирована.** Query map пропускает через cache только `/events?_rsc=<token>` без других query args. Пользовательские фильтры, включая комбинации до/после `_rsc`, остаются bypass. `_rsc` остаётся частью default `$request_uri` key; `Vary` не игнорируется и не скрывается; auth bypass/no-store остаются. Regex smoke покрывает policy. Для production исправления нет: действующая production конфигурация не менялась и должна применяться отдельным согласованным deployment после проверки staging.
- **Editorial invalidation — не проверена**, staging API health timeout блокирует цепочку EventPage update → ISR → nginx. Тестовые редакционные изменения не выполнялись.
- **Prefetch pilot — не завершён.** Нет browser-level сравнения стандартного `next/link` и выборочного `prefetch=false`, перехода после клика, счётчиков API/Next и длинного списка.
- **Cold sitemap performance — полный upstream profile не снят.** Ранее наблюдавшийся cold warmup 28.79 с остаётся ориентиром, но число и длительность upstream calls и дубли не измерялись. Генератор и deployment gates не менялись.

### Статусы приёмки

| Направление | Статус | Основание / следующий критерий |
|---|---|---|
| Deployment pipeline | 🟡 Предыдущий выпуск принят | PR #88/#89 и production deploy run `47037921949` прошли. CI run `47046052137` был green до добавления policy smoke step; повторный CI для обновлённого PR ожидается |
| Fallback cache safety | ✅ Локальная runtime-regression прошла; staging PENDING | Cold HTML/RSC outage не кешировались; recovery на тех же ключах без purge дала полноценные ответы MISS → HIT. Заранее прогретая страница оставалась полной во время отказа. Требуется повтор на стабильном staging |
| RSC cache isolation | ✅ Локальная nginx regression прошла; staging PENDING | HTML/RSC Content-Type разделены, оба MISS → HIT; `Vary` включает RSC/router/prefetch headers; разные state/prefetch token variants имеют самостоятельные cache entries; user filters и Authorization дают BYPASS |
| Editorial invalidation | ⏳ Не проверено | Нужны рабочие staging API и репрезентативная EventPage, без production edits |
| Prefetch pilot | ⏳ Не проверено | Нужна браузерная выборка/стенд с обычными и selective `prefetch=false` ссылками |
| Cold sitemap performance | ⏳ Частичная метрика | Есть общий warmup 28.79 с; нужны isolated call count/durations и duplicate analysis |
| Staging acceptance | ⏳ PENDING | На последнем read-only осмотре API health loopback не уложился в 4 с; host swap 2047/2047 MiB занят (RAM available около 3.2 GiB). Продолжить после стабилизации API и подтверждения resource headroom; до этого не делать отказ, тяжёлую сборку, sync или cache purge на MSK |
| Production release readiness | 🚫 Не готово для этих fixes | Production nginx/runtime не менялся; необходимы staging acceptance и отдельное разрешение на production rollout |

**Prompt 0 остаётся CONDITIONAL GO.** Staging блокер конкретен: API health timeout и исчерпанный swap на MSK; для продолжения нужны восстановленный API health, согласованный безопасный ресурсный headroom и свежий репрезентативный staging snapshot. Расследование API OOM/stability остаётся отдельной задачей.

Локальная проверка targeted изменений: `python deploy/nginx/test_events_seo_patch.py` прошёл; `node <tsx>/dist/cli.mjs --test src/lib/isr-chrome-dynamic-apis.test.ts` из `apps/web` прошёл 9/9; `git diff --check` прошёл. Это не заменяет staging runtime acceptance.

### PR #90: final local cache regression — 03.12.2026

Прогон выполнен на локальной production-сборке Next.js 16.4.6, Node 22.20.0, с disposable PostgreSQL в отдельном Docker container, управляемым mock API на `127.0.0.1` и Nginx 1.27.5 в отдельном container. Nginx cache path был изолирован и пуст перед итоговой матрицей. Локальный vhost повторял production cache shape: default cache key (без `proxy_cache_key`, следовательно `$request_uri` сохраняет `_rsc`), cache-valid 200 на 30 минут, stale при upstream errors, auth/query bypass и `X-Cache-Status`; ответ Next сам выставлял `s-maxage=300`. Ни staging, ни production endpoints не использовались.

| Проверка | Результат |
|---|---|
| Cold city HTML, API недоступен | HTTP 500, `private/no-cache/no-store`, nginx MISS; повтор также MISS. Нет cacheable fallback 200 |
| Recovery того же HTML URL без purge | HTTP 200 с полным mock city body, nginx MISS → HIT |
| Cold city Flight, API недоступен | HTTP 500, `text/x-component`, `private/no-store`, nginx MISS; повтор также MISS |
| Recovery того же Flight URL и `_rsc` token без purge | HTTP 200, полный Flight body, `text/x-component`, nginx MISS → HIT |
| Ранее прогретый полный HTML при outage | HTTP 200 nginx HIT, marker прежнего контента сохранён; API request count не вырос |
| Авторизованный запрос к прогретому маршруту | `Authorization` даёт BYPASS; ответ полный. Следующий анонимный запрос остаётся публичным HIT |
| Несуществующий город | API 404 превращается в настоящий HTTP 404 |
| Streamed error Flight с HTTP 200 | Временный локальный Suspense probe дождался mock API 503 и упал после начала stream: HTTP 200 `text/x-component`, `private/no-store`; повторный запрос снова MISS, не HIT |
| `/events` HTML | `text/html`, nginx MISS → HIT |
| `/events?_rsc=...` prefetch/router variants | Flight `text/x-component`, `Vary` содержит `rsc`, `next-router-state-tree`, `next-router-prefetch`, `next-router-segment-prefetch`, `Accept-Encoding`; prefetch 1, prefetch 2 и альтернативный router-state token каждый отдельно дали MISS → HIT |
| Пользовательские фильтры | `/events?date=...&_rsc=...` и `/events?_rsc=...&date=...` остались BYPASS на повторных запросах |

В error-stream проверке временный route существовал только в локальной сборке и был удалён до обновления PR. Итоговая автоматизированная матрица прошла все assertions. В `.github/workflows/ci.yml` добавлен запуск существующего `deploy/nginx/test_events_seo_patch.py` в syntax-check step; нового тестового кода в product runtime нет.

**Staging acceptance остаётся PENDING до стабилизации API.** Перенос локальных результатов в staging/production, merge и deploy этой проверкой не подразумеваются.

## Безопасность и границы

Production не подвергался искусственному отказу и его nginx/configuration не менялись. После аудита по разрешению владельца выполнен стандартный web deploy SHA `46cec4c7`; изменённые относительно предыдущего deployed SHA файлы были документационными. DTO, продуктовая модель, SEO-статусы и `robots.txt` не менялись. Staging DB backup создан до штатного deploy. `.staging-access`, environment-файлы и пользовательские данные оставлены на месте; staging cache загрязнение теста очищено только адресно.
