# Legacy Public Retirement: completion audit

Дата аудита: 2026-12-06

## Цель и границы

`apps/web` на Next.js - единственный публичный frontend. `apps/public` - замороженный Vite-прототип, не входящий в pnpm workspace и не используемый в public deploy. Контракт `/api/public/*` остаётся: имя API не означает зависимость от Vite-приложения.

`apps/public` физически удалён отдельным PR #103 после сборки и regression tests при временно отсутствующей директории. PR #100 и #103 не меняли production/staging и не запускали deploy.

## Production reachability и устаревшие данные

Production systemd запускает `apps/backend` через `start:ts` (`server-entry.ts`). Typed handlers обрабатывают свои маршруты, остальные запросы передаются в `server.js` как legacy handler. Следовательно, fallback-код `server.js` был достижим из production API.

В `server.js` существовал `withDataFallback`: при ошибке live builder он читал `apps/public/data.js`, собранный 2026-05-30 из prototype feeds. Это могло вернуть HTTP 200 с устаревшим демонстрационным payload для `/api/public/home` и `/api/catalog/sessions`. Также функция использовалась для `/api/admin/dashboard` с `apps/admin/data.js`.

В PR #100 commit `fix(backend): remove prototype API fallbacks` удаляет эти вызовы, `readWindowData`, fallback-фильтрацию и сортировку. При ошибке актуального builder `handleRequest` отвечает HTTP 500 с `internal_error`; статический guard и regression test проверяют отсутствие старого пути и fail-closed поведение при недоступной БД и пустом DTO snapshot. Это устраняет выдачу prototype payload и не скрывает сбой актуального источника. Допустимый last-known-good DTO snapshot остаётся отдельным штатным механизмом; это не `apps/public/data.js`.

## Зависимости и их статус

| Зона | Итог аудита и доказательство |
|---|---|---|
| API runtime | Fallback к prototype удалён из `server.js`; `/api/public/*` contracts сохранены. При недоступности live builder возвращается HTTP 500/internal_error. Regression test проверяет `/api/public/home` и `/api/catalog/sessions` с недоступной БД и пустым DTO snapshot | Backend suite 340/340; GitHub CI run `47569677347` прошёл на SHA `4e3528f273efdc2d51f9a73397f66c0447cd1dd6`; PR #100 squash-merged в `965f3e8c46fbddfa43ad025dce4e01bcdc6c7884` |
| Next build | `sync-public-assets.mjs` был no-op, вызов из build удалён | `pnpm web:build` прошёл без `apps/public`, 216/216 pages. Использован стандартный CI empty-New-Year flag; backend API в CI недоступен и SSG применяет штатные soft fallbacks |
| Asset scripts | Аудиты и image worklist направлены на `apps/web/public/images`; blog helper, article rules и attribution paths указывают на web static root | Ссылки в scripts/apps/packages/deploy/Docker/CI проверены; runtime зависимости на `apps/public` не осталось |
| Старые migration tools | Prototype data generator, Vite static server и одноразовые port/parity transforms удалены; незадействованных CI/root вызовов не найдено | Завершено |
| Root commands | Prototype data command удалён; API performance command переименован `public:api:perf` | `pnpm install --frozen-lockfile` прошёл без app |
| CI / Docker / deploy | Workflow/Docker не требовали app; legacy deploy entrypoints сохраняют fail-fast. Production static root — `apps/web/public/images` | PR #100 CI прошёл; PR #103 полный Linux CI 2/2 прошёл на head `5b303551b1cab63d1ec07127f9770f47a5f31fd8`, затем PR squash-merged SHA `b8f6863c79ec901762b6df99cd926b1fa1e2551c` |
| Workspace metadata | `!apps/public` удалён из `pnpm-workspace.yaml`; Linguist rule удалён. `.gitignore` сохраняет фильтры локальных archived images | `pnpm install --frozen-lockfile` показал 8 оставшихся workspace projects |
| Provenance | 22 `SOURCES.md` и один `GENERATED-SOURCES.md` перенесены в `docs/image-sources/legacy-public/` с теми же Git blob hashes; игнорируемые бинарные копии не удалялись | Завершено |
| Agent/docs | AGENTS, `.cursorrules`, `.cursor`, текущие архитектурные инструкции и ссылки обновлены; старые handoff/runbook документы помечены историческими | Завершено |

