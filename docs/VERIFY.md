# DAIBILET VERIFY — проект v1 (26.12.2026)

**Статус:** проект для согласования; не изменение правил репозитория, доступа или production.

## 1. Общий цикл

Дополнение к действующим AGENTS и приватному Kanban Control Center, не второй реестр. Одна карточка, постоянный ID, исполнитель; WIP=1. Перед началом: ID, точная ревизия/артефакт, границы, критерий завершения (DoD), запреты/разрешения, ближайший проверяемый шаг. Облачный контур предпочтителен. При временной недоступности Kanban продолжать только ранее зарегистрированную и явно поручённую обратимую локальную работу по подтверждённому ID в прежних границах; отсутствие прав не считать техническим сбоем; после восстановления сверить карточку и внести дельту один раз.

Исполнитель фиксирует фактический diff и самопроверку. Независимый проверяющий повторяет ключевые проверки и сверяет источники/границы. BUILT/QA_PENDING → VERIFIED или HOLD с точной причиной. RELEASE/PUBLISHED/INDEXED — отдельные факты. Смена SHA/входов делает прошлую оценку исторической; оценки исполнителя и аудитора раздельны, расхождение ≥15 п.п. сверяет DOT. Не ставить GO на основании synthetic fixture, зелёного CI или обещания.

При частичном HOLD сохранить причину и условие снятия, продолжать остальные разрешённые записи в пределах WIP. Перевод в проверку/HOLD освобождает WIP разработки только при фактической приостановке или передаче работы; продолжающаяся работа остаётся в WIP. Не повторять бессмысленно один и тот же отказ. Не расширять права и не автоматически разрешать production.

## 2. Проверки по типу задачи

| Тип | Передача в независимую QA | Условия завершения этапа |
|---|---|---|
| WEB/CityFirst | Exact SHA, Node 22, pnpm 11.7.0, установка с `--frozen-lockfile`; backend/web typecheck, backend:test:ts, web:test:ci, web:build; штатный PG integration и конкретный регрессионный сценарий. Для P0 дополнительно: таймаут ≠ ложный 404, узкая ревалидация не трогает чужой кэш, реальные same-cut DTO/ID/порядок, lifecycle/epoch/rollback; повторяемый Linux A/B CPU/PSS/p95, без глобальных чтений и неожиданных 5xx. | Независимый отчёт на том же входе/SHA. Live rollout/48h не подменяются локальным PASS. |
| EventPage rewrites | Источник и факты; дедуп по canonical EventPage, не считать слоты отдельными рерайтами; itemId+sourceHash, без выдумок/воды. CI содержит editorial-text.test.js и build-active-rewrites-register.test.mjs. Независимая содержательная QA отдельно от структурной. | Отдельно готовые/переданные/реально опубликованные/индексируемые. HOLD конфликтных ID отдельно. Публикация требует допуска; receipt с фактическим результатом, не только preflight PASS. |
| Хабы/PDP | Registry + актуальные manifest/standards, стабильные ID, источники по утверждениям, проверка дубликатов/типов связей и canonical; неподтверждённое null/HOLD. Согласованно обновить manifest, registry и отчёт; сверить опубликованные направления. | Раздельные результаты по содержанию, geo, entrance, photo, routes, publication. Не считать дочерние разделы самостоятельными PDP. |
| Media | Источник + assetId/bindingId; оригинальные байты SHA256/MIME/size, визуальный объект, права/атрибуция отдельными QA; точные manifest/ссылки. Media Producer дополнительно проверяет статическую доставку/fallback без синхронной внешней загрузки. Ticketscloud: без содержательного редактирования, обработка только в согласованных границах. | ACCEPTED только с тремя независимыми положительными receipts и подтверждённой binding; Web mapping отдельно, PREVIEW ≠ accepted, no-source ≠ unknown; production отдельно. |
| SEO | Только чтение: два полных 7-дневных периода с учётом задержки, отдельно Google/Яндекс, источник/даты/покрытие, Events/Places/хабы/Журнал, sitemap/index exclusions/5xx. Не считать отсутствующие данные нулями, не запускать нагрузочный обход и переиндексацию. | Воспроизводимый JSON/CSV и краткий отчёт, перечислить недоступные метрики, без изменений прав и production. |

## 3. Receipt в существующей карточке

ID • дата • SHA/версия • входной cut • фактический diff • команды/проверки и их результаты • независимый reviewer • фактические счётчики результатов • оставшиеся HOLD с причиной/условием снятия • следующее действие.

Сначала подтвердить сохранённый результат, затем статус Done по выбранному DoD. Отчёты только дельтой; очищать восстановимые временные сборки по Repository Hygiene, не уничтожая уникальные данные.

## 4. Внедрение после согласования

Один короткий `docs/VERIFY.md` в основном репозитории, ссылка из существующего AGENTS.md / Control Center. В энциклопедии — только ссылка на общий процесс и действующие standards, не копировать критерии. Receipt вести в текущих карточках Kanban. PR с независимой приёмкой на точном SHA, не менять hooks/ruleset/права/production.

## Проверенные источники

- [DAIBILET AGENTS.md](https://github.com/Twisterrrrr/daibilet/blob/15c0857771fb57049fce44ce6c5601b7eebe411d/AGENTS.md) — blob 27864daf770ee47902b565f16a0b8e3d178dc261; Control Center, WIP, offline, оценки, Hygiene.
- [DAIBILET .github/workflows/ci.yml](https://github.com/Twisterrrrr/daibilet/blob/15c0857771fb57049fce44ce6c5601b7eebe411d/.github/workflows/ci.yml) — blob b5c42b8f5322699b0a3daa5400c689a531188f95; buyer-ticket-mail-db-test, validate-build-test, catalog-postgres-integration; также db:validate/generate/typecheck/deploy, hub:check-image-map и admin:build.
- [Encyclopedia AGENTS.md](https://github.com/Twisterrrrr/daibilet-encyclopedia/blob/5bca6ef5df3c064693cfa1683c850b0112cd0c10/AGENTS.md) — blob 62b7ff3fde494e5658df4acbe19f673ced589ac9; ссылается на standards/PLACES-RELATIONSHIP-STANDARD.md.
- [Encyclopedia MEDIA-ACCEPTANCE.md](https://github.com/Twisterrrrr/daibilet-encyclopedia/blob/5bca6ef5df3c064693cfa1683c850b0112cd0c10/standards/MEDIA-ACCEPTANCE.md) — blob 40e3c2d2dff8b121456861e79963ae87af7ea56e.

SEO, Linux A/B и специальные P0 критерии — условия конкретных задач, а не утверждение о наличии соответствующих автоматических CI-проверок.
