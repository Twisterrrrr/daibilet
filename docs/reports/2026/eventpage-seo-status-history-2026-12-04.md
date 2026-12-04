# EventPage SEO status history — 2026-12-04

## Реализация

Автоматический `reconcileActiveRewriteIndexability` теперь сохраняет запись в
`EventPageSeoStatusHistory` при каждом переходе `isIndexable` между `true` и
`false`. Запись и изменение EventPage выполняются в одной транзакции вместе с
обычной ревизией страницы: ошибка вставки аудита откатывает весь переход.

Для каждой записи сохраняются:

- `eventPageId`;
- `previousSeoStatus` и `newSeoStatus` (`INDEXABLE` / `NOINDEX`);
- код причины;
- наличие активных продаваемых сеансов;
- наличие продаваемого продукта (включает open-date продукт без конкретного сеанса);
- время пересчёта;
- версия алгоритма (`eventpage-indexability-v1`).

Причины: `ACTIVE_SALEABLE_PRODUCT`, `NO_ACTIVE_SALEABLE_PRODUCT`,
`MISSING_SELF_ROUTE`, `CANONICAL_MISMATCH`. Dry-run показывает те же причину,
признаки и версию, но не создаёт запись. Изменение одного canonical без смены
SEO-статуса в журнал не добавляется.

Журнал append-only: PostgreSQL trigger запрещает `UPDATE` и `DELETE`. Внешний
ключ на EventPage намеренно не задан, чтобы объединение или удаление страницы не
удаляло историю. GET admin EventPage (`/api/admin/event-pages/:id`) возвращает
записи в `seoStatusHistory`, новые первыми.

История начинает накапливаться после применения миграции и выпуска backend.
Ретроспективное заполнение старых переходов не выполняется: исходные значения
`isIndexable` не сохранились в прежних ревизиях, поэтому восстановить прошлые
причины достоверно нельзя.

## Проверки

- `node --test apps/backend/src/event-pages.test.js` — 14/14 пройдены.
- `pnpm backend:typecheck` — пройден.
- `pnpm --filter @daibilet/db db:validate` — пройден.
- `pnpm --filter @daibilet/db db:generate` — пройден.
- `migrate deploy` на отдельной disposable PostgreSQL — 66/66 миграций,
  включая новую; production не подключался.
- Проверка на disposable PostgreSQL: добавление аудита работает, попытка
  изменить запись отклоняется trigger-ом, исходная строка остаётся.
- Полный `pnpm backend:test:ts` — 308/308 пройдены на мигрированной disposable
  PostgreSQL. Первый запуск на локальном default DB выявил устаревшую схему
  `Venue.editorialTitle`; повторный прогон на изолированной БД с актуальными
  миграциями прошёл полностью.

## Выпуск

Production не менялся. Перед выпуском новую миграцию нужно применить штатным
deployment-процессом вместе с backend-кодом; она additive, но новая версия
admin GET ожидает таблицу истории. После выпуска можно проверить первый
реальный переход и прочитать его через `seoStatusHistory`.
