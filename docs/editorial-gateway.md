# Editorial Gateway v1

Статус реализации: backend MVP в отдельной ветке. Gateway работает только в TypeScript backend (`pnpm --filter @daibilet/backend start:ts`). Production deploy, production credentials и staging acceptance в эту итерацию не входят.

## Архитектура и источники истины

```text
ChatGPT Site plugin / custom MCP client
  -> HTTPS Editorial API `/api/editorial/v1/`
  -> typed backend handler
  -> действующие event-pages / DestinationPdp domain services
  -> PostgreSQL
```

| Данные | Источник истины | Доступ через gateway |
|---|---|---|
| События, расписание, коммерческие предложения | PostgreSQL `Event`, `EventSession`, supplier tables | Не выдаются как редакционная очередь; коммерческие записи недоступны для записи |
| Редакционные страницы события | `EventPage`, `EventPageEvent`, `EventPageRevision`; исходные описания и source snapshots read-only | Чтение, ограниченная правка title/summary/content черновика |
| Rewrite marker | `EventPage.content.activeEditorialText`; `scripts/build-active-rewrites-register.mjs` строит production register для `READY`/published EventPage по `status=ACTIVE_EDITORIAL_REWRITE` | Сохранение маркера при draft update; нельзя менять связи, slug, SEO, indexability или статус |
| Рерайт короткого Event description | `EventOverride`; Ticketscloud upsert guard `scripts/lib/event-import-guard.js` сохраняет Event status при ручных moderation/editor fields и никогда не заменяет Event slug | Gateway пока не предоставляет отдельные EventOverride rewrite операции. Не путать с EventPage text rewrite marker |
| Hash импортных данных | `RawImportRecord.payloadHash` SHA-256 от provider payload в `scripts/tc-import-catalog.js` | Это fingerprint сырого импорта, не `editorialHash`; отдельного общего редакционного hash в текущем gateway источнике не обнаружено |
| City / region PDP | `DestinationPdpDocument`, `DestinationPdpRevision`; публичный snapshot читается публичным DTO | Чтение и draft update по текущей версии |
| Городской flavor, must-see и локальные секции | `apps/web/src/lib/cityInfo-data.ts` (`CITY_INFO`), `city-hub-lazy.ts`/`city-hub-registry.ts`, `city-destination-registry.ts`, `data/geo/city-routing.ru.json`; runtime/hub DTO собирает несколько справочников | Read-only; gateway не записывает файловые источники |
| Региональная география и маршрутизация | `data/geo/region-hubs.ru.json`; описательный PDP хранится отдельно в `DestinationPdpDocument` | Gateway меняет только PDP draft, не registry, tier, robots, sitemap или city routing |
| Venue editorial packs | `apps/web/src/lib/venue-editorial-packs.ts` и соседние файловые справочники | Read-only, пока не появится поддерживаемая доменная точка записи |
| Editorial rewrite batches | `data/ticketscloud/editorial/`, `data/teplohod/editorial/` | Версионируемые рабочие архивы/импортные пакеты, не runtime-хранилище gateway |

EventPage save разрешён только для `DRAFT` и `REVIEW`, вызывает существующий `updateAdminEventPage` и добавляет revision. Опубликованные/готовые EventPage блокируются, чтобы черновое сохранение не затронуло live страницу. City/region PDP draft save вызывает `saveDestinationPdpDraft`, сохраняет revision и оставляет опубликованный snapshot отдельно. Каталог, коммерческие поля, маршруты, транспорт, геоданные, canonical и SEO-индексация не доступны для записи.

## Auth и эксплуатационные переключатели

