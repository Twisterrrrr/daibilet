# EventPage Auto-Publish Pilot — спецификация (20–50 страниц, 2026-12-22)

Статус: **только спецификация**. Публикации не выполнялись; нужен отдельный GO владельца на каждую волну.
Опирается на Gate v2 (`eventpage-gate-review-fixes-2026-12-22.md`) и реестр v2 PASS (2376 кандидатов).

## 1. Цель пилота

Проверить на ограниченной выборке, что автоматическая публикация PASS-кандидатов (Gate v2):
- переводит качественные события в индексируемые EventPage без ручного редакционного вмешательства;
- не меняет SEO-статус существующих URL (слоты остаются noindex, старые URL живы);
- безопасна с точки зрения robots/canonical/sitemap/JSON-LD и билетных ссылок.

Пилот не является массовой публикацией: только явно перечисленный список ID, побатчево, с обратимостью каждой страницы.

## 2. Объём и волны

| Волна | Страниц | Состав | Условия |
|---|---:|---|---|
| Wave 1 | 20 | один город (не Москва и не СПб), `linked_events = 1`, `source = TICKETSCLOUD` | сильные PASS: `desc_len >= 300`, `sessions_future_sellable >= 2`, `offers >= 1` |
| Wave 2 | до 30 (итого 50) | + другой город (20) + 5 групповых (2–3 события, один город+площадка) + 5 с `sessions_future_sellable = 1` | только после успеха Wave 1 |

Города Wave 1/2 выбираются владельцем из списка v2 PASS (например, Екатеринбург/Казань/Краснодар — вне топ-2 Москва/СПб).

## 3. Критерии включения (точный фильтр по v2)

- `decision = PASS`, `publish_eligible = true`;
- `fill_action` ∈ {`fill_from_source`, `no_change_existing`} (не `no_change_editorial` в пилоте — редакционные не трогаем);
- Wave 1: `linked_events = 1`, `future_sellable >= 2`, `offers >= 1`, `desc_len >= 300`, `source = TICKETSCLOUD`, город ∉ {Москва, Санкт-Петербург};
- нет source-identity дубля (`exclusion` пуст, `duplicate groupPages = 1`);
- кандидат не входит в список уже опубликованных EventPage и не имеет HISTORICAL-роутов;
- `event_status = READY` (подтверждён).

Список ID фиксируется владельцем (CSV) до запуска и не расширяется в процессе.

## 4. Что делается с каждой страницей

1. **Before-snapshot**: сохранить `EventPage` (summary/content/status/isIndexable/publishedAt/canonical), `EventPageRoute`, наличие в sitemap, HTML/canonical/robots/JSON-LD страницы и слота, билетные ссылки, коды старых URL.
2. **Text fill (по плану Gate)**: `summary = clipSourceSummary(verified description)`, provenance `{kind:'SOURCE_DESCRIPTION', eventId, field:'description', sourceTextLength}`, `changeNote = revisionNote` → `EventPageRevision` сохраняет предыдущее состояние (редакционный контент не затрагивается: у пилотных кандидатов его нет).
3. **READY**: перевод через существующий admin endpoint с `changeNote='pilot wave N: gate v2 PASS'` (или эквивалентная идемпотентная серверная операция после отдельного GO).
4. **Publish**: `publishAdminEventPage` → `publishedAt`, ревизия.
5. **Indexation**: только после `evaluateEventPageSeoIndexation` → `indexable=true` (READY + publishedAt + isIndexable + robots ok + canonical self + события есть); `isIndexable=true`; проверка попадания в sitemap (`sitemapIncludesPage=true`).
6. **After-snapshot** и сверка §5. Любое расхождение → страница снимается с индексации, волна останавливается.

## 5. SEO-проверки до/после (на каждую страницу)

| Артефакт | Ожидание |
|---|---|
| HTML страницы EventPage `/events/<slug>` | 200; контент/карточки; без случайного `noindex` |
| canonical | страница — self (`/events/<slug>`); слот-URL события → canonical на страницу; старые URL не меняются |
| robots | published EventPage — индексируема; физический слот — `noindex`; HIDDEN/DRAFT — не публикуются |
| sitemap | +1 запись (slug страницы), без дублей; слоты не добавлены; count изменился ровно на число опубликованных |
| JSON-LD | валиден; факты (название, площадка, даты, цены, билетные ссылки) совпадают с источником |
| внутренние ссылки | из каталога/списков ведут на `/events/<slug>` опубликованной страницы |
| билетные ссылки | `purchaseUrl`/`widgetUrl` без изменений (побайтно) |
| старые URL | событие/слоты 200 (или как было), без новых 404/503 |
| Googlebot-подобный запрос | тот же HTML/robots (без cloaking) |
| коды | 200 на странице и слотах; 404/503 не появились |

## 6. Наблюдение и метрики

- 24 ч / 72 ч / 7 дней: 200-rate страниц и слотов, отсутствие 503/404, стабильность canonical/robots, sitemap-индексация, число URL в индексе (Яндекс/Google — вручную).
- Gate-лог: решение по каждой странице (PASS/причины), fill action, provenance.
- Отсутствие дублей EventPage (source-identity, slug) и рост числа индексируемых EventPage только на размер пилота.

## 7. Откат

- Пера-страничный: `isIndexable=false` (снимает индексацию; URL остаётся 200), `status`/`publishedAt` — по решению владельца (публикация может остаться, но noindex); текст — восстановление ревизии `EventPageRevision` (или оставить source-fill как есть).
- Пакетный откат: список ID волны, скрипт последовательно снимает `isIndexable` и возвращает состояние before-snapshot; URL не удаляются (никаких 404).
- Критерий отката: любое изменение canonical/robots/sitemap/JSON-LD/билетных ссылок у ранее существовавших URL, рост 5xx/404, дубли.

## 8. Запреты и роли

- Не менять production-флаги, таймеры, SEO-политику, URL-структуру.
- Не запускать массовую публикацию; только ID из утверждённого списка.
- GO на каждую волну — владелец; подготовка before/after-снимков и сверки — исполнитель; финальное решение по расширению — владелец.
- При любом расхождении — остановка и откат, а не «продолжить и посмотреть».
