# Legacy Public Retirement: completion audit

Дата аудита: 2026-12-06

## Цель и границы

`apps/web` на Next.js - единственный публичный frontend. `apps/public` - замороженный Vite-прототип, не входящий в pnpm workspace и не используемый в public deploy. Контракт `/api/public/*` остаётся: имя API не означает зависимость от Vite-приложения.

Физическое удаление `apps/public` будет отдельным PR после успешной сборки и regression tests при временно отсутствующей директории. Этот PR не меняет production/staging и не включает удаление app tree.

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
| CI / Docker / deploy | Workflow/Docker не требовали app; legacy deploy entrypoints сохраняют fail-fast. Production static root — `apps/web/public/images` | PR #100 CI прошёл. PR #103 base `feat/next-monorepo` SHA `965f3e8c`; полный Linux CI ожидается до merge |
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
3. PR #103 на head `043452d4aa93bcd0d08c47671f9f87a58b34d804` retargeted на `feat/next-monorepo` SHA `965f3e8c46fbddfa43ad025dce4e01bcdc6c7884`, mergeable. Сравнение файлов PR #100 и итогового diff PR #103 показало два общих документа с отдельными Vite/provenance обновлениями; повторных backend/deploy/runtime changes нет.
4. После смены base GitHub не создал новый workflow run; этот отчёт обновлён отдельным содержательным commit, чтобы запустить полный Linux CI через событие synchronize. Production deploy не включён.

## Итог

В удалённой ветке `apps/public` отсутствует, app/runtime/build references отсутствуют, provenance сохранён. Локальные build/tests прошли; PR #103 остаётся draft до полного GitHub CI после merge/retarget. PR #100 и PR #103 не развёртывались на production/staging.
