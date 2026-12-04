# SSR Resilience: City & Venue Pages — 2026-12-04

## Scope and status

Изолированная follow-up ветка от актуального `origin/feat/next-monorepo` SHA
`76cff3ef49c7532bfcdc866a741a018044899893`. PR #90 не расширялся: его изменения
касаются RSC/nginx и city-hub cache, а не `/places/c/[city]` и Venue detail.
Production/staging, API, nginx и БД не менялись. DTO, каталогизация, SEO-статусы,
canonical, sitemap и robots не менялись.

Статус: **локальный код и CI проверены; staging acceptance и production release
readiness — PENDING**.

## Подтверждённые причины риска

1. `/places/c/[city]` превращал сбой запроса destinations в исключение Next SSR,
   которое на cache miss становилось HTTP 500. Раньше разрешение города и
   metadata/page могли повторять один и тот же запрос. Ошибку API нельзя было
   отличить от подтверждённого отсутствия города на уровне этой страницы.
2. Городской каталог также пробрасывал сбой API. При пустом кеше Next не мог
   отдать предыдущий полный контент; при наличии пригодного Full Route/Data Cache
   stale поведение зависит от состояния и результата фоновой регенерации.
3. `getCachedDestinations` и `getCachedVenuesCatalog` вызывали клиент с
   `cache: 'no-store'` внутри `unstable_cache`, не передавая `next.revalidate`,
   хотя клиент прямо документирует ISR/static-to-dynamic ограничение. Теперь
   fetch TTL совпадает с соответствующим Next Data Cache TTL.
4. Venue detail уже имел `unstable_cache`, React `cache()` между metadata/page,
   bounded timeout retry и исключение transient errors из успешного результата.
   Ошибка DTO при cold miss всё равно приводила к обычному Next 500; истинный
   подтверждённый DTO miss оставался отдельным 404.
5. Исторический cache HIT/MISS/STALE для инцидента 04.12 восстановить нельзя:
   production access log не содержал cache status/timing полей. Конкретный источник
   трёх 500 именно для этих URL остаётся **UNKNOWN**; имеющиеся TimeoutError stack
   из соседнего интервала указывали на checkout route и не доказывают источник
   `/places/c/moskva`.

## Новая политика обработки

- Успешный валидный ответ продолжает использовать существующие Next Data Cache,
  `unstable_cache`, Full Route Cache/ISR и nginx cache.
- Успешное отсутствие города в валидном destinations payload означает `notFound()`.
- Ошибка/таймаут или неправильная форма destinations payload означает
  `SsrDataUnavailableError`, а не 404, пустую страницу или подстановку другого
  города. Ошибка catalog/venue DTO также не превращается в пустой успешный HTML.
- Неуспешный loader бросает исключение: Next Data Cache не сохраняет его как
  успешный DTO. При регенерации существующего ISR Next может продолжить отдавать
  прежнюю успешную страницу; это поведение требует HTTP acceptance на локальной
  production-сборке.
- Холодный запрос без пригодного кеша пока завершится стандартной ошибкой Next
  (обычно HTTP 500). Server Component не имеет прямого API для выставления 503,
  а Route Handler не может сосуществовать с `page.tsx` на том же route. Возможный
  последующий механизм — узкое ingress-правило nginx: сначала разрешить
  `proxy_cache_use_stale` для доступного stale объекта, затем преобразовать только
  холодный SSR error выбранных публичных маршрутов в `503`, `Cache-Control:
  no-store`, `Retry-After`. Такое правило требует отдельного локального/staging
  теста; production config не менялся. Не следует глобально отображать все 500
  как 503 без проверки классификации ошибок приложения.

## Код и наблюдаемость

- City destinations resolution разделяет `found`, истинный `missing` и
  `unavailable`; metadata и page используют request-scoped trace/resolution.
- В Venue detail сохранена существующая дедупликация `loadVenueDto` между
  metadata и page, добавлен общий request ID.
- SSR → API передаёт `X-Request-ID`. Структурные события содержат endpoint path
  без query string, длительность, статус, номер попытки/лимит, outcome и флаг
  retry. Тело ответа, query, токены и сообщение исключения не логируются.
- `cacheOutcome: next_data_loader_invoked` означает только запуск loader;
  это не точное событие MISS/STALE. Data Cache HIT, Full Route Cache и nginx
  cache outcome без дополнительных достоверных hooks/log fields не утверждаются.

## Проверки

- `pnpm db:generate` — прошло, с одноразовым локальным фиктивным
  `DATABASE_URL`; к БД CLI не подключался.
- `pnpm --filter @daibilet/web typecheck` — прошло после генерации Prisma Client.
- `pnpm web:test:ci` — прошло: 411 тестов, 0 failed, 72 файла allowlist.
- `git diff --check` — прошло.
- Новые тесты покрывают resolver healthy/missing/timeout/invalid/no-cross-city,
  передачу request ID и sanitization логов, bounded retry/recovery, отсутствие
  soft fallback на cold API failure, deduplication/TTL конфигурацию и
  error-vs-miss ветки. Полная HTTP матрица production Next + nginx, Googlebot/
  YandexBot ответы и runtime stale regeneration здесь не запускались, поэтому
  они не объявляются пройденными.

## Безопасная staging acceptance

Выполнять только после стабилизации API и в изолированном staging API/catalog
контуре. Сначала подтвердить, что Next staging не направляет запросы/инвалидацию
в production API, сохранить Basic Auth/noindex и production nginx policy только
в копии staging config. На disposable test slugs проверить последовательность:

1. Healthy City `/places/c/moskva` и известный Venue: HTML и RSC, canonical/
   robots/content, Next/nginx MISS → HIT; зафиксировать число API calls.
2. Холодные cache keys с отключённым mock/staging API: подтвердить временный
   ответ без 404/успешного пустого HTML и без cache storage.
3. Прогретые cache keys с API timeout: получить полный прежний контент; проверить
   один bounded regeneration, отсутствие дублей metadata/page и API calls.
4. Восстановить mock/staging API: без очистки кеша подтвердить переход от stale
   контента к актуальному HTML/RSC и отсутствие ошибочного сохранённого ответа.
5. Неизвестный slug при здоровом API: подтвердить настоящий 404. Повторить HTTP
   запросы с Googlebot/YandexBot User-Agent и проверить response headers.
6. Отдельно проверить nginx холодный 503 proposal, если он реализуется: stale
   response должен иметь приоритет; 503 должен быть `no-store` и не попадать в
   nginx/Next cache.

Не запускать failure test до документального подтверждения API isolation. Не
проводить production/staging deploy в рамках этого PR.
