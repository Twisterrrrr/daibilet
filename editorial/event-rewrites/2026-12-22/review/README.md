# EventPage rewrite work

Working branch: `editorial/event-rewrite-work-2026-12-22`.

The source snapshot under `ready/` and its manifest remain immutable. Reviewed drafts are stored separately.

- `review/batch-001-review.jsonl`: first 10 source items, source text, rewritten text, source hash and QA results.
- `ready/batch-001-reviewed.jsonl`: 9 QA-passed items from the first 10; one venue identity conflict remains HOLD.
- `review/batch-001-items-011-020-review.jsonl`: source items 11-20 with independent QA notes.
- `ready/batch-001-items-011-020-reviewed.jsonl`: 10 QA-passed items from source items 11-20.
- `review/batch-001-items-021-030-review.jsonl`: source items 21-30 with independent QA notes.
- `ready/batch-001-items-021-030-reviewed.jsonl`: 10 QA-passed items from source items 21-30.

Rules: preserve itemId, eventPageId and sourceHash; do not alter facts, dates, duration, venue, inclusions or visit conditions; minimum two paragraphs and no shorter than the source; do not pad with generic claims; unresolved identity/source conflicts remain HOLD. No production, SEO, sitemap, import, or main-branch changes.


## Единая рабочая ветка редакции (24.12.2026)

Задача `EDITORIAL.REWRITE-BATCHES`. Для следующих редакционных итераций используем эту существующую ветку, а не отдельный worktree/ветку на каждый батч. Уже созданные ветки `editorial/event-rewrite-batches-2026-12-22`, `editorial/rewrite-pilot-2026-12-22` и цепочка исправлений остаются историческими источниками; не удалять, не перезаписывать и не принимать их целиком без сверки.

### Идентичность и формат

Единица учёта - каноническая EventPage, не физическое событие или сеанс. Для каждой записи:

- `eventPageId` - обязательная стабильная связь с EventPage; `itemId`, `sourceHash` и версия хеша - точные значения из исходного реестра; отсутствие исходника фиксируется null, а не новым выдуманным хешем.
- `sourceEventIds` и подтверждённые ссылки поставщика - сохранять для проверки, не сопоставлять физические ID со страницами по порядку массивов. Не объединять разные площадки, тарифы, программы или сеансы на основании похожего названия.
- `draftMarkdown` и `draftSha256` - рабочая версия; `approvedRewriteMarkdown` и `approvedRewriteSha256` - отдельно принятая версия. Ревизии не смешивать. Общий текст гастролей/повторной программы может храниться один раз, с явными ссылками на него, а локальные условия - отдельно.
- `editorialDecision` и `releaseEligibility` - независимые статусы. PASS по источнику не означает готовность импорта. Если недостаточно фактов, компактный текст или HOLD; не дополнять объём служебными фразами.
- `publicationStatus` - только по подтверждённой квитанции; HTTP index eligibility отдельно от фактического попадания в Google/Яндекс. Новые батчи по умолчанию `importAuthorized: false`.

Перед новым батчем сверить существующий реестр по eventPageId + itemId + sourceHash, чтобы не повторять готовые тексты. При разногласии между действующей и исторической версией оставить обе ссылки и HOLD. В приоритете страницы, ранее виденные GSC, затем активные уникальные продукты с подтверждёнными офферами/сеансами.

### Границы хранения и выпуска

Репозиторий публичный. Здесь хранить только разрешённые к публичному размещению редакционные файлы и документацию; полный актуальный production-экспорт, исходные записи с непубличными полями, приватные артефакты/квитанции и данные доступа не коммитить. Консолидированный внутренний реестр хранится отдельно под контролем владельца; его точный указатель и SHA передаются владельцу приватно. Это не второй источник редакционной истины: публичная ветка содержит только разрешённое представление. Перед переносом новых записей в Git проверить состав и аудиторию.

Никакого runtime wiring, merge в `feat/next-monorepo`, deploy, изменения SEO-флагов или массового импорта из этого README. Выпуск только отдельной проверенной партией с текущим sourceHash, canonical identity, реальной доступностью и разрешением владельца. Не выдавать групповые ссылки, HOLD или количество физических слотов за готовые опубликованные страницы.