- `DAIBILET_EDITORIAL_API_ENABLED=1` включает namespace; по умолчанию API отвечает 404.
- `DAIBILET_EDITORIAL_READ_TOKEN` задаёт отдельный токен чтения.
- `DAIBILET_EDITORIAL_WRITE_TOKEN` задаёт отдельный токен draft write.
- Credentials передаются как `Authorization: Bearer ...`; проверка токена constant-time.
- При включённом Gateway запуск завершается явной ошибкой, если любой токен отсутствует, короче 32 символов, содержит крайние пробелы или read/write токены совпадают. Значения секретов не попадают в текст ошибок и логи. Kill switch с выключенным Gateway не требует credentials.
- Пустые токены всегда запрещают доступ. Read token не даёт write-доступа.
- Ограничения: 120 запросов чтения/мин и 30 записей/мин на credential; максимум JSON body 250 KB и JSON response 350 KB; page queue ограничена 30 записями. EventPage DTO ограничивает source facts и revision history последними 20, не отдаёт admin routes, review candidates и snapshots. Destination PDP Gateway DTO содержит до 20 записей аудита без snapshot body и внутренних SEO/canonical/indexability полей.
- Tokens должны быть случайными, раздельными для staging/prod, храниться только в secret manager, ротироваться раздельно и никогда не попадать в Git/логи/ответы.
- Backend слушает loopback. Наружу публикуется только HTTPS reverse proxy либо MCP tunnel. Порт PostgreSQL не открывается.
- Выключение: `DAIBILET_EDITORIAL_API_ENABLED=0` и перезапуск backend. Для немедленного отзыва доступа также удалить токены.
- Publish/batch publish/rollback production намеренно не экспортированы. Это отдельный следующий этап после staging acceptance и реализации подтверждения владельца.

## API

### `GET /api/editorial/v1/context`

Возвращает поддерживаемые операции, источники данных и ограничения.

### `GET /api/editorial/v1/queue?limit=10&cursor=<id>`

Возвращает EventPage без `ACTIVE_EDITORIAL_REWRITE`. `limit` ограничен 1..30. `nextCursor` передаётся как `cursor` следующего запроса.

### `GET /api/editorial/v1/event-pages/{id}`

Возвращает ограниченный EventPage DTO: до 20 исходных событий и последних 20 revision metadata. Не содержит orders, tickets, buyer PII, admin review candidates, routes или source snapshots.

### `PATCH /api/editorial/v1/event-pages/{id}/draft`

Требует write token и заголовок `If-Match: <revisionVersion>`. При устаревшей версии отвечает 409. Body строго ограничен:

```json
{
  "title": "Название",
  "summary": "Краткое описание или null",
  "content": { "sections": [] },
  "changeNote": "Редакторская заметка"
}
```

Slug, hero image, SEO, canonical, indexability, status, события, слоты и поставщики остаются из текущей записи. `activeEditorialText` marker всегда восстанавливается из текущей записи; если его нет, входящий marker удаляется. Схема EventPage дополнительно применяется доменным сервисом.

### `GET /api/editorial/v1/destinations/{cities|regions}/{id}/pdp`

Читает PDP документ и последние 10 revision snapshots. Если контент ещё не сохранён, `document: null`.

### `PATCH /api/editorial/v1/destinations/{cities|regions}/{id}/pdp`

Требует write token и `If-Match` с текущей версией. Для нового документа ожидаемая версия `0`. Gateway принимает строгий поднабор полей `summary`, `heroImageUrl`, `content`, `changeNote`; перед сохранением сохраняет прежние SEO/canonical значения. Весь payload, включая URL `heroImageUrl`, проверяется поднабором действующей `saveDestinationPdpPayloadSchema` из `@daibilet/contracts/city-pdp`. Статус и SEO indexability через этот метод не передаются; опубликованный snapshot остаётся отдельным. Запись блокирует строку владельца City/Region внутри транзакции, поэтому параллельные запросы для новой и существующей версии сериализуются; проигравший запрос получает 409. Revision содержит единый `actorId=editorial-gateway` и changeNote.

Ошибки: `401 unauthorized`, `404 not_found`, `409 version_conflict`, `413 request_body_too_large`, `429 rate_limited`, `400` для некорректного JSON/DTO.

