# Ideas P0 — PR-2 / PR-4 recheck and merge order (23.12.2026)

**PR-2 HEAD (remote):** `0d3bf466b8a380f8e1fa94e635844a2df53a829c` (`fix/ideas-p0-intent-city-key-20261222`)
**PR-4 HEAD (remote):** `9b7d4a2e5c1baa7659773bad4e2c985d73393cb5` (`feat/ideas-p0-weekend-landing-20261222`, stacked on PR-2)
**PR-A new:** `d86c044f6` (`fix/ideas-p0-sitemap-html-contract-20261222`)
**PR-B new:** `f3e40c4e2` (`fix/ideas-p0-moscow-snapshot-validation-20261222`)

**Вердикты:** PR-2 — **HOLD (FAIL)**; PR-4 — **HOLD (FAIL)**.
**Release:** HOLD до исправления, отдельной независимой приёмки и owner GO. Production не менялся.

## 1. PR-2 — Intent × City: HOLD

Авторские тесты (`catalog-city-slug.test.ts`) — 7/7 pass, но DOT-контрпримеры воспроизводятся на неизменённом HEAD:
1. **Fallback без city DTO снова отправляет SEO-слаг, а не API-key.**
   `resolveCatalogCityApiSlug('saint-petersburg', {loadCity: miss/unavailable})` → `saint-petersburg` (нужен `sankt-peterburg`); `moscow` → `moscow` (нужен `moskva`). `cityLookupSlug` маппит только `nizhny-novgorod`/`veliky-novgorod`.
2. **SSR пресеты интентов отсутствуют в клиентском URL-запросе.**
   `IntentCollectionView` передаёт в `CatalogShell` только `routeCity`, без `intent filters/basePath`; `CatalogShell` строит query из `parseCatalogPageQuery(URLSearchParams)`; для `na-vyhodnye`, `do-2000` и др. ключ/фильтры SSR ≠ клиент (key mismatch воспроизведён), гидратация уходит в незапланированный запрос без пресета.
3. **Sitemap/noindex.** Для pilot-городов sitemap-count не вызывается (существующая skeleton policy); после исправлений A HTML-контракт sitemap теперь следует served HTML, но согласованность с robots/метаданными PR-2 на реальном SSR не доказана.

## 2. PR-4 — «На выходных»: HOLD

Авторские тесты (`weekend-window/events/seo`, `catalog-city-slug`) — 29/29 pass, но DOT-контрпримеры воспроизводятся:
1. **Один EventPage в обоих блоках + неверная дата карточки.** Раздельные dedup-карты `current`/`next`: две строки одного EventPage (слот 26.12 и слот 02.01) попадают в оба блока; карточка current сохраняет primary `startsAt` 28.12 вместо выбранного слота 26.12 (`EventCard` не получает selected slot).
2. **Sold-out слот обходится.** `upcomingSlots:[{startsAt, vacant:0}]` + строка `vacant:3`, тот же `startsAt` → primary row добавляется как отдельный кандидат и проходит.
3. **Часовые пояса/окна.** Национальная страница использует `SITE_TIME_ZONE` (Europe/Moscow) для всех площадок: Владивосток 25.12 14:30Z (=26.12 00:30 локально) выпадает из current; `resolveCityTimeZone('Анадырь')` и `('Горно-Алтайск')` → `Europe/Moscow`. Окна `current/next` в city-маршруте считаются `resolveCityTimeZone(cityName)`, но fallback-карта неполная.
4. **Пагинация/CTA.** Один запрос `limit=200` без добора страниц (`hasMore` не обрабатывается); `weekendRangeHref` = `/events?from=…&to=…` без города.
5. **Sitemap/noindex согласованность.** Robots/метаданные по-прежнему на прежнем базисе `date=weekend` (счётчик intent-пресета), а SSR-блоки — по двум окнам; при пустых окнах/отказе API возможен `index` при пустом контенте. ISR 300s не гарантирует обновление окна после полуночи (риск rollover остаётся).
6. **Унаследованные блокеры PR-2** (fallback city-key и клиентская гидратация) присутствуют, т.к. PR-4 stacked на PR-2.

## 3. Merge-tree (read-only, `origin/feat/next-monorepo` @ `abe0eed6f`)

| Комбинация | Результат |
|---|---|
| A `d86c044f6` → base | clean |
| B `f3e40c4e2` → base | clean |
| A + B | конфликт только `apps/web/scripts/ci-test-files.txt` (обе ветки добавили строки в конец) → оставить оба набора |
| A + PR-2 `0d3bf466b` | clean |
| B + PR-2 | clean |
| A + PR-2 + PR-4 / B + PR-2 + PR-4 | конфликт только `apps/web/scripts/ci-test-files.txt` (weekend-тесты) → оставить все строки |

## 4. Явный порядок merge и выпуска

1. **A** `d86c044f6` — merge в `feat/next-monorepo` (clean).
2. **B** `f3e40c4e2` — merge после A; разрешить только `ci-test-files.txt` (оставить оба набора тестов). `#192` уже в prod и в ancestry B (`a5c9f0e87`) — **не дублировать**.
3. **Deploy только API-first**: backend B (`f8406f418`, `catalogRevision`) → затем web B (`f3e40c4e2`). A web-деплой — в том же batch только после независимой приёмки.
4. **PR-2** — HOLD: сначала устранить fallback city-key и клиентскую гидратацию, повторить браузерную приёмку 11 URL и API totals; затем merge после A/B (merge-tree чист, но требуется интеграционный build A+B+PR2).
5. **PR-4** — HOLD: после PR-2 устранить дубли/selected-slot/vacant=0/timezone/пагинацию/CTA/rollover и согласовать robots+sitemap с окнами; затем merge/rebased после PR-2 с разрешением `ci-test-files.txt`.
6. **Никакого Web-деплоя / production writes / SEO redirect-canonical изменений** до отдельной независимой приёмки и owner GO.
