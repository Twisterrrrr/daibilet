# Legacy Public Retirement: completion audit

Дата аудита: 2026-12-05

## Цель и границы

`apps/web` на Next.js - единственный публичный frontend. `apps/public` - замороженный Vite-прототип, не входящий в pnpm workspace и не используемый в public deploy. Контракт `/api/public/*` остаётся: имя API не означает зависимость от Vite-приложения.

Физическое удаление `apps/public` будет отдельным PR после успешной сборки и regression tests при временно отсутствующей директории. Этот PR не меняет production/staging и не включает удаление app tree.

## Production reachability и устаревшие данные

Production systemd запускает `apps/backend` через `start:ts` (`server-entry.ts`). Typed handlers обрабатывают свои маршруты, остальные запросы передаются в `server.js` как legacy handler. Следовательно, fallback-код `server.js` был достижим из production API.

В `server.js` существовал `withDataFallback`: при ошибке live builder он читал `apps/public/data.js`, собранный 2026-05-30 из prototype feeds. Это могло вернуть HTTP 200 с устаревшим демонстрационным payload для `/api/public/home` и `/api/catalog/sessions`. Также функция использовалась для `/api/admin/dashboard` с `apps/admin/data.js`.

В PR #100 commit `fix(backend): remove prototype API fallbacks` удаляет эти вызовы, `readWindowData`, fallback-фильтрацию и сортировку. При ошибке актуального builder `handleRequest` отвечает HTTP 500 с `internal_error`; статический guard и regression test проверяют отсутствие старого пути и fail-closed поведение при недоступной БД и пустом DTO snapshot. Это устраняет выдачу prototype payload и не скрывает сбой актуального источника. Допустимый last-known-good DTO snapshot остаётся отдельным штатным механизмом; это не `apps/public/data.js`.

## Зависимости и их статус

| Зона | Текущее состояние | Действие до удаления Vite tree |
|---|---|---|
| API runtime | Prototype fallback удалён из `server.js`; `/api/public/*` handlers остаются | Полный backend suite и CI на PR #100 |
| Next build | `apps/web/scripts/sync-public-assets.mjs` был no-op, сборка больше его не вызывает | Проверить `pnpm web:build` без `apps/public` |
| Asset scripts | Аудиты и image worklist перенаправлены на `apps/web/public/images`; блоговый image helper и инструкция указывают на `apps/web` | Прогнать path-based audit scripts на локальных файлах web |
| Старые migration tools | Prototype data generator, Vite static server и одноразовые port/parity transforms не имеют вызовов из CI или root scripts | Удалить как неиспользуемые; нужная логика уже живёт в web |
| Root commands | Генерация prototype `data.js` удалена; API performance command называется `public:api:perf` | Проверить `pnpm run` и lock/workspace |
| CI / Docker / deploy | Workflow и Docker config не требуют `apps/public`; legacy deploy entrypoints немедленно завершаются отказом. Продакшн static root - `apps/web/public/images` | Сверить CI и Next build после path cleanup |
| Workspace metadata | В `pnpm-workspace.yaml` пока оставлено `!apps/public`; `.gitignore` и `.gitattributes` содержат старые правила | Удалить exclusion и правила вместе с app в PR физического удаления |
| Provenance | В `apps/public/public/images` остаются tracked `SOURCES.md`, сами бинарные изображения исключены из Git и архивированы отдельно | Переместить source manifests в `docs/image-sources/legacy-public/`, сохранив относительные пути и содержимое |
| Agent/docs | Root article rules и `.cursor` blog rules переведены на `apps/web`; часть archive-era документов описывает старый no-op sync | Обновить image archive migration note и AGENTS при удалении app |

Текущая рабочая ветка имеет 216 tracked файлов внутри `apps/public`; среди них 23 `SOURCES.md` и Vite-исходники/конфигурация. Локальные ignored image copies не входят в Git и не должны случайно попасть в commit. Архив images и его manifest сверены в отчёте [image archive migration](./image-archive-runtime-migration-2026-11-13.md); перед отдельным PR удаления сохранять provenance manifests, не бинарные копии.

## Что можно удалить, а что сохраняется

- Удалить в отдельном PR: Vite `apps/public` app tree, его package-lock/config/static entrypoint и прототипный `data.js`.
- Сохранить: `apps/web`, `/api/public/*`, backend routes/builders, данные `data/ticketscloud`, `apps/web/public/images`, внешний image archive и текстовые provenance manifests.
- Не переписывать старые Git history и не удалять production image root. Локальные ignored image files не удалять автоматически.
- `server.js` и `dto.js` не удаляются вместе с Vite frontend: они всё ещё реализуют backend API маршруты. Их retirement продолжается отдельно, после parity на конкретных публичных контрактах.

## Оставшиеся этапы

1. Завершить проверки текущего PR #100: backend typecheck/test, path audits и GitHub CI.
2. В отдельной проверочной копии временно убрать `apps/public`; выполнить полный `pnpm web:build`, backend regression tests и workspace install. Повторить поиск ссылок в CI, Docker, deploy, scripts, docs и agent instructions.
3. Перенести 23 provenance manifests в `docs/image-sources/legacy-public/` и обновить image archive/agent documentation.
4. Подготовить отдельный PR, удаляющий tracked Vite app tree, `!apps/public` и устаревшие ignore/attributes rules. Не включать production deploy.
5. После физического удаления повторить build/test/CI; только затем отметить frontend retirement complete.

## Итог

Активной runtime или build-зависимости Next от Vite app после этого cleanup не ожидается. Прямой backend runtime fallback обнаружен и устраняется. Физическое удаление пока не принято как проверенное: оно остаётся отдельным PR после отсутствующей-directory build/test и переноса provenance.