До удаления дерево `apps/public` содержало 216 tracked файлов, включая 22 `SOURCES.md`, один `GENERATED-SOURCES.md` и Vite-исходники/конфигурацию. Provenance-файлы перенесены в `docs/image-sources/legacy-public/` с сохранением путей и содержимого. Локальные ignored image copies не входили в Git и не удалялись. Архив images и его manifest сверены в отчёте [image archive migration](./image-archive-runtime-migration-2026-11-13.md).

## Что удалено, что сохраняется

- Удалено в отдельном PR #103: Vite `apps/public` app tree, package-lock/config/static entrypoint и prototype `data.js`.
- Сохранить: `apps/web`, `/api/public/*`, backend routes/builders, данные `data/ticketscloud`, `apps/web/public/images`, внешний image archive и текстовые provenance manifests.
- Не переписывать старые Git history и не удалять production image root. Локальные ignored image files не удалять автоматически.
- `server.js` и `dto.js` не удаляются вместе с Vite frontend: они всё ещё реализуют backend API маршруты. Их retirement продолжается отдельно, после parity на конкретных публичных контрактах.

## Проверки и остаточный шаг

1. На исходном head `6e77b7e7970eb698f1e61041f9ad4d3674c8fd87`, без `apps/public`: frozen install прошёл; web build 216/216 pages; backend suite 339/339; web suite 399/399; backend/web typecheck и Admin build прошли.
2. PR #100 CI run `47569677347` прошёл на `4e3528f273efdc2d51f9a73397f66c0447cd1dd6`: backend 340/340 и web 399/399; PR squash-merged в `965f3e8c46fbddfa43ad025dce4e01bcdc6c7884`.
3. PR #103 был перенесён на `feat/next-monorepo` после PR #100, diff проверен на повторные backend/deploy изменения, затем полный Linux CI run `47570658225` прошёл 2/2 на head `5b303551b1cab63d1ec07127f9770f47a5f31fd8` и PR был squash-merged в `b8f6863c79ec901762b6df99cd926b1fa1e2551c`.
4. Production/staging не менялись, deploy workflow не запускался.

## Итог

В `feat/next-monorepo` `apps/public` отсутствует, app/runtime/build references отсутствуют, provenance сохранён. PR #100 и #103 merged без production/staging deploy.

## Public City / Destinations, 2026-12-06

Начат следующий шаг Legacy API Retirement в отдельной ветке от merge SHA
`b8f6863c79ec901762b6df99cd926b1fa1e2551c`. После merge #84 ветка обновлена
merge-коммитом `2eca5a369` относительно актуального mainline
`af18d8367859aa46b62f31d48e248d53f9e4112b` без переписывания опубликованной
ветки. `/api/public/destinations` и
`/api/public/cities/:slug` всегда принадлежат typed handlers; `server.js` больше
не содержит legacy route fallback и не прогревает legacy destination/city
response caches. Прогрев destination DTO выполняется существующим typed read
stack warmer. Social preview городского URL также использует typed city DTO.

Legacy `buildPublicCityPage` и `buildPublicDestinations` остаются для oracle
скрипта `city:parity`; city social preview в production `server-entry` теперь
использует typed builder. Прямой legacy вызов `server.js` сохраняет прежний
social-preview callback. `dto.js` и `server.js` не удалялись. DTO содержимое не менялось. Существующий parity отчёт на полном каталоге, Москве и
Московской области зафиксирован в `backend-typescript-migration.md` (2026-07-01),
включая live smoke 154 events / 24 venues для Москвы. Новый live parity здесь
не выполнялся; production/staging не использовались.

Первичный локальный прогон был 343 passed / 1 skipped на временной PostgreSQL
`127.0.0.1:55432`; обновлённый финальный run после parity fixes — 344 passed /
1 skipped на отдельной БД `127.0.0.1:55436` (см. ниже). Typecheck прошёл. Runtime startup scripts теперь идут через typed
`server-entry.ts`. Первичный `db:deploy` на существующую локальную БД
`127.0.0.1:5437` остановлен ошибкой `PlaceType already exists`; recovery не
выполнялась, возможная failed migration запись оставлена без вмешательства.