Backend проверяет `If-Match` повторно внутри save path. Version conflict возвращается как HTTP 409, включая уникальный конфликт при конкурентном создании. Integration тест `pnpm --filter @daibilet/backend test:integration:editorial` требует отдельную пустую локальную БД `daibilet_editorial_test` на `127.0.0.1:5544`; он отказывается запускаться с любым другим host/port/database.

Полный OpenAPI контракт: [editorial-gateway.openapi.json](./editorial-gateway.openapi.json).

## MCP tool definitions

Site/MCP tool surface на данном этапе:

| Tool | HTTP операция | Разрешение |
|---|---|---|
| `get_editorial_context` | `GET /context` | read |
| `get_content_queue` | `GET /queue` | read |
| `get_event_page` | `GET /event-pages/{id}` | read |
| `save_event_page_draft` | `PATCH /event-pages/{id}/draft` | write; просить подтверждение ChatGPT перед вызовом |
| `get_city_hub` | `GET /destinations/cities/{id}/pdp` | read |
| `save_city_hub_draft` | `PATCH /destinations/cities/{id}/pdp` | write; просить подтверждение ChatGPT перед вызовом |
| `get_region_hub` | `GET /destinations/regions/{id}/pdp` | read |
| `save_region_hub_draft` | `PATCH /destinations/regions/{id}/pdp` | write; просить подтверждение ChatGPT перед вызовом |

Для каждого save tool сначала получить объект и `version`, затем передать эту версию в `If-Match`. После записи перечитать объект и убедиться, что revision выросла на один.

## Подключение через ChatGPT Sites

1. Владелец создаёт Site в аккаунте/workspace, где доступна функция MCP tools, и просит ChatGPT добавить инструменты из таблицы выше, используя этот OpenAPI контракт.
2. Site подключает внешний Editorial API по публичному HTTPS endpoint; не вставлять DB credentials и не использовать production token в прототипе.
3. Сначала подключить staging read token и проверить context, queue, получение одной тестовой записи.
4. Подключить отдельный staging write token только к draft tools. Проверить сохранение и повторное чтение тестового черновика.
5. Проверить версионный конфликт повтором запроса со старым `If-Match`; ожидается 409.
6. Владелец публикует Site/plugin и устанавливает его из plugin card. После изменения tool schemas plugin требуется перепубликовать/обновить.
7. Production write не включать до владельческой приёмки staging и отдельного решения о публикационном workflow.

OpenAI указывает, что custom MCP connections на Pro доступны с read/fetch правами; полный MCP и write actions доступны Business и Enterprise/Edu. Site-hosted plugin имеет отдельный flow и требования к доступности Sites, владельцу и публикации. Поэтому доступность записи на конкретном Plus аккаунте надо подтвердить публикацией Site и тестовым staging draft; данный локальный код сам по себе не подтверждает ChatGPT end-to-end. См. [Sites plugins](https://help.openai.com/en/articles/20001547-hosting-a-plugin-with-chatgpt-sites) и [custom MCP connections](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt).

## Редакционный workflow и текущие ограничения

1. Получить context и очередь.
2. Прочитать объект, сохранить source facts и текущую версию.
3. Сформировать текст только из подтверждённых исходных фактов.
4. Сохранить draft с `If-Match`; проверить revision после ответа.
5. Провести редакторскую проверку и указать score/sources в change note. Score не является независимой гарантией.

В этой первой реализации отсутствуют: автоматическая semantic/source validation, batch entity model, batch preview/publish/rollback, place candidate/entity resolution, route/transport writes, прямое редактирование файловых city/place packs, отдельная OAuth identity/actor mapping и staging ChatGPT acceptance. Их нельзя имитировать или считать готовыми. Следующая итерация должна добавить только согласованные источники истины и обеспечить audit/idempotency для batch операций до экспонирования publish.
