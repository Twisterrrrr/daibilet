# Чеклист staging deployment и RSC/SSR acceptance

Статус на 05.12.2026: **PENDING / BLOCKED**. Сценарии acceptance нельзя считать пройденными, пока не восстановлены staging API/Web и не применена staging-only копия текущей production cache policy.

## 1. Preflight и изоляция

- [ ] Сверить целевой `origin/feat/next-monorepo` SHA, SHA веток PR #90/#95 и принятые backend изменения PR #100; разрешить конфликт PR #95 в `docs/Tasktracker.md`.
- [ ] Проверить `git status` `/opt/daibilet-staging`; сохранить user data и локальные правки. Не удалять `.staging-access`, `.env`, `.next*`, audit-файлы и пользовательские данные при восстановлении staging.
- [ ] Проверить staging API только на `127.0.0.1:4001`, Web на `127.0.0.1:3000`, DB `127.0.0.1:5438/daibilet_staging` и отдельный staging DB volume. Любая ссылка тестового контура на production API `:4000`, prod DB `:5437/daibilet` или production nginx останавливает acceptance.
- [ ] Зафиксировать перед тестами активные systemd units, staging SHA, nginx `nginx -T` (staging vhost), cache zone/key, cache directory и cgroup memory. Убедиться, что staging build/API не создают риск для лимита MSK 8 GiB.
- [ ] Сохранить Basic Auth: без credentials HTTPS staging должен возвращать 401; аутентифицированный доступ не должен пересылать Basic Auth header upstream.
- [ ] Сохранить `X-Robots-Tag: noindex, nofollow` на HTML и API ответах. Проверить, что robots/canonical не меняют production SEO-политику.
- [ ] Nginx policy менять только в staging vhost/cache zone, с backup исходного staging config, `nginx -t` и проверкой `nginx -T`. Production nginx/runtime не трогать.

## 2. Staging deployment

- [ ] Использовать штатный staging pipeline/runbook и только SHA, для которого прошли CI/review.
- [ ] До запуска проверить, что сборка не обращается к production API/DB и миграции направлены исключительно в `daibilet_staging`. Проверить показанный Prisma datasource перед любым deploy миграций.
- [ ] Не запускать отказной сценарий, если stage API target нельзя ограничить только `127.0.0.1:4001`.
- [ ] После старта проверить `systemctl` для staging API/Web, loopback health endpoints, version/SHA и отсутствие ошибок старта.

## 3. HTML, Flight и nginx cache

- [ ] Очистить только выделенную staging nginx cache zone и Next runtime cache штатными staging средствами; зафиксировать cache state до запроса. Не очищать production caches.
- [ ] City и Venue HTML: cold request должен иметь корректные `Content-Type`, status, canonical, robots/noindex и cache headers; повторный запрос проверяет ожидаемый HIT или явный `no-store`.
- [ ] Повторить для Flight с валидными `RSC`, `Next-Router-State-Tree`, `Next-Url`, `Next-Router-Prefetch` и `_rsc`. Проверить `text/x-component`, `Vary`, MISS → HIT там, где ответ cacheable, и отсутствие смешивания HTML/Flight.
- [ ] Сравнить несколько router-state и prefetch variants одного pathname. Проверить, что cache key сохраняет URI/query variant и не смешивает ответы; `_rsc` не исключать из ключа без отдельного доказательства эквивалентности.
- [ ] `/events` фильтры должны сохранять действующий bypass. Само наличие `_rsc` не должно переводить каждый запрос `/events?_rsc=...` в unconditional bypass.
- [ ] Проверить bypass авторизованных запросов и пользовательских фильтров; проверить `X-Cache-Status` для MISS/HIT/BYPASS/STALE. Cache HIT не должен нарушать Basic Auth и `X-Robots-Tag`.
- [ ] Повторить для `/sitemaps/venues.xml`: холодная регенерация, Content-Type XML, корректные URL, cache headers, warm HIT, число/длительность upstream calls и отсутствие параллельной дублирующей генерации.

## 4. Stale, API outage и recovery

Проводить только после повторного подтверждения, что Next `DAIBILET_PUBLIC_API_INTERNAL_URL`, backend API, DB и nginx upstream принадлежат изолированному staging контуру. Отказ имитировать только для staging API `127.0.0.1:4001`; не останавливать общий/production API и не менять production маршрут.

- [ ] API доступен: получить полноценный HTML/Flight и записать cache state/содержимое контрольных city и venue.
- [ ] Холодные City/Venue при отключённом staging API: временная ошибка не должна становиться успешным кешируемым пустым ответом, ложным 404 или HTML/Flight fallback.
- [ ] Прогретые City/Venue при отключённом staging API: проверить отдачу только ранее полноценного содержимого, отсутствие cross-city/cross-venue смешивания, status, `X-Cache-Status` и `Cache-Control`.
- [ ] Проверить Next Data Cache, Full Route Cache/ISR и nginx stale отдельно; error response, включая streamed Flight с HTTP 200, не должен записываться как полноценный cache entry.
- [ ] Восстановить только staging API штатным способом; без ручной очистки кеша получить свежие HTML и Flight. Записать время восстановления и обращения API.
- [ ] Отличить настоящее отсутствие города/площадки (HTTP 404) от timeout/5xx/невалидного DTO (временная недоступность, не 404). Повторить запрос после восстановления и убедиться, что temporary error не закрепился.
- [ ] После теста подтвердить staging API/Web healthy, nginx и cache zone работают, Basic Auth/noindex сохранены; удалить только тестовые данные, если они создавались, после сверки принадлежащих им ID.

## 5. Post-deploy acceptance evidence

- [ ] Сохранить SHA, CI run, staging service status, nginx cache directives/key, HTTP status/headers, response type/size, cache state, TTFB/total time и upstream duration/request count.
- [ ] Сверить cold/warm HTML, Flight, venue/city 404, фильтры, prefetch variants, sitemap, stale fallback и API recovery.
- [ ] Сверить cgroup current/anon/file, RSS/PSS, heap/external/GC, `memory.events` и PSI до/во время/после тестовой серии. При pressure/OOM stop acceptance, не увеличивать лимиты.
- [ ] Отдельно отметить неисполненные сценарии как PENDING. Staging acceptance не является разрешением production deploy; production release требует отдельного согласования.

## Зафиксированное состояние staging на 05.12.2026

Read-only SSH проверка обнаружила: staging API unit `failed`, причина systemd `timeout` с `SIGKILL` 03.12; Web unit `inactive`; loopback `:4001` и `:3000` не отвечали. Staging DB container healthy, staging `.env` указывает на отдельную БД и API `:4001`, а production DB находится на `:5437`. Публичный HTTPS staging сохранял Basic Auth (401) и `X-Robots-Tag: noindex, nofollow`.

Действующий staging nginx использует отдельную cache zone, `proxy_cache_use_stale`, background update и cache lock. Отдельный `proxy_cache_key` в активном nginx dump не задан, значит работает стандартный ключ Nginx; это нужно подтвердить variant-тестом. Map обхода кеша помечает **любой** `/events?...`, включая `_rsc`, как bypass. Поэтому P1 RSC cache acceptance пока не готов. В `/opt/daibilet-staging` есть незакоммиченная правка `scripts/audit-venue-image-quality.json`, `.staging-access` и временные `.next*` каталоги; перед любым staging restore/deploy требуется разбор и сохранение этих данных.
