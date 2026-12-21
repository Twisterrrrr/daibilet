# Реестр открытых PR: SHA, CI, зависимости, готовность (срез 2026-12-21)

- Снято: 2026-12-21 ~22:05 UTC через GitHub API (`pulls?state=open` = **27 PR**). CI - по `check-runs` головного SHA (`validate-build-test`, `catalog-postgres-integration`, `buyer-ticket-mail-db-test`). `mergeable` - из `GET /pulls/{n}`; `unknown` = GitHub не успел посчитать на момент снятия (повторный запрос обычно заполняет).
- Ни у одного PR не назначены `requested_reviewers`.
- Обозначения: `clean` - merge без конфликтов; `dirty` - конфликт с базой; `draft` - автор не готов мержить.

| # | SHA | Ветка -> база | Draft | Mergeable | CI | Обновлён | Зависимости / блокеры |
|---:|---|---|---|---|---|---|---|
| 184 | `c03003a6b` | fix/catalog-calendar-intl-bounded-20261221 -> feat | да | clean | 3/3 OK | 12-21 18:40 | Блокер: draft. CI зелёный, конфликтов нет - кандидат «первый» |
| 181 | `1b4f961cd` | feat/canonical-places-sitemap-ready-gate -> feat | да | **dirty** | 3/3 OK | 12-21 17:26 | Конфликт с базой + draft |
| 180 | `2a184ae89` | perf/prepared-legacy-landings-xml -> feat | да | clean | 3/3 OK | 12-21 17:26 | Зависит от #170 (в теле «#170»); сам #170 - draft/dirty/no-CI |
| 182 | `d2ee78826` | perf/prepared-landings-v2-xml -> `perf/prepared-legacy-landings-xml-20261221` (ветка #180) | да | clean | **0** | 12-21 17:28 | Stacked on #180 («сначала #180»); CI не запускался |
| 178 | `8bb1c8e1d` | codex/new-year-canonical-event-links-pilot -> feat | да | **dirty** | 3/3 OK | 12-21 15:56 | Конфликт; draft |
| 166 | `81076685e` | codex/places-city-only -> feat | да | clean | 3/3 OK | 12-20 16:15 | Флаг `DAIBILET_PLACES_CITY_ONLY=1` (default off); блокер: draft + ревью |
| 169 | `e5fa2f231` | codex/canonical-city-places-scope -> `codex/places-city-only-20261220` (ветка #166) | да | clean | **0** | 12-20 16:48 | «Stacked on #166; не мержить/деплоить до активации контракта #166»; CI не запускался |
| 162 | `b8bbe3b44` | codex/p1-event-url-reviewed-slot -> feat | да | **dirty** | 3/3 OK | 12-20 14:43 | Конфликт; draft; механизм default-off |
| 160 | `b4f3a0c34` | fix/newyear-authoritative-slot-window -> feat | да | **dirty** | 3/3 OK | 12-20 13:39 | **HOLD** в теле: нужна приёмка Astra + отдельный GO на прод; ссылки #159/#161/#133/#154/#157/#158/#130; конфликт |
| 155 | `db954573a` | codex/prepared-events-picker-offline -> feat | да | **dirty** | 3/3 OK | 12-20 09:27 | Конфликт; draft; изолированный producer (без runtime) |
| 171 | `79ceb560c` | codex/eventpage-temporary-status -> **release/web-places-20261220** | да | **dirty** | **0** | 12-20 19:50 | База - release-ветка (не feat); конфликт; CI не запускался |
| 170 | `6fcef34a8` | codex/prepared-sitemap-pair -> **release/web-places-20261220** | да | **dirty** | **0** | 12-20 19:45 | База - release-ветка; draft; конфликт; CI не запускался |
| 152 | `60bc3fcbc` | test/city-readiness-fake-clock -> feat | да | unknown | 3/3 OK | 12-20 09:22 | Ссылка на #142 (тест без прода); блокеры: draft + mergeable не посчитан |
| 148 | `15d990a52` | codex/eventpage-lean-session-hydration -> feat | да | unknown | 3/3 OK | 12-20 08:55 | CI зелёный; блокер: draft (+mergeable unknown) |
| 147 | `f1b0c4a82` | codex/catalog-snapshot-serialize-once-pr93 -> feat | да | unknown | 3/3 OK | 12-20 08:38 | Узкий перенос из #93; блокеры: draft, mergeable unknown |
| 136 | `113dc9646` | fix/events-preserve-old-public-1215 -> feat | да | unknown | 3/3 OK | 12-15 20:19 | Самостоятельный релиз событий; draft |
| 131 | `a92cfbbdb` | fix/places-type-compat-20261214 -> feat | да | unknown | 3/3 OK | 12-14 06:09 | Совместимое чтение каталога; draft |
| 95 | `742ccffd9` | codex/ssr-resilience-city-venue-final -> feat | **нет** | unknown | 3/3 OK | 12-08 15:09 | Ссылки #105/#90; готов к ревью; блокер: mergeable/ревью |
| 92 | `7728fe143` | codex/editorial-gateway-20261203 -> feat | да | **dirty** | 2/2 OK | 12-05 16:52 | Конфликт; draft; Editorial Gateway MVP (owner/ревью) |
| 90 | `223f94934` | codex/rsc-ssr-cache-targeted-20261203 -> feat | **нет** | unknown | 3/3 OK | 12-06 09:32 | Зависит от #105; готов к ревью |
| 72 | `155bd90ba` | fix/landing-date-filtering -> feat | **нет** | unknown | **0** | 12-17 20:59 | CI не запускался - главный блокер |
| 58 | `d489aad94` | codex/my-day-release-20261115 -> feat | **нет** | unknown | 2/2 OK | 11-16 05:59 | Открыт 35 дней; в прогоне нет catalog-postgres check |
| 49 | `b1df39633` | codex/order-access-proof-bff -> feat | да | unknown | 2/2 OK | 10-23 20:19 | Finance/buyer order proof - зона владельца; draft; 2 мес |
| 32 | `59160c503` | feat/ai-rewrite-queue -> feat | **нет** | unknown | **0** | 10-20 19:50 | Зависит от #31; CI не запускался; 2 мес |
| 14 | `9ba695c76` | codex/seo-canonical-monitoring -> feat | **нет** | unknown | 1/1 OK | 09-25 17:34 | 3 мес; готов к ревью/ребейзу |
| 5 | `e8332a225` | codex/stage0-admission-ticket-core -> **codex/phase2-finance-supplier** | **нет** | **dirty** | validate **skipped**, finance OK | 10-27 17:14 | Финансы/YooKassa - владелец; база finance-ветка; конфликт; validate skipped |
| 2 | `068903deb` | cursor/phase-g-admission-checkout -> feat | **нет** | unknown | validate **failure** | 07-30 10:13 | Финансы (Phase G); **CI красный**; открыт 5 мес |

## 3.1 Фактическая готовность (сводка)

- **Можно двигать сразу (CI зелёный, mergeable clean, снять draft + ревью):** `#184`, `#166`.
- **CI зелёный, но конфликт с базой (нужен rebase):** `#181`, `#178`, `#162`, `#160` (HOLD), `#155`, `#92`.
- **Stacked-зависимости:** `#180 -> #170`; `#182 -> #180`; `#169 -> #166`; `#152 -> #142`; `#147 -> #93`; `#90 -> #105`; `#32 -> #31`.
- **Неверная база (release/finance-ветка вместо feat/next-monorepo):** `#171`, `#170` (release/web-places-20261220), `#5` (finance-ветка); `#182`, `#169` - на ветки других PR.
- **Без CI-прогонов:** `#182`, `#171`, `#170`, `#72`, `#32`.
- **Зона владельца (финансы):** `#2` (CI failure), `#5` (validate skipped, dirty), `#49` (buyer order access proof).
- **Долгоживущие (>= 1 мес):** `#49`, `#32`, `#14`, `#2`, `#58` - ребейзить/добивать либо закрывать, чтобы не засорять реестр.

