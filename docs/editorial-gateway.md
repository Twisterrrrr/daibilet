# Editorial Gateway v1

Статус реализации на 05.12.2026: Stage 1.1 код и DB integration покрыты на ветке PR #92, обновлённой merge-коммитом относительно актуальной `origin/feat/next-monorepo`. Places PDP использует существующие `PdpDocument` / `PdpDocumentRevision`; MCP adapter реализован поверх Gateway API. Локальный sandbox подготовлен на disposable PostgreSQL. Реальный вызов tools из ChatGPT и внешний HTTPS tunnel пока не подтверждены, поэтому самостоятельная работа ChatGPT ещё не принята.

## Архитектура и источники истины

```text
ChatGPT Site plugin / MCP client
  -> HTTPS Editorial API `/api/editorial/v1/`
  -> Streamable HTTP MCP adapter (`/mcp`)
  -> typed backend handler
  -> действующие EventPage / DestinationPdp / PdpDocument domain services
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
| Place PDP | существующие `Venue`, `PdpDocument`, `PdpDocumentRevision`; используется `normalizePdpDocument` / `savePdpDocument` | Чтение и draft update для `DRAFT` / `REVIEW`; новый параллельный storage model не создаётся |
| Городской flavor, must-see и локальные секции | `apps/web/src/lib/cityInfo-data.ts` (`CITY_INFO`), `city-hub-lazy.ts`/`city-hub-registry.ts`, `city-destination-registry.ts`, `data/geo/city-routing.ru.json`; runtime/hub DTO собирает несколько справочников | Read-only; gateway не записывает файловые источники |
| Региональная география и маршрутизация | `data/geo/region-hubs.ru.json`; описательный PDP хранится отдельно в `DestinationPdpDocument` | Gateway меняет только PDP draft, не registry, tier, robots, sitemap или city routing |
| Venue editorial packs | `apps/web/src/lib/venue-editorial-packs.ts` и соседние файловые справочники | Read-only, пока не появится поддерживаемая доменная точка записи |
| Editorial rewrite batches | `data/ticketscloud/editorial/`, `data/teplohod/editorial/` | Версионируемые рабочие архивы/импортные пакеты, не runtime-хранилище gateway |

EventPage save разрешён только для `DRAFT` и `REVIEW`, вызывает существующий `updateAdminEventPage` и добавляет revision. Rewrite marker является server-owned: Gateway не возвращает его редактору, при записи копирует из текущей записи, а если его нет - удаляет любой входящий marker. EventPage response не включает SEO/canonical/indexability, коммерческие поля и revision snapshots. City/region PDP draft save вызывает `saveDestinationPdpDraft`, сохраняет revision и оставляет опубликованный snapshot отдельно. Place PDP переиспользует действующий document normalizer/persistence и пишет immutable revision в существующую таблицу. Каталог, публикация, SEO, цены, расписания, offers, transport и геоданные не доступны через редакционный контракт.

## Auth и эксплуатационные переключатели

- `DAIBILET_EDITORIAL_API_ENABLED=1` включает namespace; по умолчанию API отвечает 404.
- `DAIBILET_EDITORIAL_READ_TOKEN` задаёт отдельный токен чтения.
- `DAIBILET_EDITORIAL_WRITE_TOKEN` задаёт отдельный токен draft write.
- Credentials передаются как `Authorization: Bearer ...`; проверка токена constant-time.
- При включённом Gateway запуск завершается явной ошибкой, если любой токен отсутствует, короче 32 символов, содержит крайние пробелы или read/write токены совпадают. Значения секретов не попадают в текст ошибок и логи. Kill switch с выключенным Gateway не требует credentials.
- Пустые токены всегда запрещают доступ. Read token не даёт write-доступа.
- Ограничения: 120 запросов чтения/мин и 30 записей/мин на credential; максимум JSON body 250 KB и JSON response 350 KB; entity listing ограничен 30 записями. Ответ выше лимита возвращает небольшой HTTP 413, не 500. EventPage DTO ограничивает source facts и revision history последними 20, не отдаёт admin routes, review candidates, SEO, marker, коммерческие ключи или snapshots. Destination и Place PDP DTO содержат последние 10 записей аудита без snapshot body и SEO/indexability полей.
- Tokens должны быть случайными, раздельными для staging/prod, храниться только в secret manager, ротироваться раздельно и никогда не попадать в Git/логи/ответы.
- Backend слушает loopback. Наружу публикуется только HTTPS reverse proxy либо MCP tunnel. Порт PostgreSQL не открывается.
- Выключение: `DAIBILET_EDITORIAL_API_ENABLED=0` и перезапуск backend. Для немедленного отзыва доступа также удалить токены.
- Publish/batch publish/rollback production намеренно не экспортированы. Это отдельный следующий этап после staging acceptance и реализации подтверждения владельца.

## API

### `GET /api/editorial/v1/context`

Возвращает поддерживаемые операции, источники данных и ограничения.

### `GET /api/editorial/v1/entities?type=event-pages|places|cities|regions&limit=10&cursor=<id>`

Возвращает страницу тестовых сущностей выбранного типа. `limit` ограничен 1..30. Для EventPage исключается `ACTIVE_EDITORIAL_REWRITE`; `nextCursor` передаётся как `cursor` следующего запроса.

### `GET /api/editorial/v1/event-pages/{id}`

Возвращает ограниченный EventPage DTO: до 20 исходных событий и последних 20 revision metadata. Не содержит orders, tickets, buyer PII, admin review candidates, routes, SEO, rewrite marker или source snapshots.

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

### `GET /api/editorial/v1/places/{id}/pdp` и `PATCH /api/editorial/v1/places/{id}/pdp`

GET возвращает safe source context Place, сохранённый PDP document и последние 10 metadata ревизий. PATCH требует `If-Match`, строгий `savePlacePdpDraftPayloadSchema`, variant и content; создаёт документ с версией 0 либо атомарно сравнивает текущую версию внутри транзакции с `SELECT Venue ... FOR UPDATE`. Разрешены только `DRAFT` / `REVIEW`; изменения `status`, SEO, расписаний, цен и offers schema отвергает. `actorId=editorial-gateway`, changeNote и content snapshot записываются в существующую таблицу `PdpDocumentRevision`.

### `GET /api/editorial/v1/revisions/{event-pages|places|cities|regions}/{id}`

Возвращает только bounded metadata ревизий (version, actorId, changeNote, createdAt); snapshot body не выдаётся.

Полный OpenAPI контракт: [editorial-gateway.openapi.json](./editorial-gateway.openapi.json).

## MCP adapter и tools

Запуск локального adapter: `pnpm --filter @daibilet/backend mcp:editorial`. По умолчанию listener привязан к `127.0.0.1:4101`, endpoint `/mcp`, транспорт MCP Streamable HTTP. Включить Gateway можно только с `DAIBILET_EDITORIAL_API_ENABLED=1`, `DAIBILET_EDITORIAL_SANDBOX_ID=isolated-test`, `DATABASE_URL` на loopback `127.0.0.1:5544/daibilet_editorial_test`, HTTPS API endpoint (HTTP допускается только для loopback), двумя Gateway credentials и двумя отдельными клиентскими MCP credentials; каждый токен от 32 символов, все четыре различны. Сервер откажется стартовать при другом DB target; при sandbox ID `isolated-test` backend не загружает root `.env`. Любой production `*.daibilet.ru` MCP target запрещён. Клиентский read token не может вызвать write tools. В логах печатается только адрес/порт.

| Tool | HTTP операция | Разрешение |
|---|---|---|
| `get_editorial_context` | `GET /context` | read |
| `list_editorial_entities` | `GET /entities` | read |
| `get_eventpage` / `save_eventpage_draft` | EventPage GET/PATCH | read / write |
| `get_place_pdp` / `save_place_pdp_draft` | Place PDP GET/PATCH | read / write |
| `get_city_pdp` / `save_city_pdp_draft` | City PDP GET/PATCH | read / write |
| `get_region_pdp` / `save_region_pdp_draft` | Region PDP GET/PATCH | read / write |
| `get_revision_history` | `GET /revisions/{type}/{id}` | read |

Для каждого save tool сначала получить объект и `version`, затем передать эту версию в `If-Match`. После записи перечитать объект и убедиться, что revision выросла на один.

## Подключение через ChatGPT Sites и sandbox

1. Поднять только тестовую PostgreSQL `daibilet_editorial_test` на `127.0.0.1:5544`; применить `pnpm db:deploy`, `pnpm db:generate`, затем создать fixtures через `pnpm --filter @daibilet/backend sandbox:editorial:seed`.
2. Запустить отдельный TypeScript backend на loopback с `DAIBILET_EDITORIAL_API_ENABLED=1` и отдельными random 32+ read/write tokens. Не направлять его на shared, staging или production DB.
3. Запустить MCP adapter со значениями из предыдущего раздела. MCP client read/write tokens отличаются и от Gateway tokens, и друг от друга.
4. Для личного ChatGPT Plus приоритетен Site-hosted MCP plugin: создать private Site, попросить ChatGPT добавить MCP tools, которые вызывают Gateway API по HTTPS, затем owner должен опубликовать private Site, чтобы создать plugin. Установить plugin card в личном аккаунте и пройти OAuth/connection flow. Site runtime secrets держать только в защищённой конфигурации Site, не в source, hosting manifest, prompts или логах.
5. Сейчас Gateway слушает loopback и не имеет внешнего HTTPS endpoint. Прямое custom MCP connection в Plus не поддерживает write actions; штатный Sites private tunnel доступен только в eligible Enterprise workspaces. Для личного Plus нужен изолированный публичный HTTPS API endpoint с коротким сроком жизни/отзывом и bearer auth либо отдельное решение владельца о подходящем внешнем sandbox. Не публиковать DB порт и не использовать production credentials.
6. После подключения Site plugin вызвать `list_editorial_entities`, пройти все четыре Read → Edit → Save Draft → Read Again → Verify Revision → Version Conflict, включая один stale version на сущность. Убедиться в account UI, что Site остаётся private. Отозвать endpoint и тестовые токены, остановить backend, MCP adapter и тестовую БД по завершении acceptance.

OpenAI документирует Sites для Plus/Pro и Site-hosted MCP plugin: owner публикует Site, затем устанавливает plugin card; личная Plus Site не может делиться plugin напрямую с другими аккаунтами. Personal/Pro custom MCP connections не имеют write actions, full custom MCP доступен Business/Enterprise/Edu. Sites private network tunnels сейчас ограничены eligible Enterprise workspaces. Значит Plus-вариант теоретически возможен через Site-hosted plugin с внешним API, но не проверен на конкретном аккаунте и требует публично доступного HTTPS sandbox endpoint. Stage 1 acceptance остаётся pending до реального ChatGPT tool call. См. [Creating and using ChatGPT Sites](https://help.openai.com/en/articles/20001339-creating-and-using-chatgpt-sites), [Hosting a plugin with ChatGPT Sites](https://help.openai.com/en/articles/20001547-hosting-a-plugin-with-chatgpt-sites), [Connecting custom MCP servers in ChatGPT](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) и [Sites private tunnels](https://help.openai.com/en/articles/20001606-connecting-chatgpt-sites-to-private-services-with-tunnels).

## Редакционный workflow и текущие ограничения

1. Получить context и очередь.
2. Прочитать объект, сохранить source facts и текущую версию.
3. Сформировать текст только из подтверждённых исходных фактов.
4. Сохранить draft с `If-Match`; проверить revision после ответа.
5. Провести редакторскую проверку и указать score/sources в change note. Score не является независимой гарантией.

Ограничения Stage 1.1: нет реального вызова инструментов из ChatGPT, внешнего sandbox endpoint/tunnel и acceptance на личном Plus аккаунте; OAuth/identity mapping отсутствует, audit actor фиксированный `editorial-gateway`. Не реализованы batch publish, rollback, automatic publication, SEO management, schedules, prices, offers, place candidate/entity resolution и file-backed registry writes. Их нельзя имитировать или считать готовыми.
