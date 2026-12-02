# SEO Infrastructure: RSC и SSR cache audit - 03.12.2026

## Статус

**Prompt 0: CONDITIONAL GO.** Runtime-проверки на staging подтвердили штатный HTML/RSC-рендер для выбранных маршрутов и несколько cache-дефектов. Условный допуск не означает готовность редакционной инвалидации или полной приемки: staging API не прошел финальный health timeout, каталогный snapshot сильно устарел, а EventPage detail для кандидатов не отвечал. Production deploy не выполнялся; DTO, продуктовая модель и редакционные записи не менялись.

## Среда и ограничения

- Staging обновлен штатным `deploy/scripts/deploy-staging-next.sh` до `46cec4c799d743368a3e648395e064025fff4121`; после `git fetch origin feat/next-monorepo` SHA staging и origin совпал.
- Next.js 16.4.6 webpack build завершился успешно: TypeScript прошел, сгенерировано 256 статических страниц. Миграция `20261124120000_venue_editorial_title` применялась к `daibilet_staging` на `127.0.0.1:5438`. API направлен на staging loopback `127.0.0.1:4001`.
- Был сделан и проверен backup staging DB. Production DB/API не использовались для сценариев отказа.
- Staging nginx получил отдельную cache zone, повторяющую runtime-политику production: default proxy cache key, TTL 30 минут для 200, stale при upstream error/timeout/update, background update, cache lock и `X-Cache-Status`. Basic Auth и `X-Robots-Tag: noindex, nofollow` сохранены. Изменение применено только к staging vhost/zone; production-конфигурация не редактировалась.
- После деплоя web health отвечал 200 и сервисы были активны. Финальный запрос API health на `127.0.0.1:4001` не уложился в 4 секунды; процесс API оставался активным, но его память была близка к лимиту. Причины не расследовались: анализ API OOM остается отдельной задачей.
- API сообщил о snapshot `builtAt=2026-11-13T11:06:40.869Z`, `rebuildMode=off`, который старше `staleUntil`. Пересборка DTO и синхронизация каталога исключены из этой работы.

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

## Безопасность и границы

Production не подвергался искусственному отказу и не менялся. Не изменялись DTO, продуктовая модель, SEO-статусы, robots.txt или production конфигурация. Staging DB backup создан до штатного deploy. `.staging-access`, environment-файлы и пользовательские данные оставлены на месте; staging cache загрязнение теста очищено только адресно.
