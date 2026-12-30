# Decision Log — Daibilet

> Этот файл — журнал причин и принятых правил, а не единый статус реализации.
> Статус решения указывать отдельно от статуса кода/deploy; последний
> подтверждённый срез системы — в [current-state.md](./current-state.md),
> открытые задачи — в [Tasktracker.md](./Tasktracker.md). Повторяющиеся записи
> одного решения оставлять до сверки ссылок и истории, не считать их разными
> контрактами.

## 2026-12-30 — Один указатель для изолированной доставки каталога

В RC2 источник истины для приёмника — `catalog_pointer` в PostgreSQL.
Импорт провайдера завершается до формирования общего среза Events, Places
и медиа. SPB передаёт завершённый срез в `produce`, MSK принимает его
через штатный admission. Откат и ревалидация Web привязаны к принятому epoch.
Post-sync в двухконтурном режиме откладывает обновление до этого handoff.

ADR CityFirst в #225 описывает отдельный файловый контракт подготовленных
проекций. Его publisher и `pointer.json` остаются без runtime wiring
в этой итерации. Статус RC2 ограничен изолированной проверкой.
## 2026-12-23 — CityFirst generation contract is pointer.json + generations

**Decision:** CityFirst reads a prepared city index through one publication
contract: `<dir>/pointer.json` (`{ version: 1, watermark, current, previous }`)
plus sha256-addressed immutable payloads in `<dir>/generations/`, published by
`apps/backend/src/city-first-generation.ts`. The same module owns the lease
window `[validFrom, validUntil)`, the publisher lock, retention and read
memoization:

- lock `publisher.lock/lock.json = { pid, host, acquiredAt, nonce }`: an owner
  that answers on this host is never reclaimed, whatever its age; only an
  unowned lock older than `CITY_FIRST_LOCK_STALE_MS` is reclaimed once; release
  requires the matching `nonce`, and the pointer swap re-checks the nonce and
  the on-disk watermark;
- retention keeps `current`/`previous` and any generation retired by a swap for
  `CITY_FIRST_RETENTION_GRACE_MS` (15 minutes) after its retirement, so a reader
  that pinned an older pointer still finds its payload;
- read memo key is file identity `dev:ino:size:mtimeMs:ctimeMs` (memo bypassed
  when the filesystem exposes no inode), so a replaced payload re-verifies by
  sha256;
- the watermark is monotonic: `sequence` must exceed the readable pointer, the
  highest `gen-<seq>-*` payload on disk and the watermark salvaged from an
  unreadable pointer; `recover: true` replaces a corrupt pointer but cannot
  lower the watermark;
- `payload.builtAt` must match `pointer.builtAt` and must not be in the future.

