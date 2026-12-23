# Аудит открытых PR Daibilet: 49 PR, статусы и единая очередь (24.12.2026)

**База сверки:** `origin/feat/next-monorepo` @ `fd592c0d1` (после merge #207).
**Объект:** все 49 открытых PR `Twisterrrrr/daibilet` (#2 ... #210) и 6 открытых Issues.
**Границы:** ничего не мержили и не закрывали; production менялся только read-only
запросами (GET/HEAD/Chromium); новые фичи не создавались.

## 2026-12-24 — Перенос неактивных PR в Issues (актуальный срез)

После первой уборки (#211, предшествующий срез 45 open) по решению владельца закрыто ещё **29 PR без merge**, создано **12 тематических Issues #212–#223**. Проверка GitHub: **16 open PR**, из них 15 рабочих и #211 (docs). Все 29 remote-веток после закрытия повторно сверены по исходным HEAD; ветки не удалены. Закрытие означает снятие старого diff из активной очереди, не исправление дефекта, не отказ от инициативы и не публикацию. В Issues сохранены точные SHA, основания, зависимости и условия возврата. Исторический аудит ниже не переписывается.

| Backlog issue | Задача | Закрытые PR с квитанциями |
|---|---|---|
| [#212](https://github.com/Twisterrrrr/daibilet/issues/212) | Финконтур Admission / checkout / order access | [#49](https://github.com/Twisterrrrr/daibilet/pull/49#issuecomment-8012623821), [#5](https://github.com/Twisterrrrr/daibilet/pull/5#issuecomment-8012624831), [#2](https://github.com/Twisterrrrr/daibilet/pull/2#issuecomment-8012624529) |
| [#213](https://github.com/Twisterrrrr/daibilet/issues/213) | My Day: остаток UX и добавление событий | [#58](https://github.com/Twisterrrrr/daibilet/pull/58#issuecomment-8012624219) |
| [#214](https://github.com/Twisterrrrr/daibilet/issues/214) | Узкие оптимизации DTO и EventPage после профилирования | [#147](https://github.com/Twisterrrrr/daibilet/pull/147#issuecomment-8012628814), [#148](https://github.com/Twisterrrrr/daibilet/pull/148#issuecomment-8012627772), [#189](https://github.com/Twisterrrrr/daibilet/pull/189#issuecomment-8012628069) |
| [#215](https://github.com/Twisterrrrr/daibilet/issues/215) | CityFirst readiness harness и Events Picker offline | [#152](https://github.com/Twisterrrrr/daibilet/pull/152#issuecomment-8012628444), [#155](https://github.com/Twisterrrrr/daibilet/pull/155#issuecomment-8012633541) |
| [#216](https://github.com/Twisterrrrr/daibilet/issues/216) | EventPage: архитектура публикации и URL-политика | [#178](https://github.com/Twisterrrrr/daibilet/pull/178#issuecomment-8012633218), [#162](https://github.com/Twisterrrrr/daibilet/pull/162#issuecomment-8012632880), [#191](https://github.com/Twisterrrrr/daibilet/pull/191#issuecomment-8012633840), [#190](https://github.com/Twisterrrrr/daibilet/pull/190#issuecomment-8012637400) |
| [#217](https://github.com/Twisterrrrr/daibilet/issues/217) | Редакционная очередь: наследие rewrite PR и связь с contracts | [#205](https://github.com/Twisterrrrr/daibilet/pull/205#issuecomment-8012638062), [#204](https://github.com/Twisterrrrr/daibilet/pull/204#issuecomment-8012637029), [#203](https://github.com/Twisterrrrr/daibilet/pull/203#issuecomment-8012637672), [#32](https://github.com/Twisterrrrr/daibilet/pull/32#issuecomment-8012640974) |
| [#218](https://github.com/Twisterrrrr/daibilet/issues/218) | Типизация Events при импорте и совместимость Places | [#136](https://github.com/Twisterrrrr/daibilet/pull/136#issuecomment-8012640695), [#131](https://github.com/Twisterrrrr/daibilet/pull/131#issuecomment-8012669709) |
| [#219](https://github.com/Twisterrrrr/daibilet/issues/219) | Editorial Gateway: архитектурная приёмка и контракт Places PDP | [#92](https://github.com/Twisterrrrr/daibilet/pull/92#issuecomment-8012640311) |
| [#220](https://github.com/Twisterrrrr/daibilet/issues/220) | Новый год: authoritative date slots | [#160](https://github.com/Twisterrrrr/daibilet/pull/160#issuecomment-8012639914) |
| [#221](https://github.com/Twisterrrrr/daibilet/issues/221) | CityFirst Places: city-only scope и canonical sitemap | [#169](https://github.com/Twisterrrrr/daibilet/pull/169#issuecomment-8012643370), [#181](https://github.com/Twisterrrrr/daibilet/pull/181#issuecomment-8012644037), [#166](https://github.com/Twisterrrrr/daibilet/pull/166#issuecomment-8012643666) |
| [#222](https://github.com/Twisterrrrr/daibilet/issues/222) | Prepared Landings XML: legacy + v2 | [#182](https://github.com/Twisterrrrr/daibilet/pull/182#issuecomment-8012642562), [#180](https://github.com/Twisterrrrr/daibilet/pull/180#issuecomment-8012645930) |
| [#223](https://github.com/Twisterrrrr/daibilet/issues/223) | Остаточные дефекты Web SSR / sitemap | [#14](https://github.com/Twisterrrrr/daibilet/pull/14#issuecomment-8012664986), [#90](https://github.com/Twisterrrrr/daibilet/pull/90#issuecomment-8012666615), [#95](https://github.com/Twisterrrrr/daibilet/pull/95#issuecomment-8012668187) |

**Живые PR:** #186, #187, #188, #192, #193, #194, #195, #196, #197, #199, #200, #201, #208, #209, #210; #211 — документация. Ideas (#192/#194/#200), Lite #208, EventPage #209 и отдельный P0 #210; CityFirst — единая интеграционная цепочка; #199/#201 — единственный согласованный alerting. Приёмка не означает GO на merge/deploy. После review и merge #211 останется 15. Не открывать новые PR без конкретного готовящегося к интеграции изменения; задачи/планы ведутся в Issues. Никаких production операций, rebase/force-push или удаления веток в ходе этой уборки.

## Методика

1. `gh pr list/view --json` по каждому PR: метаданные, коммиты, файлы, checks, ревью,
   комментарии.
2. `git merge-tree --write-tree` к `origin/feat/next-monorepo`: реальная
   конфликтность без изменения рабочего дерева.
3. `git cherry` + сравнение blob'ов файлов PR с mainline: какие коммиты уже
   patch-эквивалентны, какие файлы совпали с mainline, что осталось уникальным.
4. Сверка с mainline по ключевым символам и модулям каждого кластера.
5. Сверка с документами: `docs/decision-log.md`, `docs/Tasktracker.md`,
   отчётами mainline и невлитых веток (`integrate/cityfirst-20261223`,
   `docs/ideas-p0-stabilization-20261222`, `docs/cityfirst-*`, `docs/prepared-*`).
6. Read-only проверки production: sitemap-индекс и дочерние карты, robots,
   страницы тематических лендингов, выборка URL из venues.xml, браузерный
   smoke чипов «новый год» (Chromium, networkidle).

Owners указаны по зоне владения из `AGENTS.md` и префиксу ветки: assignee и
reviewers в GitHub нигде не выставлены (0 review у всех 49 PR).

## Сводка статусов

| Статус | Кол-во | PR |
|---|---|---|
| READY_FOR_REVIEW | 16 | #186, #187, #188, #189, #190, #191, #192, #194, #195, #196, #197, #199, #200, #201, #206, #209 |
| NEEDS_FIX | 7 | #14, #90, #95, #131, #162, #193, #210 |
| DUPLICATE_SUPERSEDED | 3 | #72, #170, #185 |
| ALREADY_DELIVERED | 1 | #171 |
| DEFERRED | 9 | #2, #5, #49, #58, #147, #148, #152, #155, #178 |
| BLOCKED | 13 | #32, #92, #136, #160, #166, #169, #180, #181, #182, #203, #204, #205, #208 |

Все 49 PR имеют `merged_ancestor = 0`: ни один head не является предком mainline.
Полностью patch-эквивалентных коммитов в mainline: 2 у #58, 3 у #170 и 3 у #171;
у остальных `cherry_plus` равен числу коммитов PR.

## Уборка канбана 24.12.2026 (после аудита)

Решения владельца применены в день аудита. База: `origin/feat/next-monorepo` @
`817362b59` (#206 и #207 merged). Production не менялся; массовых merge и rebase
не было.

- Закрыто 4 PR: #171, #170, #72, #185 (замещения проверены на mainline, ссылки и
  комментарии закрытия сохранены ниже и в [`docs/Tasktracker.md`](../Tasktracker.md)).
- Снято из очереди как merged: #206 (`817362b59`, 23.12) и #207 (`fd592c0d1`).
- Живая работа: Ideas P0 (+ #192 в составе Ideas), Lite (#208), #209, CityFirst
  единой интеграционной веткой (#186, #187, #188, #195, #196, #197), #193 под
  согласованный протокол, #199/#201 с единым alerting по #202.
- Отложенный бэклог: 9 PR (#2, #5, #49, #58, #147, #148, #152, #155, #178) с
  условиями возврата; финконтур и My Day не трогать до стабилизации.
- Остальные старые PR разложены на реальные дефекты, устаревшие решения и
  архитектурные инициативы Astra; массового rebase/merge нет.

## Production-контракт (read-only, 24.12.2026)

| Проверка | Результат | Связь с PR |
|---|---|---|
| `GET /sitemap.xml` | 200, 7 дочерних карт: static, events, cities, venues, landings, landings-v2, blog; `s-maxage=3600` | #181 (places.xml отсутствует), #170/#180/#182 |
| `GET /sitemaps/events.xml` | 200, 4269 `<loc>` и 4269 `<lastmod>`, 969 406 B, `s-maxage=300, must-revalidate` | #170/#176, #199, #201 |
| `GET /sitemaps/landings.xml` | 200, 80 loc, 11 591 B, `s-maxage=900` (live builder) | #180, #182 |
| `GET /sitemaps/landings-v2.xml` | 200, 75 loc, 10 601 B, `s-maxage=900` | #182 |
| `GET /sitemaps/venues.xml` | 200, 1844 loc, 0 вхождений `/places/`, `public, max-age=300` | #14, #181 |
| `GET /sitemaps/places.xml` | 404 | #181 |
| `GET /robots.txt` | `Allow: /`, закрыты `/api/`, `/account/`, `/checkout/`, `/login`, `/admin/`, `/reviews/write`, `/preview-cards`; `Sitemap: /sitemap.xml` | SEO-кластер |
| `GET /novyj-god/moscow` | 200, `robots index, follow`, 405 703 B, «программ» x29, `s-maxage=300` | #192, #194 |
| `GET /novyj-god` | 200, `index, follow`, 416 201 B | #194, #200 |
| `GET /kontserty` | 200; hero-чипы: Москва 538, Санкт-Петербург 382, Тверь 44, Нижний Новгород 39, Краснодар 34, Екатеринбург 32 | #200 |
| `/novyj-god` в Chromium после гидрации | чип «Санкт-Петербург 249» присутствует | #194 (симптом 24.12 не воспроизведён) |
| 14 равномерно выбранных URL из venues.xml | 14/14 HTTP 200, редиректов нет | #14 (дефект на выборке не виден) |

Выводы production-сверки: prepared Events sitemap сейчас отдаётся (200), prepared
Landings XML и Places sitemap не включены, тематические лендинги Москвы отдают
реальный контент и `index, follow`, `/sitemaps/places.xml` отсутствует.
Совпадение `venues.xml` (1844 loc, 0 `/places/`) с описанием PR #181
подтверждает исходные данные #181 без запуска его кода.

## Единая таблица 49 PR

Δ = строки/файлы из GitHub. Приоритет - приоритет для очереди, не оценка кода.
Ссылки: `https://github.com/Twisterrrrr/daibilet/pull/<номер>`.

Таблица - срез аудита на утро 24.12 до уборки. После неё закрыты #171, #170,
#72, #185 (см. раздел «Закрытия 24.12.2026») и merged #206; актуальная раскладка -
в разделе «Очередь после уборки».

| PR | Создан | База <- ветка | Δ | Статус | Рекомендация | Приор. | Зависимости / владелец | Доказательства |
|---|---|---|---|---|---|---|---|---|
| #2 | 30.07 | feat/next-monorepo <- cursor/phase-g-admission-checkout | +13529/-138, 77 | DEFERRED | defer (финконтур) | Низкий | Codex, finance; 10 коммитов | merge-tree CONFLICT (package.json, pnpm-lock, contracts, db schema, server-entry, docs); CI 0/1: `validate-build-test` FAILURE (run 30533846915); AGENTS: YooKassa/checkout вне runtime MVP |
| #5 | 08.08 | codex/phase2-finance-supplier <- codex/stage0-admission-ticket-core | +9730/-523, 92 | DEFERRED | defer, вести в finance-ветке | Низкий | Codex, finance; база - finance-ветка, не mainline | merge-tree CONFLICT (package.json, server-entry, checkout pages, contracts, db schema, sitemap-data, docs); CI: `finance-supplier-check` SUCCESS, `validate-build-test` SKIPPED; пересекается с #2 по server-entry/contracts/schema |
| #49 | 23.10 | feat/next-monorepo <- codex/order-access-proof-bff-2026-10-23 | +184/-9, 10 | DEFERRED | defer до финконтура | Низкий | Codex, finance; Draft | merge-tree clean; CI 2/2 SUCCESS; тело: rollout gated on finance order-access enforcement и ticket-email worker |
| #14 | 25.09 | feat/next-monorepo <- codex/seo-canonical-monitoring | +362/-40, 21 | NEEDS_FIX | rebase, сузить до остатка | Средний | Ops/SEO, Cline | merge-tree CONFLICT (public-venue-read.js, sitemap-data.ts, ci.yml); CI 1/1; mainline уже пагинирует venues (`collectVenueSitemapPages`) и использует `venueCanonicalPath` с проверкой family, но не точного совпадения (в PR `stored === href`); монитор в mainline 78 строк без TLS-fallback и вебмастер-отчёта; прод: выборка 14/14 URL = 200 |
| #32 | 20.10 | feat/next-monorepo <- feat/ai-rewrite-queue | +5332/-172, 48 | BLOCKED | hold до sign-off Issue #31, затем rebase/re-scope | Средний | Cline + Codex (contracts/db); Issue #31 открыт | merge-tree CONFLICT (package.json, prisma schema, scripts/tc-import-*.js, AGENTS.md, docs); CI не запускался (0/0); миграция `20261020120000_event_description_revision`; контракт `AdminRewriteRevisionDto` без ревью Codex |
| #58 | 15.11 | feat/next-monorepo <- codex/my-day-release-20261115 | +892/-1288, 31 | DEFERRED | defer (после стабилизации), выделить остаток | Низкий | Cline (web/my-day) | `git cherry`: 2 из 7 коммитов уже в mainline (`6b01c2d09`, `50b2fc127`), 5 не влиты; merge-tree CONFLICT (MyDay*, EventPage, Hero, CityPicker); CI 2/2; в mainline отдельный поток my-day 14-18.11 |
| #72 | 01.12 | feat/next-monorepo <- fix/landing-date-filtering | +344/-20, 9 | DUPLICATE_SUPERSEDED | close | Низкий | Superseded: #133 `c91a8ab11`, #163 `ecf45721c`, #184 `64a404ed9` | mainline `public-catalog.dto.ts` уже содержит `dateFilteredByDb` и `filterPublicCatalogSessionsByDateRange` (полные EventSession, а не превью-слоты); Intl-кэш дат закрыт #184; merge-tree CONFLICT (date-filter.ts, dto.ts) |
| #90 | 03.12 | feat/next-monorepo <- codex/rsc-ssr-cache-targeted-20261203 | +89/-31, 6 | NEEDS_FIX | rebase, оставить `_rsc` и отчёт | Средний | Cline (web/nginx); часть уже в mainline | merge-tree CONFLICT (`cities/[slug]/page.tsx`, `isr-chrome-dynamic-apis.test.ts`); CI 3/3; часть «throw вместо мягкого 200» уже в mainline через #127 `877be9908`; в mainline `patch-prod-nginx-events-seo.py` без исключения `_rsc` (в PR есть) |
| #92 | 03.12 | feat/next-monorepo <- codex/editorial-gateway-20261203 | +2072/-43, 26 | BLOCKED | hold: Issue #98, sign-off contracts/db | Средний | Codex (contracts/db), Cline | Draft; merge-tree CONFLICT (package.json, server.js, docs); CI 2/2; миграция `20261205192000_place_pdp_editorial_audit`; `packages/contracts/src/place-pdp.ts`; Issue #98 |
| #95 | 04.12 | feat/next-monorepo <- codex/ssr-resilience-city-venue-final | +1130/-89, 22 | NEEDS_FIX | rebase + новый runtime-smoke | Средний | Cline (web SSR) | merge-tree CONFLICT (cached-city-data.ts, cached-public-surfaces.ts, public-api-client.ts, SiteLayout); CI 3/3; в mainline уже есть single-flight city DTO (#127) и временный статус EventPage (#183) |
| #131 | 14.12 | feat/next-monorepo <- fix/places-type-compat-20261214 | +203/-61, 6 | NEEDS_FIX | rebase, связать с #136 | Средний | Codex (backend) | Draft; merge-tree CONFLICT (public-venue-lean.ts, public-venue-read.js, package.json); CI 3/3; mainline менял venue-read (#140, #161) |
| #136 | 15.12 | feat/next-monorepo <- fix/events-preserve-old-public-1215 | +1169/-32, 29 | BLOCKED | hold: 3 additive-миграции + отдельное согласование | Средний | Codex (db/backend) | Draft; merge-tree CONFLICT (catalog/event/search DTO, event-pages.test, package.json); CI 3/3; тело: «Не мержить и не выкладывать без отдельного согласования» |
| #147 | 20.12 | feat/next-monorepo <- codex/catalog-snapshot-serialize-once-pr93-20261220 | +42/-16, 2 | DEFERRED | defer | Низкий | Codex (backend); PR #93 legacy | Draft; merge-tree clean; CI 3/3; тело: «Не выкатывать»; A/B p50 записи 503 -> 404 мс |
| #148 | 20.12 | feat/next-monorepo <- codex/eventpage-lean-session-hydration-20261220 | +35/-13, 1 | DEFERRED | defer | Низкий | Codex (backend); рядом #206/#209 | Draft; merge-tree clean; CI 3/3; тело: «снижение памяти не доказано», «Не выкатывать» |
| #152 | 20.12 | feat/next-monorepo <- test/city-readiness-fake-clock-20261220 | +210/-0, 2 | DEFERRED | defer до активации CityFirst | Низкий | Codex (harness #142) | Draft; merge-tree clean; CI 3/3; только `deploy/preview` README и тест |
| #155 | 20.12 | feat/next-monorepo <- codex/prepared-events-picker-offline-20261220 | +231/-1, 4 | DEFERRED | defer до решения по Events Picker | Низкий | Codex (backend) | Draft; merge-tree clean; CI 3/3; offline producer/validator, runtime не подключён |
| #160 | 20.12 | feat/next-monorepo <- fix/newyear-authoritative-slot-window-20261220 | +722/-61, 14 | BLOCKED | HOLD (Astra + GO) + rebase | Средний | Cline/Codex (contracts); Draft | merge-tree CONFLICT (public-catalog-handler.ts, public-catalog.dto.ts, contracts/catalog.ts, date-filter.ts); CI 3/3; тело: HOLD на независимую приёмку и GO |
| #162 | 20.12 | feat/next-monorepo <- codex/p1-event-url-reviewed-slot | +752/-5, 14 | NEEDS_FIX | доработать; ревью после #190/#191 | Средний | Cline (SEO policy); Draft | merge-tree CONFLICT (event-page-url-policy.ts, sitemap-data.ts, ci-test-files); CI 3/3; тело: in progress, пилотных URL нет |
| #166 | 20.12 | feat/next-monorepo <- codex/places-city-only-20261220 | +219/-13, 11 | BLOCKED | держать до CityFirst PR-F | Средний | Cline/Codex (web+API); Draft | merge-tree clean; CI 3/3; #188: «#166/#169 принимаются после F как контракты поверх CityFirst» |
| #169 | 20.12 | codex/places-city-only-20261220 <- codex/canonical-city-places-scope-20261220 | +1/-0, 1 | BLOCKED | stacked на #166 | Низкий | Cline (web); Draft | merge-tree clean; CI 0/0; `#166` предок `#169` подтверждён |
| #170 | 20.12 | release/web-places-20261220 <- codex/prepared-sitemap-pair-20261220 | +422/-9, 8 | DUPLICATE_SUPERSEDED | close | Низкий | Superseded: #176 `3bb44ee5e` (events) + #180/#182 (landings) | merge-tree CONFLICT (14 файлов); CI 0/0; mainline `app/sitemaps/[chunk]/route.ts` уже читает `DAIBILET_PREPARED_EVENTS_SITEMAP_DIR`; прод events.xml 200, 4269 loc/lastmod, `s-maxage=300` |
| #171 | 20.12 | release/web-places-20261220 <- codex/eventpage-temporary-status-20261220 | +20/-33, 6 | ALREADY_DELIVERED | close | - | Landed as #183 `9c916fa49` (21.12) | #183 повторяет приём: throw на `unavailable`, `instrumentation.ts`, модуль `eventpage-ssr-http-status.ts` (в PR `city-ssr-http-status.ts`); merge-tree CONFLICT (13) из-за старой базы |
| #178 | 21.12 | feat/next-monorepo <- codex/new-year-canonical-event-links-pilot-20261221 | +68/-4, 6 | DEFERRED | defer (pilot) | Низкий | Cline (SEO); Draft | merge-tree clean; CI 3/3; тело: «No deployment»; зависит от URL-политики EventPage (#162/#190) |
| #180 | 21.12 | feat/next-monorepo <- perf/prepared-legacy-landings-xml-20261221 | +223/-0, 6 | BLOCKED | HOLD production | Средний | Cline (sitemap); Draft | merge-tree clean; CI 3/3; HOLD: independent generation receipt, ACL/lease, edge acceptance; прод landings.xml 80 loc (live builder) |
| #181 | 21.12 | feat/next-monorepo <- feat/canonical-places-sitemap-ready-gate | +229/-2, 7 | BLOCKED | HOLD до canonical Places PDP + PR-F | Средний | Cline (sitemap/Places); Draft | merge-tree clean; CI 3/3; прод `/sitemaps/places.xml` 404, venues.xml 1844 loc и 0 `/places/` |
| #182 | 21.12 | perf/prepared-legacy-landings-xml-20261221 <- perf/prepared-landings-v2-xml-20261221 | +52/-8, 6 | BLOCKED | stacked на #180 | Низкий | Cline (sitemap); Draft | merge-tree clean; CI 0/0; `#180` предок `#182` |
| #185 | 21.12 | feat/next-monorepo <- docs/catalog-full-read-architecture-20261221 | +114/-0, 2 | DUPLICATE_SUPERSEDED | close после merge #188 | Низкий | Docs; входит в #188 дословно | файл `catalog-full-read-architecture-2026-12-21.md` идентичен в #188 (113 строк, Compare-Object = 0); CI 3/3; merge-tree clean |
| #186 | 21.12 | feat/next-monorepo <- test/catalog-full-read-guard-20261221 | +140/-1, 4 | READY_FOR_REVIEW | merge (PR-B; шаг 3 integration) | Высокий | CityFirst roadmap (#188, строка 0) | merge-tree clean; CI 3/3; ledger 28 (dto.js 17, catalog 3, city 4, venue 4) |
| #187 | 21.12 | feat/next-monorepo <- fix/newyear-preview-singleflight-20261221 | +104/-2, 5 | READY_FOR_REVIEW | merge (PR-C) | Высокий | Нужен для PR-G (#188) | merge-tree clean; CI 3/3; остаточный diff к mainline: 5 строк в preview-data.ts |
| #188 | 21.12 | feat/next-monorepo <- docs/cityfirst-unified-architecture-20261222 | +294/-0, 4 | READY_FOR_REVIEW | merge (включает #185) | Средний | Docs; согласован с контрактом 23.12 | merge-tree clean; CI 3/3; содержит тот же отчёт, что #185, и specs PR-D..G |
| #189 | 21.12 | feat/next-monorepo <- docs/pr184-api-release-report-20261222 | +116/-0, 1 | READY_FOR_REVIEW | merge (docs-only) | Низкий | Docs; #184 уже merged `b237b7268` | merge-tree clean; CI 3/3 |
| #190 | 21.12 | feat/next-monorepo <- feat/eventpage-auto-publish-gate-20261222 | +807/-1, 10 | READY_FOR_REVIEW | merge перед #191 | Высокий | Cline/Codex (backend) | Non-draft; merge-tree clean; CI 3/3; модуль без runtime wiring; PASS 2361 / HOLD 347 / EXCLUDE 4673 |
| #191 | 21.12 | feat/next-monorepo <- feat/eventpage-gate-review-fixes-20261222 | +5386/-1, 28 | READY_FOR_REVIEW | merge после #190 | Средний | Stacked: #190 предок #191 | merge-tree clean; CI 3/3; v2 PASS 2376 / HOLD 339 / EXCLUDE 4666 |
| #192 | 22.12 | feat/next-monorepo <- fix/thematic-empty-snapshot-isr-20261222 | +606/-28, 6 | READY_FOR_REVIEW | merge (P0-класс) | Высокий | Cline (web); Ideas B stacked на нём | Non-draft; merge-tree clean; CI 3/3; mainline всё ещё кэширует `EMPTY_CATALOG_SNAPSHOT`; live /novyj-god/moscow `index, follow`; в Ideas-доке 23.12 есть фраза «#192 уже в prod», но в mainline коммита `a5c9f0e87` нет |
| #193 | 22.12 | feat/next-monorepo <- docs/cityfirst-foundation-plan-20261222 | +135/-0, 2 | NEEDS_FIX | переписать F1/F2 под pointer.json + generations | Средний | Docs; decision-log 23.12 на integrate-ветке | merge-tree clean; CI 3/3; «#193 требует правки F1/F2 перед merge»: per-city `manifest.json` отменён |
| #194 | 22.12 | feat/next-monorepo <- fix/thematic-hero-city-chip-spb-20261222 | +349/-43, 5 | READY_FOR_REVIEW | merge | Средний | Cline (web) | Non-draft; merge-tree clean; CI 3/3; live 24.12 после гидрации чип «Санкт-Петербург 249» присутствует, правка защитная (порядок представителей города) |
| #195 | 22.12 | feat/next-monorepo <- feat/cityfirst-foundation-20261222 | +94/-5, 5 | READY_FOR_REVIEW | merge в цепочке integration | Высокий | CityFirst Foundation шаг 1 | Non-draft; merge-tree clean; CI 3/3 (`08d35bba7`); шаг 1 в `integrate/cityfirst-20261223` |
| #196 | 22.12 | feat/next-monorepo <- feat/cityfirst-f2-f3-20261222 | +1087/-5, 9 | READY_FOR_REVIEW | merge после #195; hardening обязателен | Высокий | Содержит #195; QA HOLD 23.12 | merge-tree clean; CI 3/3 (`160bc07a8`); QA-контрпримеры к базе `160bc07a8`, исправления `344eafe45`, `7030a5de8` лежат в `integrate/cityfirst-20261223` |
| #197 | 22.12 | feat/next-monorepo <- docs/dto-decomposition-taxonomy-map-20261222 | +257/-0, 2 | READY_FOR_REVIEW | merge (шаг 4 integration) | Низкий | Docs | merge-tree clean; CI 3/3; ссылка на ledger #186 становится валидной после #186 |
| #199 | 22.12 | feat/next-monorepo <- fix/prepared-events-sitemap-lease-20261222 | +1122/-32, 33 | READY_FOR_REVIEW | review; активация - отдельный GO | Высокий | Draft; пересечение с #202 (alert observer) | merge-tree clean; CI 3/3 (run 50986055535); #201: автоматика на MSK не установлена; прод events.xml 200, 4269 loc |
| #200 | 22.12 | feat/next-monorepo <- feat/landing-geo-gazetteer-20261222 | +531/-146, 11 | READY_FOR_REVIEW | merge | Средний | Cline (web); пересечение с Ideas PR-2/PR-4 | Non-draft; merge-tree clean; CI 3/3; `landing-city-geo.ts` в mainline отсутствует; live /kontserty: 6 hero-чипов |
| #201 | 22.12 | feat/next-monorepo <- docs/prepared-events-sitemap-lease-audit-20261222 | +110/-0, 1 | READY_FOR_REVIEW | merge (docs-only) | Низкий | Docs; описывает #199 | merge-tree clean; CI 3/3 |
| #203 | 22.12 | editorial/event-rewrite-batches-2026-12-22 <- editorial/event-rewrite-work-2026-12-22 | +73/-0, 7 | BLOCKED | держать draft | Низкий | DeepSeek; база-ветка не в mainline | Draft; merge-tree clean; CI 0/0; 29/30 QA, 1 HOLD (Контент завод) |
| #204 | 22.12 | editorial/rewrite-pilot-2026-12-22 <- editorial/rewrite-pilot-corrections-2026-12-22 | +279/-0, 3 | BLOCKED | draft chain | Низкий | DeepSeek; база не в mainline | Draft; merge-tree clean; CI 0/0 |
| #205 | 22.12 | editorial/rewrite-pilot-corrections-2026-12-22 <- editorial/rewrite-pilot-qa-fixes-2026-12-22 | +2317/-123, 20 | BLOCKED | draft; QA HOLD-блоки продолжаются | Низкий | DeepSeek; stacked на #204 | Draft; merge-tree clean; CI 0/0; 7 комментариев, HOLD-17..19: 0 PASS / 5 HOLD |
| #206 | 22.12 | feat/next-monorepo <- perf/eventpage-reuse-hydrated-20261222 | +450/-17, 2 | READY_FOR_REVIEW | merge (P1.A) | Высокий | Не смешивать с #209 | CLEAN/MERGEABLE; CI 3/3 (run 51454743691); тело: «Готово к независимой приёмке (DOT)» |
| #208 | 22.12 | feat/next-monorepo <- feat/lite-events-readpath-20261222 | +2862/-29, 18 | BLOCKED | решение владельца: Lite или CityFirst PR-D | Средний | Cline/Codex (backend); remediation-ветки | Draft; merge-tree clean; CI 3/3; флаг `DAIBILET_LITE_EVENTS` OFF; «CityFirst #195-#197 не тронуты» |
| #209 | 22.12 | feat/next-monorepo <- perf/eventpage-bounded-builds-20261222 | +2088/-44, 13 | READY_FOR_REVIEW | merge (P1.D); обновить ветку (BEHIND) | Высокий | P1.B #207 уже merged | Non-draft; merge-tree clean; CI 3/3 на `e82986285`; 5 комментариев итераций приёмки |
| #210 | 22.12 | feat/next-monorepo <- fix/p0-kombo-direct-read-20261222 | +181/-32, 3 | NEEDS_FIX | rebase (конфликт) + финальная приёмка | Высокий | Отдельный P0, не дублировать с #206/#209 | Draft HOLD; CI 3/3; merge-tree CONFLICT `apps/backend/src/public-event.dto.ts` |

## Ключевые выводы по кластерам

### Финансы: #2, #5, #49 - DEFERRED

Финконтур ведётся отдельно; `AGENTS.md` запрещает включать YooKassa, чеки и внутренний
checkout в runtime MVP. #5 стоит на finance-ветке `codex/phase2-finance-supplier`, а не
на mainline. #2 несёт красный CI (`validate-build-test` FAILURE) и 11 конфликтных
файлов. #49 технически чистый, но его rollout прямо зависит от finance order-access
enforcement и доступа ticket-email worker к заказу. Рекомендация: не трогать до
сведения финконтура; при переносе - переоткрыть из finance-ветки.

### My Day: #58 - DEFERRED

2 из 7 коммитов уже в mainline (`6b01c2d09`, `50b2fc127`), 5 не влиты, ветка
конфликтует с текущими MyDay-компонентами. В mainline есть отдельный поток my-day
14-18.11. Решение владельца: после стабилизации; до тех пор не мержить и не
реанимировать целиком, при возврате - выделить только живой UX-остаток.

### SEO, Sitemap, Ideas: #14, #72, #90, #95, #160, #170, #171, #178, #180-#182, #187, #192, #194, #199, #200

- **Уже закрыто другими PR:** #171 (-> #183), #170 (events -> #176, landings -> #180/#182),
  #72 (-> #133, #163, #184), часть #90 (-> #127).
- **Готово к ревью/merge:** #192 (защита от пустого снапшота в ISR - в mainline код всё
  ещё возвращает `EMPTY_CATALOG_SNAPSHOT`), #187 (single-flight, PR-C по #188), #194, #200,
  #199 (код; активация на MSK - отдельный GO владельца).
- **HOLD на активацию:** #180, #181, #182 - prepared Landings XML и Places sitemap не
  включены на проде (`/sitemaps/places.xml` 404, `landings.xml` 80 loc отдаёт live builder).
- **HOLD на приёмку:** #160 (Astra + GO), #178 (pilot без деплоя).
- **Rebase:** #14 (только канонический резолвер `stored === href` и мониторинг; пагинация
  venues уже в mainline), #90 (остался `_rsc` в nginx-патче и отчёт), #95 (пересечение с
  #127 и #183).
- **Ideas P0 (ветка `docs/ideas-p0-stabilization-20261222`, 23.12):** заявляет 4 PR
  (PR-1 sitemap noindex invariant, PR-2 intent x city, PR-3 закрыт #192, PR-4 «На выходных»),
  но открытых PR в GitHub под них нет. Фраза «#192 уже в prod» в этом документе не
  подтверждается mainline - коммита `a5c9f0e87` в mainline нет, живой `index, follow`
  объясняется ревалидацией. Ideas B (`f3e40c4e2`) стоит на #192; PR-2 и PR-4 получили HOLD.
- **Пересечения, которые нужно развести:** #199 (свой alert@ template) и уже смёрженный
  #202 (alert observer) - оставить один механизм оповещений; #200 (gazetteer городских
  чипов) и Ideas PR-2/PR-4 (city-key каталога и weekend-коллекция) - сверить при открытии
  Ideas PR, чтобы не получить два резолвера города.

### Редакционная цепочка: #32, #92, #162, #190, #191, #203-#205

- **#190 -> #191 (EventPage auto-publish gate)** - готовая пара: чистый merge, CI 3/3,
  модуль без runtime wiring. #191 содержит #190, merge строго по порядку.
- **#162** - draft-механизм reviewed-slot SEO, конфликтует с mainline по
  `event-page-url-policy.ts` и `sitemap-data.ts`; ревью после #190/#191.
- **#32** (админская AI-очередь рерайта, окт.) - 2 месяца, 0 CI, конфликты и открытый
  Issue #31 на sign-off `AdminRewriteRevisionDto` (зона Codex). Либо sign-off + rebase,
  либо закрыть в пользу #190/#191 и редакционных батчей.
- **#92** (Editorial Gateway) - draft на Issue #98, несёт миграцию `place_pdp_editorial_audit`
  и `packages/contracts/src/place-pdp.ts`; нужен sign-off Codex.
- **#203-#205** (батчи рерайтов DeepSeek) - draft-цепочка на невлитых editorial-ветках
  (`editorial/event-rewrite-batches-2026-12-22`, `editorial/rewrite-pilot-2026-12-22`);
  #205 несёт 7 комментариев с HOLD-блоками (0 PASS / 5 HOLD). Держать как редакционный
  конвейер, не смешивать с runtime-PR.

### CityFirst / DTO: #131, #136, #147, #148, #152, #155, #166, #169 и #186, #188, #193, #195-#197

- Ветка `integrate/cityfirst-20261223` (не в mainline) уже собрала #195, #196, #186, #197
  в последовательность шагов 1-4, добавила hardening (`344eafe45`, `7030a5de8`) и
  исправила QA HOLD по `city-first-generation.ts` (в том числе дефекты базовой линии
  `160bc07a8` из #196). Решение 23.12 в decision-log интеграционной ветки: контракт
  `pointer.json` + `generations/`, per-city `manifest.json` из #193 не вводится.
- **#193** из-за этого требует переписывания F1/F2 перед merge.
- **#186, #187** - PR-B и PR-C очереди #188 (строка 0), оба чистые, CI 3/3.
- **#166/#169** - по #188 принимаются после PR-F (Places CityFirst) как контракты поверх;
  #169 стекается на #166.
- **#131/#136** - draft, конфликты, #136 несёт 3 additive-миграции и требует отдельного
  согласования (зона `packages/db`, Codex).
- **#147/#148/#152/#155** - узкие/offline-заготовки с явным «не выкатывать»; очередь не
  блокируют, полезны после стабилизации CityFirst.

### Производительность EventPage: #206-#209 и #210

- #206 (P1.A, переиспользование hydrated membership) - CLEAN, CI 3/3, «готово к DOT».
- #207 (P1.B, meta trim index) - уже merged (`fd592c0d1`).
- #209 (P1.D, bounded cold builds) - CI 3/3 на `e82986285`, нужно обновить ветку.
- #208 (Lite read-path, флаг OFF) - draft; альтернативная архитектура к CityFirst PR-D,
  нужно решение владельца, чтобы не развивать два параллельных read-path.
- #210 (P0 numbered HP museum admission direct reads) - отдельный P0, конфликтует с
  mainline по `public-event.dto.ts` после #206/#207/#209; сначала rebase.
- Вне очереди PR активны ветки `perf/lite-events-p01-20261223`,
  `fix/lite-events-remediation-20261222`, `perf/dto-d01-stage2-20261223` (HOLD) - они
  могут изменить вводные для #208 и #147/#148.

### Документация отдельно от runtime: #185, #188, #189, #193, #197, #201

- #185 дословно входит в #188 - закрыть #185 после merge #188 (или мержить #185 первым).
- #188, #189, #197, #201 - docs-only, чистые, CI 3/3; можно мержить отдельным docs-пакетом.
- #193 - нужен рерайт (см. выше).

## Закрытия 24.12.2026 (выполнено)

| PR | Почему | Замещено | Комментарий закрытия |
|---|---|---|---|
| #171 | ALREADY_DELIVERED | #183 `9c916fa49` | https://github.com/Twisterrrrr/daibilet/pull/171#issuecomment-8012383867 |
| #170 | DUPLICATE_SUPERSEDED | #176 `3bb44ee5e` + #180/#182 | https://github.com/Twisterrrrr/daibilet/pull/170#issuecomment-8012386311 |
| #72 | DUPLICATE_SUPERSEDED | #133 `c91a8ab11`, #163 `ecf45721c`, #184 `b237b7268` | https://github.com/Twisterrrrr/daibilet/pull/72#issuecomment-8012388458 |
| #185 | DUPLICATE_SUPERSEDED | #188 (тот же файл дословно) | https://github.com/Twisterrrrr/daibilet/pull/185#issuecomment-8012390880 |

Проверка замещений перед закрытием: `git merge-base --is-ancestor` для
`9c916fa49`, `3bb44ee5e`, `c91a8ab11`, `ecf45721c`, `b237b7268` = true на
`origin/feat/next-monorepo` @ `817362b59`. Ветки закрытых PR не удалялись, ссылки
сохранены здесь и в Tasktracker.

## Очередь после уборки (актуально)

| Поток | PR | Правило |
|---|---|---|
| Ideas P0 (+ #192 в составе Ideas) | #192 + ветки `fix/ideas-p0-*`, `feat/ideas-p0-weekend-landing-20261222` | довести до независимого PASS; #192 не выкатывать отдельно вслепую |
| Lite | #208 + remediation-ветки | независимый PASS (DOT), флаг не включать до GO |
| EventPage bounded builds | #209 | независимый PASS; обновить ветку (BEHIND) |
| CityFirst единой веткой | #186, #187, #188, #195, #196, #197 через `integrate/cityfirst-20261223` | не мержить россыпью; hardening `344eafe45`, `7030a5de8` включить |
| CityFirst протокол | #193 | переписать под `pointer.json` + `generations`, второй протокол не вводить |
| Prepared Events sitemap alerting | #199, #201 | единый alerting с merged #202 (alert observer) |

Снято как merged: #206 (`817362b59`, 23.12) и #207 (`fd592c0d1`).

Отложенный бэклог (9 PR, условия возврата - в Tasktracker): #2, #5, #49, #58,
#147, #148, #152, #155, #178. Финконтур и My Day не трогать до стабилизации.

Корзины старых PR (не ребейзить и не мержить ради счётчика):

| Корзина | PR |
|---|---|
| Реальные дефекты (7) | #210, #14, #90, #95, #131, #194, #200 |
| Устаревшие решения (6) | #32, #136, #189, #203, #204, #205 |
| Архитектурные инициативы Astra (10) | #92, #160, #162, #166, #169, #180, #181, #182, #190, #191 |

## Решения владельца 24.12.2026

1. Закрыть #171, #170, #72, #185 после проверки замещений - выполнено, ссылки и
   комментарии закрытия сохранены.
2. #211 принять после актуализации базы; #206 и #207 убрать из очереди - выполнено
   (база `817362b59`).
3. Ideas, Lite и #209 - довести до независимого PASS; #192 проверить в составе Ideas,
   отдельно не выкатывать.
4. CityFirst - единой интеграционной веткой; #193 переписать под согласованный
   протокол; #199 - единый alerting с #202.
5. Девять deferred - в отдельный бэклог с условиями возврата; финконтур и My Day не
   трогать до стабилизации.
6. Остальные старые PR разложены по корзинам; массовых rebase и merge нет.

Открытых вопросов к владельцу по составу корзин нет: раскладка применена по этим
правилам, при необходимости корзины правятся точечно без пересмотра аудита.

## Ограничения аудита

- Статусы CI сняты на 24.12.2026; у PR с 0 checks CI не запускался (draft/stacked).
- После уборки база сдвинулась на `817362b59` (#206 merged); конфликтность остальных
  PR не пересчитывалась, массовых rebase не было.
- Конфликтность считается `git merge-tree` к `fd592c0d1`; после новых merge её нужно
  пересчитать.
- Production-проверки выборочные: sitemap-индекс, 5 дочерних карт, 3 лендинга,
  14 из 1844 URL venues.xml, браузерный smoke одного лендинга.
- Выводы из невлитых веток (`integrate/cityfirst-20261223`,
  `docs/ideas-p0-stabilization-20261222`) процитированы как позиция этих веток, а не
  как канон mainline.
- Owners определены по зоне владения и префиксу ветки; в GitHub исполнители не назначены.