Parity выполнен на отдельном одноразовом PostgreSQL `127.0.0.1:55436` со
синтетическим fixture: Москва, Санкт-Петербург, Коломна/Московская область,
три будущих saleable events и три venues. Сравнивались destinations list и
семантические поля city/session/venue/landing/stats для `moskva`,
`sankt-peterburg`, `moskovskaya-oblast`, плюс неизвестный slug. Все четыре
результата совпали; неизвестный город возвращает not found. Совпали title,
description, type и canonical URL typed/legacy social preview для Москвы;
refresh destinations повторно дал тот же semantic output. HTTP tests проверяют
200 JSON city response, `refresh=1` forwarding и 404 `{ error: "not_found" }`.

Первый parity выявил потерю `venueId` в typed city sessions и отличающийся
`city.title` региональной страницы. Оба расхождения исправлены, assertions
сохранены. `pnpm backend:typecheck` прошёл; полный backend suite на этой БД —
344 passed, 1 skipped. Финальный Linux CI run `47575236237` завершился 3/3,
после чего PR #105 squash-merged в `a5c5bd1363cd1ab03fb98fce6348736ced5bdc62`.
Production/staging/deploy не затрагивались.

Очередь API Retirement агента №3: Event PDP, Venue PDP, Search, Home / Landings,
Articles отдельными PR. Для каждого направления обязательны contract/parity;
удалять только его legacy handlers/caches/warmups. `server.js` и `dto.js`
сохраняются до переноса всех consumers и фиксации единой typed data access
архитектуры. Агент №5 и PR #101/#104 на HOLD до завершения API Retirement; его
изменения сохраняются для последующей интеграции без нового каталожного кеша или
duplicate build path. SSR/RSC очередь агента №2 возобновляется после завершения
обеих очередей.

## Public Event PDP, 2026-12-06

Работа ведётся отдельно от #105 в ветке `codex/legacy-event-pdp-20261206` от
mainline `a5c5bd1363cd1ab03fb98fce6348736ced5bdc62`. Typed
`GET /api/public/events/:slug` регистрируется без runtime feature flag; из
`server.js` удалены legacy handler и его ключи в общем response cache.
`DAIBILET_TS_PUBLIC_EVENT` удалён из backend env schema и env examples.
`/api/public/events/freshness` остаётся в legacy router как отдельный collection
endpoint.

Event social preview использует injected `buildPublicEventDto` из
`server-entry.ts`; прямой runtime import `buildPublicEventPage` из `dto.js`
удалён из `server.js`. Legacy builder остаётся в parity script как oracle и не
удаляется до завершения всех миграций.

Добавлена проверка HTTP 404 JSON для отсутствующего event и тест, что social
preview передаёт slug в typed builder и строит title/description/canonical/image
из его DTO. Для проверок поднята отдельная disposable PostgreSQL на
`127.0.0.1:55437`, применены migrations и после прогона контейнер удалён.
`pnpm db:generate` в этом worktree сначала запускался с dummy URL без подключения
к БД; `pnpm backend:typecheck` прошёл. Event PDP integration test сравнил typed и
legacy DTO на synthetic Moscow event (основные поля и множество session IDs),
а handler/warmup/social-preview tests прошли в полном backend suite: 346 passed,
1 skipped. Linux CI run `47576811418` завершился 3/3 (backend/web validation,
catalog PostgreSQL integration, buyer mail PostgreSQL test). Production/staging
не использовались.

## Public Venue PDP, 2026-12-06

Основа отдельной ветки `codex/legacy-venue-pdp-20261206` — merge SHA
`01ce086c821121eb2a2003154cc1e67f60097fdd` после PR #106. Typed handler теперь
всегда владеет `/api/public/venues/:slug`, `/event-counts` и `/map-tip`;
legacy detail response-cache branch и map-tip branch из `server.js` удалены.
Venue social preview получает `buildPublicVenueDto` из `server-entry.ts`; runtime
импорты `buildPublicVenuePage`, `publicVenueSlug`, `publicVenuePageTemplate` и
legacy map-tip handler удалены из `server.js`. `DAIBILET_TS_PUBLIC_VENUE`
удалён из env schema и актуальных env/deploy инструкций. Typed venue cache и
существующий read-stack warmup сохранены.

Публичный DTO builder, SQL и grouping не менялись. Route tests подтверждают typed
владение, сохранение 404 JSON/cache headers, event-counts payload и вызов
injected venue builder из social preview с canonical URL. DB semantic parity
сравнила legacy и typed детали синтетической московской candidate Location без
событий: slug, имя, город, статус, описание, canonical path, event count,
sessions и stats совпали; fixture удаляется в `finally`. Backend typecheck PASS.
Полный backend suite на disposable PostgreSQL `127.0.0.1:55438` после `db:deploy`:
350 passed / 1 skipped. PR #107 squash-merged в
`050b5b57bbf3d3fa5d88033fa9f416932f0e93c3`; Linux CI run `47635342679` завершился
3/3. Production/staging не использовались; disposable PostgreSQL был удалён после
тестов.