This is the contract shape of the prepared Events sitemap
(`apps/web/src/lib/prepared-events-sitemap.ts`); no second pointer, publisher
or per-city `manifest.json` is introduced. The `var/cache/city/{cityKey}/{collection}.json`
+ `manifest.json {epoch, sha256, builtAt, leaseUntil}` variant from the CityFirst
foundation plan (#193, F1) is superseded - city projections are materialized
inside this generation payload, not as parallel files. The unified architecture
report (#188) already matches this contract.

**Status:** The module is merged with no feature flag, no server wiring and no
production switch (integration branch `integrate/cityfirst-20261223`:
#195 → #196 → #186 → #197). Producer, startup readiness gate, reader wiring,
metrics, HTTP parity and load tests stay separate follow-up PRs; the canonical
ledger is `apps/backend/src/catalog-full-read-guard.test.ts` (28 full-read call
sites, shrink-only). `apps/backend/src/dto/shared/` extraction starts only after
the taxonomy map (#197) and the foundation are approved. #193 needs its F1/F2
wording updated before it can be merged. Independent QA issued HOLD on
`66af993d6` for retention, memo, lock and watermark defects; the fixes and the
re-run of the same counterexamples are recorded in
[`cityfirst-qa-hold-fixes-2026-12-23.md`](./reports/2026/cityfirst-qa-hold-fixes-2026-12-23.md),
the integration record is
[`cityfirst-integration-and-generation-hardening-2026-12-23.md`](./reports/2026/cityfirst-integration-and-generation-hardening-2026-12-23.md).

## 2026-12-05 — Remove the frozen Vite public prototype

**Decision:** Keep `apps/web` as the only public frontend and remove the
unbuilt Vite prototype in a separate reviewable PR after removing runtime and
asset build dependencies. Preserve `/api/public/*` backend contracts and image
provenance, but never serve prototype data if current catalog data is
unavailable. A catalog outage must fail with an error response or use the
explicitly supported last-known-good DTO snapshot, never demo data.

**Status:** Prototype API fallback removed in PR #100. The separate removal
branch preserves image-source manifests under `docs/image-sources/legacy-public/`;
full build/test/CI review is pending. No production deployment is part of this
decision.

## 2026-11-24 — Dynamic landing sitemap rollout

**Decision:** Introduce an internal provider → shared indexability filter → canonical-path renderer for landing sitemap entries. Pilot it through `/sitemaps/landings-v2.xml` with New Year only; derive its city and region candidates from the live New Year catalogue facets and resolve counts through the same loader as the public page. Remove the New Year family from the legacy `landings.xml` while the pilot is active, so the sitemap index never lists duplicate URLs. Do not migrate other landing families until their provider and indexability rules are reviewed. After live verification, move the generator behind the existing `landings.xml` URL and retire the temporary `landings-v2.xml` endpoint.

**Indexability:** Reuse `isLandingRouteIndexable`, including its offer-count, editorial and seasonal rules. A newly observed geo facet does not by itself make a page indexable; it must resolve to a public route and pass the same rule used by metadata.

**Status:** Production verification complete 2026-11-25: the sitemap is live,
and all 19 New Year URLs passed HTTP/canonical/robots/metadata/SSR checks.
Search-engine recrawl submission is not confirmed. See
[`new-year-landing-seo-and-performance-2026-11-25.md`](./new-year-landing-seo-and-performance-2026-11-25.md)
and task `SEO.LANDING-RECrawl` in [`Tasktracker.md`](./Tasktracker.md).

## 2026-11-29 — Dynamic sitemap providers for concerts and family landings

**Decision:** Extend the reviewed provider/filter/renderer pipeline to
`/kontserty` and `/detyam-i-semyam`. Use the same live city and region facets
as each landing and the shared metadata indexability policy. Exclude both
families from legacy `landings.xml` while they are emitted from
`landings-v2.xml`, preventing duplicate public URLs. The providers and shared
indexability rules were reviewed for this release. Keep zero-offer geographies
and review-only editorial drafts out of indexable sitemap entries.

**Status:** Production live 29.11.2026; 68/68 URLs passed HTTP, canonical,
robots, metadata and SSR checks. Full results in
[`thematic-landings-release-2026-11-29.md`](./reports/2026/thematic-landings-release-2026-11-29.md).

## 2026-11-17 — Tour-bus pickup places and metro geotag

**Decision:** `TRANSPORT:tour_bus` means a specific pickup place for a sightseeing bus. It is not the vehicle, carrier, or a regular transit stop. The editor should request the exact address/orientation, and a connection to an event/session is added only when departure from that place is confirmed. The catalog group can be labelled «Туравтобусы»; the single candidate subtype is «Туравтобус».

Railway stations and bus stations remain separate subtypes (`railway_station`, `bus_station`). A metro station is not a standalone Places entity or subtype; `Venue.metroStation` is a nearby-location hint. `FOOD:cafe` already exists and must not be duplicated. Curated tourist/leisure rentals are a separate catalog item under `ENTERTAINMENT:rental` with the sport PDP profile; ordinary service rentals are not included automatically.

## 2026-11-17 — Separate Clubs and Bar/Restaurant place catalogs

**Decision:** Places navigation has separate `clubs` and `bar-restaurants`
facets. Clubs require an explicit `placeType=VENUE` plus
`placeSubtype=club`; bars and restaurants use approved `FOOD` subtypes and the
legacy `CLUB_BAR_RESTAURANT` fallback while imports are reviewed. A reviewed
`placeType` takes precedence over legacy supplier kind. This adds a catalog
facet, not a new Prisma `PlaceType`, and does not change any PDP URL.

**Status:** Decision and filter behavior are being implemented in the current
Places catalog slice. City/national type routes must use the same API filter
and count predicates before becoming indexable.

## 2026-11-16 — City-first URL hierarchy; preserve event URLs

City hubs move toward `/{city}`, region hubs use `/regions/{region}`, and
city-place catalogs use `/{city}/places` plus `/{city}/{type}` for registered
place types. Global directories remain `/cities`, `/regions`, and `/places`;
global place-type catalogs remain `/places/{type}`. Existing venue/location
PDP route families remain stable. `/events` and `/events/{slug}` are explicitly
outside this URL migration and do not change.

Add routes and verify them before switching canonicals or redirecting existing
URLs. The migration map must be reviewed and redirects must be one-hop. City
routes resolve only for registered hubs, with explicit reserved paths and
precedence over generic landing routes. City × place-type pages follow the
0 → 404, 1–2 → noindex/canonical to city places, 3+ → self-canonical index
policy. Full rules and rollout sequence are in
[`city-region-place-url-canon-2026-11-16.md`](./city-region-place-url-canon-2026-11-16.md).

**Status:** Architecture recorded; route implementation and staging QA remain
open. No public URLs were changed by this decision.

## 2026-11-13 — EventPage owns its editorial hero image

**Decision:** Store a page-specific cover in `EventPage.heroImageUrl`. Provider
catalog sync updates Event/EventSession inventory and must not control this
editorial image. Public event pages prefer the EventPage image and fall back to
the existing event image. Admin updates that omit the new field preserve its
current value, so older rewrite clients cannot clear it accidentally.

**Why:** A generated or editorially selected image must survive subsequent
Ticketscloud/Teplohod imports and remain attached to the stable page identity.

**Implementation:** Additive Prisma migration, EventPage admin editor and DTO,
public page and OpenGraph rendering. The MSK artifact deployment applies
`pnpm db:deploy` before Prisma client generation and service restart.

## 2026-10-27 — EventPage candidate slug drops the provider slot ID

When preparing an EventPage slug, remove the Ticketscloud 24-character ID only
when it matches that Event's internal ID; remove a Teplohod numeric suffix only
when it matches `evt_tep_<id>`. Keep provider IDs on Event/EventSession for
inventory and purchase. The EventPage slug is an internal candidate until URL
mapping is approved; it does not change the public URL, canonical, sitemap, or
redirects. Identical candidate slugs are collision warnings, never an automatic
instruction to merge Events. Keep each unresolved Event separate and allocate a
unique internal draft slug with `-2`, `-3`, etc.; the suffix is persisted and
never reassigned. The admin reviews whether to keep pages separate or link true
slots to one EventPage. Public routes remain unchanged until URL mapping review.

For a single-Event draft, append the transliterated catalog city name (e.g. `-ufa`,
`-perm`) when it is not already present. This separates same-title events in
different cities. Same-city collisions receive `-2`, `-3`, etc. Multi-Event
pages do not get a city suffix because they may span cities. The current-sale
collision review is recorded in
[`eventpage-slug-collision-review-2026-10-27.csv`](./eventpage-slug-collision-review-2026-10-27.csv);
these are review candidates, not merge instructions.

## 2026-10-27 — Stable EventPage identity is separate from catalog inventory

`Event` remains the inventory/purchasing entity and `EventSession` remains its
dated slot. `PdpDocument` remains an optional editorial document attached to a
single Event or Venue. A new additive `EventPage` represents the stable public
editorial identity and may link multiple explicitly reviewed Events through
`EventPageEvent`; it does not replace Event, sessions, offers, or provider IDs.

`EventPageRoute` records candidate and historical paths only. This schema
foundation does not alter runtime routing, canonical tags, sitemap, redirects,
fallback lookup, or indexing. New pages default to draft/non-indexable until
the sync policy and URL correspondence map are approved. Never infer a merge
from title similarity or provider grouping alone. See
[EventPage foundation](./event-page-foundation-2026-10-27.md).

## 2026-10-14 — Places taxonomy for completed city hubs

PDP.xlsx is the complete editorial source for the city hubs represented in that workbook,
not a complete inventory of every existing PDP or venue. Missing workbook rows never
hide unrelated site pages. Reconciliation first uses a source key, then one city/name
match corroborated by address or coordinates; uncertain pairs require review.

Places use one primary `PlaceType`, an optional precise subtype and additional roles
or hub badges. `religion` and `urban` are primary types. `transport` covers piers,
terminals and stations; a bus vehicle is not a place subtype. A regular departure
pier can use `pier_departures` only when particular sessions have verified
`TripDeparture` links. New unmatched places remain hidden and noindex until their
identity, factual copy and object-specific imagery are reviewed.

## 2026-10-08 — R12 sandbox и R13 catalog release

Владелец явно разрешил sandbox-деплой R12 на `.159` в сессии 07–08.10,
несмотря на общий запрет AGENTS.md. Разрешение ограничено этим sandbox-релизом;
включение live checkout и использование live-ключей не разрешались.

Финансовый backend исполняет `codex/stage0-r12` (`7f756a58a`) на `.159`.
Каталог исполняет `feat/next-monorepo` (`c18b97259`) на MSK и получает DTO
по HTTPS. Для выпуска R12 не требуется переносить весь финансовый runtime
в каталожную ветку. [Проверки выпуска](./reports/2026/stage0-r12-r13-release-2026-10-08.md).

Хронология ключевых архитектурных и продуктовых решений.

---

## 2026-05 — Prisma как источник схемы

**Решение:** Prisma 7 для DDL/migrations, runtime на `pg` + raw SQL в `dto.js`.

**Почему:** Быстрый MVP без полной миграции на Prisma Client; один тяжёлый SQL для каталога с in-memory cache.

**Статус:** Активно. TS foundation — путь к постепенному переходу.

---

## 2026-06 — Widget-first MVP

**Решение:** Покупка только через виджеты TC/Teplohod. ExternalOrder/ExternalTicket — зеркало.

**Почему:** Финконтур (YooKassa, чеки) откладывается; не блокирует запуск продаж.

**Статус:** Активно. CheckoutOrder/Payment/FiscalReceipt — не в runtime.

---

## 2026-06 — Event vs EventSession

**Решение:** Событие = карточка каталога. Слот времени = EventSession. Публичный каталог не показывает TC/Teplohod слоты как отдельные события.

**Почему:** UX и SEO: одна карточка «Речная прогулка» с выбором времени, не 50 дублей.

**Статус:** Активно.

---

## 2026-06-24 — Backend TS foundation (ветка `backend-ts-foundation`)

**Решение:** Параллельная TS-миграция без смены prod entrypoint. `server-entry.ts` + typed handlers + zod validation.

**Почему:** Типобезопасность и тесты без big-bang rewrite `dto.js`.

**Статус:** Foundation сохранён. Prod пока `node apps/backend/src/server.js`.

---

## 2026-06-25 — ProviderLink

**Решение:** `ProviderLink` для provider identity: EVENT, SESSION, OFFER, VENUE. `EventSourceLink` — legacy, постепенный переход.

**Почему:** Единый слой связи внешних id с внутренними сущностями.

**Статус:** В схеме и TS mapper. **Не удалять** при интеграции UI.

---

## 2026-06-20 — Deploy без затирания prod

**Решение:** Новый код в `/opt/daibilet`, smoke до переключения `daibilet.ru`.

**Почему:** Не ломать live без staging.

**Статус:** Активно.

---

## 2026-07-08 — Institution venues и event-venue-context

**Решение:** Runtime-определение учреждения из заголовка события (`event-venue-context.js`) без relink всех квестов.

**Почему:** ~4700 meeting points; relink 1229 — первый slice.

**Статус:** Портировано в `integrate/mvp-launch`.

---

## 2026-07-09 — Интеграция foundation + lovable UI

**Решение:**

1. База: `backend-ts-foundation` (не `feat/lovable-landings` целиком)
2. UI port точечно из lovable
3. **Не** мержить lovable `schema.prisma` (там удалён ProviderLink)
4. **Не** затирать TS modules и тесты
5. Staging: `/opt/daibilet-staging`, отдельный systemd/nginx

**Почему:** Lovable-ветка богата UI, но откатывает TS/ProviderLink foundation.

**Статус:** Завершена интеграция; prod deploy 2026-07-10.

---

## 2026-07-10 — Prod deploy integrate/mvp-launch

**Решение:** Prod `/opt/daibilet` переведён на `integrate/mvp-launch` (@ `4cee7a7`). Staging на `/opt/daibilet-staging`. Локальные prod hotfix сохранены в git stash.

**Почему:** Закрыть интеграцию foundation + lovable UI, не затирая ProviderLink/Prisma migrations.

**Runtime:** Prod по-прежнему `node apps/backend/src/server.js`, не `server-entry.ts`.

**Статус:** Deploy выполнен, browser widget smoke — вручную. GitHub @ `6df849f`, prod сервер отстаёт на 1 commit.

---

## Отложено (не в MVP runtime)

| Тема | Причина отложения |
|------|-------------------|
| YooKassa / внутренний checkout | Отдельная задача, schema foundation готова |
| Prisma Client в runtime | Фаза 2–4 миграции dto.js |
| pnpm workspace | Репо на npm; миграция не блокер |
| `packages/contracts` | Планируется; пока zod в `apps/backend/src/types` |

---

## 2026-07-10 — Фаза A: автопроверка виджетов через API

**Решение:** Эталонные slug + `npm run check:widgets` проверяют `widgetPayload`, `purchaseUrl`, `purchaseReady` на prod/staging до browser smoke.

**Почему:** Приоритет — открытие виджетов и корректная передача ID, а не продажи. API-check дешевле и воспроизводимее ручного клика.

**Статус:** Активно. Browser smoke 0.2 закрыт 2026-07-22 (ручное подтверждение). Импорт sync→БД — фаза B.

---

## 2026-07-10 — Фаза B: sync → PostgreSQL одним вызовом

**Решение:** `tc-import-catalog.js` после `tc-full-sync`; `POST /api/v1/tc/sync` = fetch + upsert + `ProviderLink`. TEP import дополнен `syncProviderLinksForSource` и diff stats.

**Почему:** Admin sync TC раньше писал только JSON — каталог на сайте не обновлялся. Единый pipeline снижает риск рассинхрона widget URL и БД.

**Статус:** Активно. Live smoke на prod — после deploy. Инварианты — фаза C.

---

## 2026-07-10 — Фаза C: инварианты и import guards

**Решение:** `check:sync-invariants` после sync; Event upsert сохраняет `slug` и `status` при HIDDEN/EventOverride.

**Почему:** Без автопроверки рассинхрон source links и widget URL остаётся незамеченным; import не должен снимать модерацию admin.

**Статус:** Активно. Prod baseline — после deploy. Staging DB split — фаза D.

---

## 2026-07-10 — Фаза D: post-deploy checks и CI

**Решение:** `post-deploy-check.sh` в deploy pipeline; GitHub Actions CI; nightly cron template; optional staging `start:ts` для parity.

**Почему:** Фазы A–C дали инструменты проверки — фаза D встраивает их в deploy и регрессию без ручного чеклиста.

**Статус:** Активно. Live deploy на сервер — ops по phase-d-deploy-parity.md.

---

## 2026-07-10 — Фаза E закрыта: typed rollout, не full rewrite

**Решение:** Prod/staging на `start:ts` со всеми `DAIBILET_TS_*`. Public read через typed DTO с parity; city/venue/admin read частично делегируют в `dto.js`. Staging DB отделена (`5438`). Codex `phase2-foundation` отложен до финконтура.

**Почему:** Контролируемый rollout без big-bang; legacy остаётся rollback и source of truth для сложной venue/admin логики.

**Статус:** Активно. Аудит: [audit-2026-07-10-stack-state.md](./reports/2026/audit-2026-07-10-stack-state.md).

---

## 2026-07-10 — Codex split: phase2-foundation, cherry-pick после F3

**Решение:** Codex = ветка **`codex/phase2-foundation`** (не `phase2-finance-next`). Unrelated history — **no wholesale merge**. Canonical public Next = **`apps/web`**. Cherry-pick после F3: Phase 2 schema, event change requests, admin contracts. **Не мержить** Codex Next в `apps/public` + proxy bridge.

**Почему:** Два конкурирующих Next-подхода (Path A proxy vs Path B full-stack). F3 cutover не должен блокироваться на merge Codex.

**Статус:** Активно. [codex-phase2-next-handoff.md](./codex-phase2-next-handoff.md), [codex-cherry-pick-plan.md](./codex-cherry-pick-plan.md).

---

## 2026-07-10 — F2 закрыт: landings ISR, catalog filters, widgets

**Решение:** Завершён F2 public SSR: landings (`/podborki` + SEO paths) с ISR/SSG, SSR-фильтры каталога (city/date/sort/q), client widgets TC/Teplohod на event page, `backend:next:parity`.

**Почему:** Exit criteria F2 — indexable HTML без JS + parity с legacy перед F3 cutover.

**Статус:** Активно. Следующий шаг — F3 ([phase-f3-cutover-checklist.md](./phases/phase-f3-cutover-checklist.md)).

---

## 2026-07-10 — Frontend остаётся Vite SPA (не Next.js)

**Решение:** `apps/public` и `apps/admin` — Vite 6 + React 19 CSR. Next.js не в scope MVP.

**Почему:** Текущий deploy (static + nginx + API) работает; миграция на Next.js не даёт ROI до стабилизации backend и SEO-требований.

**Статус:** Заменено Path B — Vite deprecated после F3 cutover.

---

## 2026-07-10 — Path B: Next full-stack monorepo (SEO)

**Решение:** Миграция на Next.js App Router (`apps/web`) + pnpm monorepo + Prisma. SSR для indexable страниц (catalog, event, city, venue, landings). Не откладывать SEO ради стабильности SPA.

**Почему:** Vite CSR + lazy load 60 — поисковики получают мало контента без JS. Path B из аудита — целевое решение.

**Codex:** параллельно **`codex/phase2-foundation`** — Phase 2 schema + event change requests; cherry-pick **после F3**, **без** YooKassa runtime и **без** Codex Next/proxy.

**Статус:** Активно. F2 ✅. [phase-f-next-fullstack.md](./phases/phase-f-next-fullstack.md), [codex-phase2-next-handoff.md](./codex-phase2-next-handoff.md). Ветка `feat/next-monorepo`.

---

## 2026-07-10 — F2: full-stack read (Prisma в Next, не proxy)

**Решение:** Public SSR и Route Handlers читают через Prisma/`public-*.dto.ts` port в `apps/web`, без промежуточного fetch к `apps/backend`. Legacy backend остаётся для sync/writes/admin до F4/F5.

**Почему:** Один раз попыхтим с porting DTO — дальше проще: нет dual HTTP hop, единый type graph, проще cutover и retire `dto.js`.

**Статус:** Активно. F2 ✅ на `feat/next-monorepo`.

---

## 2026-07-10 — Catalog page sizes: 100 / 200 / 300

**Решение:** Public catalog default limit **100**, max **300**, UI selector **100 / 200 / 300**. SSR page 1 всегда рендерит default (100), независимо от selector.

**Почему:** Круглые порции, ×1.67 к текущим 60, вписываются в perf budget (~8 KB JSON на 100). Константы в `@daibilet/contracts/catalog`.

**Статус:** Активно.

---

## 2026-07-13 — Defer `tc:sync` widgetUrl backfill на prod

**Решение:** Не запускать полный `npm run tc:sync` на prod в рамках этапа 0. Оставить pipeline (фаза B) для staging и плановых maintenance windows; prod backfill — только при регрессии saleable events или перед включением nightly cron.

**Почему:**

1. **Saleable path закрыт:** `check:widgets` prod **4/4 OK** (2026-07-13) на эталонных TC/TEP slug — `purchaseReady`, `widgetPayload`, `purchaseUrl` в порядке; ProviderLink покрывает опубликованные события.
2. **Долг не блокирует MVP:** ~62k offers без `widgetUrl` в audit — в основном исторический хвост / не-saleable; не влияет на CTA «Купить» на indexable карточках.
3. **Риск maintenance:** prod `tc:sync` = длинный fetch + mass upsert; без окна возможны lock/contention и случайный сброс admin override (см. фаза C guards — но rollback дороже defer).

**Критерии пересмотра (любой → запланировать sync):**

- `check:widgets` prod FAIL на эталонах после deploy/import
- `check:sync-invariants` prod: saleable event без ProviderLink / без widget URL
- Новая массовая публикация TC-каталога без widget URL
- Включение nightly `check:sync-invariants` + алерт (audit §151)

**Пересмотр:** 2026-08-01 или при первом prod FAIL виджетов.

**Follow-up 2026-07-13:** выполнен `npm run tc:sync` на prod (тогда `213.171.7.16`, ныне MSK `.184`): 17356 source events, 17082 offers с widgetUrl, 66535 ProviderLink, ~101s. `check:widgets` 4/4 OK после sync.

**Статус:** Активно (defer снят для TC backfill; browser smoke 0.2 ✅ 2026-07-22).

---

## 2026-10-15 — Внутренняя продажа с исполнением через API поставщика

**Решение:** Разделяем владельца платежа, источник записи заказа и способ исполнения каждой позиции. Покупка и оплата в Daibilet с выпуском билета через API поставщика остаётся внутренней продажей `CheckoutOrder`; внешний ID/номер поставщика сохраняется в `FulfillmentItem` и не создаёт второй импортированный заказ для финансовой сводки. Импортированная продажа с оплатой у Ticketscloud/Teplohod остаётся внешней. Если API партнёра принимает и платёж, этот поток классифицируется отдельно по фактическому владельцу денег.

**Почему:** `Supplier.integrationMode=API_SYNC`, `SupplierIntegration`, `CheckoutOrder` и `FulfillmentItem.provider` уже дают основу, но бинарный `sourceKind` в текущем DTO не описывает все три оси. Без разделения реестр может удвоить продажи, показать неверные денежные действия или выдать билет до ответа поставщика.

**Статус:** Продуктовый контракт; реализация API-адаптера, расширение DTO и smoke выполняются отдельными срезами.

**Уточнение владельца:** В API-шлюзе платёж принимает Daibilet, но это не требует единого checkout UI: для поставщика допускается отдельный сценарий покупки. Деньги затем либо распределяются сплитом, либо целиком проходят через Daibilet с последующим расчётом. Поставщик планирует давать квоту; билет автоматически выдаётся при открытом слоте и подтверждённом наличии. Реализация должна отдельно подтвердить протокол резерва и ответ поставщика о выпуске: одного открытого слота недостаточно для показа действительного билета.

---

## 2026-10-15 — Places: родительский тип, подтип и безопасная сверка PDP

**Решение:** `Venue.placeType` хранит один родительский тип Places, `placeSubtype` - один предметный подтип. `hubTags` и `isMainPlace` отвечают за редакционную навигацию; `pageTemplate` и роли - за поведение страницы. `transport/pier` не выводит расписание без подтверждённой связи конкретного `EventSession` с точкой отправления. Файл PDP является полным редакционным источником только для завершённых городских хабов; отсутствие записи в нём само по себе не удаляет другие PDP.

**Почему:** старый `VenueKind` смешивает тип места, роль площадки и поставщицкие ярлыки. Например, в `CONCERT_HALL` встречаются пабы и открытые площадки, а в `PIER` - объекты без подтверждённой посадки. Новые записи с ошибками координат, сомнительной идентичностью или без проверенного изображения остаются на сверку и не публикуются автоматически.

**Статус:** Внедрение поэтапно; массовые импорты проходят проверку идентичности и запускаются отдельно от миграции схемы.

## Шаблон новой записи

```markdown
## YYYY-MM-DD — Краткое название

**Решение:** ...

**Почему:** ...

**Статус:** Активно / Отменено / Заменено ссылкой на новую запись
```

## 2026-11-16 — Единый доменный URL-канон

**Решение:** Целевые URL всех публичных сущностей зафиксированы в
[`domain-url-canon-2026-11-16.md`](./domain-url-canon-2026-11-16.md): города
живут на `/{city}`, регионы на `/regions/{region}`, городские каталоги мест
на `/{city}/places`, типы мест — по утверждённому реестру, а EventPage
сохраняют `/events/{slug}`. Каталоги, PDP и редакционные сущности имеют
раздельные URL-обязанности. Уровень типа места не меняет адрес PDP.

Старые URL не отключаются в ходе реализации. Переезд `/cities/{slug}` и
`/places/c/{city}` выполняется отдельным проверенным выпуском по точной
production-карте. Event/slot URL редиректятся только по точной Event ID связи
с опубликованной EventPage. Неопубликованные направления из справочника сами
по себе не получают публичный или индексируемый хаб.

**Почему:** Уменьшить конфликты между динамическими Next.js routes, остановить
появление новых slot-level индексируемых страниц и сохранить старые посадочные
до проверки редиректов и canonical parity.

**Статус:** Целевой канон и матрица зафиксированы; новые маршруты, sitemap,
canonical и редиректы внедряются отдельными этапами. Production URL не менялись
по состоянию отчёта 2026-11-16. Route/staging acceptance remains open; see
[`city-region-place-url-canon-2026-11-16.md`](./city-region-place-url-canon-2026-11-16.md)
and [`pdp-closeout-progress-2026-11-16.md`](./pdp-closeout-progress-2026-11-16.md).

## 2026-11-12 — Imported place candidate versus editorial PDP

**Decision:** An imported Venue with `pageStatus=CANDIDATE` is a public,
accessible basic PDP and must return HTTP 200 with `noindex, follow` by default.
Missing editorial fields must not turn that candidate route into a 404; they
remain visible as completion requirements in the editor. After an editor
completes and publishes the PDP, it becomes indexable and enters the public
sitemap. `HIDDEN` remains unavailable. Do not expose draft editorial content
while serving the candidate page.

**Why:** Availability and search indexing are separate controls. Imported
places should be reviewable and usable as simple informational cards before
they have a full editorial profile or sales contract; publication is the
editorial gate for search.

**Implementation status:** Implemented locally on 2026-11-12: CANDIDATE detail
routes bypass missing-copy gates and remain noindex; the admin derives indexation
from editorial status; PUBLISHED pages are indexable regardless of ticket
availability and remain eligible for sitemap verification. City-page venue
counters are recalculated from the matched session-to-venue links. Regression
tests and typechecks pass locally; staging verification is pending in the
2026-11-16 closeout report. This is code evidence, not confirmed release state;
see [`pdp-closeout-progress-2026-11-16.md`](./pdp-closeout-progress-2026-11-16.md).

The original decision was recorded 2026-11-12. A later copy was consolidated
here on 2026-11-26; it is not a second contract.

## 2026-11-12 — Safe automatic migration from legacy Event URLs

**Decision:** Preserve old Event/slot URLs as fallback until a stable EventPage
is publicly published. After publication, issue a permanent redirect only when
the old path maps to the Event through an exact Event ID and that Event is
explicitly linked to that EventPage. Never infer URL ownership from title,
city, venue, provider parent, or a partial ID. If a route is ambiguous, the
EventPage is still draft, or no exact target exists, do not redirect; retain a
working legacy response where the source Event is public, otherwise return the
appropriate not-found response. Conflicts and unresolved paths must appear in
the dry-run report and block automatic redirect activation.

**Why:** Old indexed links must not be lost during the EventPage migration, but
automatically guessed redirects can merge distinct local events or tours and
send visitors to the wrong content. Publication is the cutover gate: draft
content must not become a public redirect target.

**Implementation status:** Decision only; the public resolver currently reads
EventPage slugs and Event IDs but does not use `EventPageRoute` as a redirect
map. The route table is metadata, not proof that redirects work. Implement an
exact-ID route-map dry run, conflict reporting, and public permanent redirects
in code; validate legacy fallback and redirect behavior on staging before
populating production route mappings. Hidden/removed Events without an exact
published EventPage remain 404 unless a later reviewed lifecycle policy says
otherwise. This implementation status is from the 2026-11-12 review and needs
fresh verification before activation; see the route migration gates in
[`pdp-closeout-progress-2026-11-16.md`](./pdp-closeout-progress-2026-11-16.md).

---

## 2026-11-13 — Persistent production image root

**Решение:** Nginx продолжает раздавать прежние `/images/...` URL из постоянного `apps/web/public/images`. Production deploy только проверяет наличие этого каталога и не гидрирует его из `apps/public/public/images`. Runtime image delta доставляется отдельно, additive и с SHA-256 проверкой. Legacy-каталог и его Git-история остаются до завершения отдельной миграции CI-источника и проверки восстановления из архива.

**Почему:** Web image root — persistent production data, а повторная копия из legacy может вернуть устаревшие версии поверх активных изображений. Путь Nginx не меняем, чтобы не ломать уже опубликованные адреса.

**Implementation status:** Локально подготовлено: deploy helpers теперь проверяют persistent root без копирования и исправления владельца. Production delta из 18 URL проверена (18/18 HTTP 200; 4 файла добавлены, 14 уже были с совпадающим SHA-256). Изменения deploy scripts требуют отдельного релиза; CI `web:build` пока использует legacy-дерево как эфемерный источник проверки OG-файлов. Ничего в Git или на сервере из legacy-деревьев не удалялось.

## 2026-11-18 — Theme-first URLs for city landings

**Decision:** A thematic landing is the primary entry point; city is its geographic refinement (`/{theme}/{city}`, for example `/novyj-god/moscow`). Preserve existing public URLs and their search history. Do not create a parallel URL or redirect as part of a UI refresh. Publish city variants only when the route matrix allows the theme and the variant has a supported catalog route.

**Internal links:** Each supported theme-city pair should have crawlable HTML links from the national theme page, the city's collections index, its city hub, and matching editorial articles. The city hub must link directly to current supported themes; routing only through `/podborki/c/{city}` does not replace the direct link. City selection on a theme page must preserve the theme and navigate to the selected city's canonical URL. `/podborki/c/{city}` remains the city-level collections index; it does not replace the theme-city landing.

**Why:** The existing topic-first hierarchy scales across themes and cities while preserving URLs already exposed to search engines. Crawlers and users need ordinary links between the national page, city variants, city hubs, collections, and related articles.

**Status:** Architecture locked; live URL/SEO audit is incomplete. The 17.11 snapshot confirmed 4 sitemap/noindex conflicts and left 60 robots rows unchecked; it does not contain the complete reported list of 13. Live page checks show a count mismatch for New Year (catalog index 490 in Moscow versus 0 events in the national landing HTML); the exact seasonal inventory and live sitemap remain unverified. See [landing URL architecture and audit](./reports/2026/landing-url-architecture-and-audit-2026-11-18.md). Do not change indexability thresholds, seasonal rules, routes, redirects, or sitemap membership until the URL-by-URL audit is complete.

## 2026-11-24 — Six regional capitals as city-hub candidates

**Decision:** Add Makhachkala, Yakutsk, Petropavlovsk-Kamchatsky, Salekhard,
Anadyr, and Maykop to the standalone city registry and regional-center map so
they can appear as city candidates in search and regional navigation. Until an
editorial city hub is prepared, each gets only a short factual hero brief and
remains `noindex, follow`. A reviewer can explicitly enable indexing after the
hub is ready. Do not generate must-see places, routes, FAQ, or full destination
copy as part of this candidate step. These administrative centers are not
added to `cityToRegion`, which remains the map for regional satellite towns.

**Why:** Regional capitals should be discoverable even when the rest of the
city guide is not ready. Search visibility remains gated by editorial review,
and satellite towns continue to roll into their regional collections.

**Status:** Implemented in the city routing and regional-center data locally;
hero briefs and candidate-only indexability are wired in web. Not committed,
deployed, or verified against staging in the 2026-11-24 decision snapshot.
Confirm current branch and staging status before treating the candidates as
available publicly.

## 2026-11-24 — Editorial display titles for imported venues

**Decision:** Keep the supplier/imported `Venue.title` as the source identity for
sync, search matching, grouping, and slug generation. Store an optional
`Venue.editorialTitle` separately and use it only for public display and venue
editorial work. Catalog sync must never write this field. An empty value falls
back to the imported title; clearing the field restores that fallback without
changing venue identity or URLs.

**Why:** Supplier venue names can contain temporary-location instructions or
other source text that reads poorly in event cards. Editing the imported title
directly is not durable because TC and TEP syncs may replace it, and using an
editorial label as a grouping key could merge otherwise distinct venues.

**Status:** Implemented and deployed in production on 2026-11-25 (SHA
`8fb9d4578`). The additive migration, admin editing field, public event and
venue display, and deployment migration step are live. Venue
`venue_6af1cb64a7280ee86d0f6959` now has editorial title
`Цирк-шапито «Даймонд»`; its imported title and address remain unchanged. The
public API and event page were checked after the update.

## 2026-12-03 — Ticketscloud import row isolation and editorial source hash

**Decision:** Validate normalized Ticketscloud catalog rows before writing and
isolate row-level payload/normalization errors with savepoints inside the
existing catalog transaction. PostgreSQL and constraint errors remain fatal.
When some rows are rejected, retain successful rows for retry, mark the sync
run `FAILED`, record rejected source IDs in its stats, and skip full-snapshot
missing-row reconciliation/deactivation. Do not change EventPage identity or
automatically merge products as part of this importer hardening.

Use a canonical editorial source hash over effective title, description and
age limit. Exclude prices and schedule/availability so routine offer updates do
not enqueue editorial review. Continue accepting description-only hashes from
existing rewrite batches during transition. Schedule the existing editorial
registry refresh after successful normalization; the registry/export remain
owned by the existing workflow.

**Status:** Implemented on `codex/product-registry-targeted-20261203`. Historical
unversioned approved hashes compare as v1 description-only; new batches and
accepted revisions record v2. PostgreSQL savepoint and editorial import
regressions run only on disposable databases. No production sync, SEO
migration, or deploy was run.