## Public Search, 2026-12-06

Работа была выполнена в отдельной ветке `codex/legacy-search-20261206` от основы
после PR #107 `050b5b57bbf3d3fa5d88033fa9f416932f0e93c3`. Оба API
endpoint — header autocomplete `/api/public/search` и full results
`/api/public/search/results` — уже используют typed DTO builders, но до этой
итерации оставались в legacy router и общем `publicResponseCache`. Добавлен
typed route handler, зарегистрированный в `server-entry.ts`; legacy branches,
их cache keys и runtime import search DTO builders удалены из `server.js`.
Параметры поиска передаются builder без преобразования, DTO/SQL не менялись.

Handler tests проверяют точную передачу query для обоих endpoint, response
payload/cache headers и оставление non-GET/unrelated paths без изменений. Backend
typecheck PASS; полный backend suite на disposable PostgreSQL `127.0.0.1:55439`:
353 passed / 1 skipped. PR #108 squash-merged в `fd63634abfae1354633fffb515d39b3e4d8481e1`;
Linux CI run `47636458384` завершился 3/3. Изменение обеспечивает route-level
contract parity, поскольку вызываются те же builders и передаются те же
`URLSearchParams`. Production/staging не использовались.

## Public Home / Landings, 2026-12-06

Изменение реализовано отдельной веткой `codex/legacy-home-landings-20261206` от
merge SHA PR #108 `fd63634abfae1354633fffb515d39b3e4d8481e1`. Typed route handler
получил владение `/api/public/home`, `/api/public/home/preview`,
`/api/public/landings-catalog` и `/api/public/landings/:slug`; соответствующие
branches и route-response cache удаляются из `server.js`. Home cache и warmup
перенесены в TS DTO boundary; существующие legacy DTO builders/SQL не меняются.
Landing DTO cache сохраняет TTL, ключи с city scope, response contract и
single-flight; cache invalidation не позволяет старой сборке перезаписать
обновлённую запись. Общий read-stack warmup сохраняет preview и две основные
landing страницы через typed cache warmer.

Три handler tests проверяют Home refresh/invalidation и cache headers, передачу
decoded landing slug и нормализованного city, прежний `null` payload, а также
неперехват нерелевантных маршрутов. Изменён fail-closed regression test так,
чтобы Home проверялся через новый typed route owner, а catalog fallback
оставался проверен через legacy owner. Backend typecheck PASS после локального
`pnpm db:generate` (dummy URL, без DB connection); целевые handler/fail-closed
tests PASS 4/4. Полный backend suite на disposable PostgreSQL `127.0.0.1:55441`:
356 passed / 1 skipped. Контейнер удалён после теста. PR #109 squash-merged в
`8dffbb0898b16f8e69242aff3c2b1a73262ea220`; CI run `47637748825` завершился
3/3. Production/staging/deploy не использовались.

## Public Articles, 2026-12-06

Работа продолжается в отдельной ветке `codex/legacy-articles-20261206` от merge
SHA PR #109 `8dffbb0898b16f8e69242aff3c2b1a73262ea220`. Переносятся typed owners
для `/api/public/articles` и `/api/public/articles/:slug`, а также social preview
`/blog/:slug`, который ранее напрямую импортировал legacy `buildPublicArticlePage`
из `dto.js`. Existing list/detail DTO builders и SQL остаются прежними; переносится
лишь route/cache ownership и social-preview builder injection. Сохраняются
query mapping списка, публичные cache headers, missing article JSON/404 и article
social metadata/canonical/OG-image behavior. TS article cache получает
single-flight и generation guard при invalidation, как у ранее перенесённых
public read paths.

Три handler tests проверяют список/query mapping, detail decode и 404, а также
неперехват других методов/путей. Добавлена проверка injected typed article
builder для social preview, включая SEO description cleanup, canonical path и
OG image suffix. Backend typecheck PASS; полный suite на disposable PostgreSQL
`127.0.0.1:55442`: 360 passed / 1 skipped; handler и social-preview tests 10/10.
Disposable container удалён после прогона. PR/CI ожидаются. Production/staging/deploy
не использовались.
