# DTO Decomposition v2: карта таксономии и зависимостей (2026-12-22)

Статус: архитектурная карта, код не переносится. База: `feat/next-monorepo` после #184.
Интегрирована 2026-12-23 вместе с guard-ledger #186 (`apps/backend/src/catalog-full-read-guard.test.ts`
теперь в базе), foundation #195 и поколениями #196; ledger-числа перепроверены на интеграционной
ветке - см. [отчёт об интеграции](./cityfirst-integration-and-generation-hardening-2026-12-23.md).
Цель: разложить `dto.js` и соседние DTO-модули по типам контента, не создавая дублирующей
инфраструктуры и не меняя публичные контракты API.

## 1. Что реально есть в коде (инвентаризация)

### 1.1 Events: таксономия подкатегорий

`apps/backend/src/catalog-taxonomy.ts` - единственный источник истины:

| category.slug | title | subcategory slugs |
|---|---|---|
| `events` | Афиша | `concerts`, `performances`, `shows`, `festivals` |
| `culture` | Культура | `exhibitions`, `museums` |
| `excursions` | Экскурсии | `excursions` |
| `entertainment` | Развлечения | `entertainment` |
| `active-leisure` | Активный отдых | `active-leisure` |

Итого 9 узлов подкатегорий в 5 категориях. `resolveEventTaxonomy()` разбирает
`editorialSubcategorySlug/Title`, `sourceSubcategories`, `tags`, `landingSlugs`, `title` в этой
последовательности приоритетов и возвращает `{ category, subcategory, confidence, reasons }`.
Значения `SOURCE_LABELS` / `LANDING_LABELS` - словари алиасов (русские названия, слаг-алиасы,
слаги посадок), к девяти узлам они ничего не добавляют.

### 1.2 Events: списки (lists), а не типы

`resolveCatalogLists()` даёт 4 ключа, которые попадают в `PublicSessionDto.catalogLists`:

- `family_kids` - возраст <= 6 и сигналы "для детей" (`scoreFamilyAudience`);
- `family_all` - возраст <= 6 и семейные сигналы;
- `free` - `freeAdmissionConfirmed` или `priceFrom === 0`;
- `weekend` - `weekendSessionConfirmed` или сессии в выходные (по локальному времени события).

Важно: **"family" - это не тип контента и не узел таксономии**, а вычисляемый список/фасет.
"Театр" (`performances`), "концерты" (`concerts`) и т.п. - узлы таксономии; "семейное" - проекция.

### 1.3 Events: правила посадок (landings)

`apps/backend/src/landing-rules.ts` - 29 правил `LANDING_RULES`: `river-cruises`, `river-party`,
`bridges-night`, `new-year`, `moscow-dinner-boat`, `moscow-city-day`, `salute-9-may`, `bus-tours`,
`standup`, `planetarium`, `spb-yards`, `family-kids`, `concerts-genre`, `moscow-museums`,
`walking-tours`, `country-tours`, `exhibitions`, `unusual-theatres`, `excursions`, `rooftops`,
`active-sport`, `quest-tours`, `show-programs`, `self-development`, `intimate-concerts`,
`improv-tribute`, `graduation`, `international-womens-day`, `maslenitsa`. Плюс
`LANDING_SLUG_ALIASES` и сезонность `isLandingOffSeason`/`OFF_SEASON_LANDING_SLUGS`.
Матчинг кладётся в `PublicSessionDto.landingSlugs` на этапе сборки каталога, в запросе работает
только сравнение `landingSlugs.includes(slug)`.

### 1.4 Events: фильтры каталога (`public-catalog.dto.ts`)

`matchesCatalogQuery(session, query, ignore)` - 10 измерений, все in-memory по снапшоту:

| Измерение | Поле запроса | Предикат |
|---|---|---|
| ids | `ids` | `session.id` или `groupKey` |
| destination | `destination` | точное совпадение `session.destination` |
| city | `city` | `city`/`destination`/`citySlug`/`sourceCitySlug` |
| category | `category` | `category`, `subcategories`, `catalogSubcategory.slug/title`, `catalogCategory.slug/title` |
| tag | `tag` | `tags` или `catalogLists[].key/title` |
| landing | `landing` | `landingSlugs.includes` |
| excludeLanding | `excludeLanding` | ни одного из списка |
| date preset | `date` | `today`/`tomorrow`/`weekend` по локальному времени (`public-catalog-date-filter.ts`) |
| price | `minPrice`/`maxPrice`/`priceMax` | `matchesCatalogPrice` |
| age | `ageMax` | `matchesCatalogAgeLimit` |
| date range | `from`/`to` | **SQL** `EventSession` (`filterPublicCatalogSessionsByDateRange`, `loadPublicCatalogDateRangeSlots`) + превью-слоты |
| q | `q` | подстрока по title/city/destination/venue/category/subcategories/tags |

Фасеты - `buildConditionalCatalogFacets`: 4 прохода `matchesCatalogQuery` с `ignore` по одному
измерению (cities; categories+subcategories+catalogLists; landings; priceSteps). Сортировки -
`sortCatalogSessions`/`compareCatalogOrder`, дедуп - `catalogSortDedupes` для popular/random,
`departing_soon` - по ближайшему слоту. Гидратация слотов - `hydrateCatalogUpcomingSlots`
(Prisma: event + session) с лимитом превью-слотов.

### 1.5 SQL-зависимости публичного контура

| Где | SQL | Зачем |
|---|---|---|
| `public-catalog.dto.ts` | Prisma event+session (`hydrateCatalogUpcomingSlots`) | превью-слоты карточек |
| `public-catalog.dto.ts` | SQL `EventSession` range (`from`/`to`) | точная доступность по датам |
| `public-catalog.dto.ts` | rebuild (inline/child) | пересборка v3-снапшота |
| `public-search.dto.ts` | `ACTIVE_SESSION_SQL` + LIKE | `/api/public/search` |
| `public-venue-read.js` | venues/cities lean SQL, nearby, stops | Places/venues/карта |
| `public-event.dto.ts` | Prisma event/sessions/related | EventPage |
| `dto.js` | `db.stats()` | home/stats |

### 1.6 Places: таксономия площадок

- Prisma `VenueKind` (17): `VENUE`, `MUSEUM_ART_SPACE`, `THEATER`, `CONCERT_HALL`,
  `CLUB_BAR_RESTAURANT`, `PIER`, `MEETING_POINT`, `OUTDOOR_LOCATION`, `SPORT_ACTIVITY_SPACE`,
  `ATTRACTION`, `PARK`, `MONUMENT`, `GASTRO`, `TEMPLE`, `BUS`, `ONLINE`, `OTHER`.
- Prisma `PlaceType` (12): `ARCHITECTURE`, `MONUMENT`, `MUSEUM`, `RELIGION`, `NATURE`, `URBAN`,
  `THEATRE`, `ENTERTAINMENT`, `FOOD`, `VENUE`, `TRANSPORT`, `OTHER`.
- `place-taxonomy-candidates.ts`: эвристика только предлагает кандидата для `ENTERTAINMENT`:
  `circus`, `cinema`, `planetarium`, `aquarium`, `water_park`, `zoo`, `quest`,
  `observation_deck`, `amusement_park` (вариант `attraction`/`park`).
- `PlacePageTemplate`: `DEFAULT` | `PIER_DEPARTURES`.
- Admission: в публичном backend отдельного DTO нет. В mainline это: (а) исключение музейных
  admission-строк из каталога (`isPublicCatalogExcludedMuseumAdmission`), (б) finance-projection
  и checkout-страницы web (`/checkout/admissions/[slug]`), (в) `pdp-documents.js`
  (`conversion.mode = admission`). Вывод: **admission остаётся внутри Places**, отдельным
  top-level DTO не выделяется.

### 1.7 Роль `dto.js`

`apps/backend/src/dto.js` (8450 строк) - legacy-монолит: home, home/preview, stats, search
(fallback), promo-blocks, landings-catalog, landing page, city page, event page,
destinationRows, audit + сборка индексов/снапшота. Full-read ledger #186 фиксирует в нём 17
вызовов полного каталога; это главный источник повторной обработки.

## 2. Какие типы действительно требуют своего DTO

Критерий: модуль оправдан, если у типа есть собственная логика - набор правил посадок,
дефолтные фильтры/сортировки, свои фасеты или отдельные поля/источники. Если тип отличается от
других только фасетом или списком - это конфиг или проекция над общим движком.

### 2.1 Events

| Модуль | Слаг(и) таксономии / правила | Свой DTO? | Обоснование |
|---|---|---|---|
| `concerts.dto` | `concerts`; `concerts-genre`, `intimate-concerts` | да | свои правила посадок и фасеты жанров; дефолтный порядок по времени |
| `theatre.dto` | `performances`; `unusual-theatres` | да | привязка к площадкам-театрам (`VenueKind.THEATER`), свои исключения |
| `shows.dto` | `shows`; `standup`, `show-programs`, `improv-tribute` | да | возрастные ограничения/вечерние слоты, отдельные правила |
| `festivals.dto` | `festivals`; `new-year`, `maslenitsa`, `graduation`, `international-womens-day`, `salute-9-may` | да | сезонные окна (`minStartsAtHour`, `includeStartsAtHourUntil`), off-season |
| `exhibitions.dto` | `exhibitions`; `exhibitions` | да (тонкий) | выставки как события; музейные admission-строки исключаются |
| `excursions.dto` | `excursions`; `river-cruises`, `river-party`, `bridges-night`, `moscow-dinner-boat`, `moscow-city-day`, `bus-tours`, `walking-tours`, `country-tours`, `rooftops` | да | самая насыщенная правилами группа, причалы/теплоходы |
| `entertainment.dto` | `entertainment`; `planetarium`, `quest-tours`, `family-kids` | да | подтипы площадок (`planetarium`, `quest`, `zoo`, ...) |
| `active-leisure.dto` | `active-leisure`; `active-sport` | нет | только конфиг над общим движком (фильтр по узлу + дефолты), без своей логики |
| `family.dto` | `catalogLists`: `family_kids`, `family_all`; `family-kids` | нет | это списки/проекция (`resolveCatalogLists`), а не тип контента |
| `museums` (как Events) | `museums`; `moscow-museums` | нет | музейные события уходят в Places + admission; admission-строки каталога исключены (`isPublicCatalogExcludedMuseumAdmission`) |

Итого по Events: 6 самостоятельных модулей (concerts, theatre, shows, festivals, excursions,
entertainment), 1 тонкий (exhibitions), 2 без отдельного DTO (active-leisure - конфиг, family -
проекция). `museums` в Events не выделяется.

### 2.2 Places

| Модуль | Источник | Свой DTO? | Обоснование |
|---|---|---|---|
| `venues.dto` | `public-venue-read.js` (hub, city scope, 7/7 городов), `public-venue-handler.ts` | да | базовый слой: листинг/хаб/карта, от него зависят остальные |
| `museums.dto` | `VenueKind.MUSEUM_ART_SPACE`, `PlaceType.MUSEUM`, `PlacePageTemplate` | да | музейный билет = admission, отдельные поля и исключения |
| `theatres.dto` | `VenueKind.THEATER`, `PlaceType.THEATRE` | да (тонкий) | театры как площадки, связка с `theatre.dto` событий |
| `parks.dto` / `zoos.dto` | `VenueKind.PARK`, `PlaceType.NATURE/URBAN`; `ENTERTAINMENT` подтип `zoo` | нет | фасеты/подтипы над `venues.dto` (`place-taxonomy-candidates.ts` - только кандидаты) |
| `attractions.dto` | `VenueKind.ATTRACTION`, `ENTERTAINMENT` подтипы `circus`/`aquarium`/`water_park`/`amusement_park`/`observation_deck`/`cinema` | нет | подмножество `venues.dto` по подтипам |
| `admission.dto` | `AdmissionProduct`/`AdmissionOffer` (finance-projection, checkout) | нет (в этом этапе) | admission остаётся внутри Places как подмодуль; публичного контракта сейчас нет |

Итого по Places: 3 самостоятельных (venues, museums, theatres), остальное - подтипы/фасеты.

## 3. Целевая структура модулей

```
apps/backend/src/dto/
  shared/
    snapshots.ts      // adopt/read снапшота; поколения и lease (city-first-generation)
    cache.ts          // TTL/SWR-кеши, single-flight
    indexes.ts        // destinationIndex/venueIndex/slugIndex, byId, resolveSessionsFromIdIndex
    pagination.ts     // page/offset/limit clamp, hasMore, pageSize
    normalization.ts  // нормализация title/city/venue, slug-алиасы, цены
    filters.ts        // предикаты city/category/landing/date/price/age/q + facets + sort
  events/
    concerts.dto.ts
    theatre.dto.ts        // taxonomy slug: performances
    shows.dto.ts
    festivals.dto.ts
    exhibitions.dto.ts
    excursions.dto.ts
    entertainment.dto.ts
    active-leisure.dto.ts // конфиг над shared/filters
    family.dto.ts         // проекция catalogLists family_kids/family_all
    events.dto.ts         // национальная Афиша: общий builder + фасеты всех типов
  places/
    venues.dto.ts
    museums.dto.ts
    theatres.dto.ts
    admission.dto.ts      // внутри Places; подключается, когда появится публичный контракт
apps/backend/src/dto.js   // остаётся совместимым фасадом (см. раздел 5)
```

Правила структуры:

1. Новые модули - TypeScript (`*.ts`), потому что `apps/backend/tsconfig.json` проверяет
   `src/**/*.ts`, а `.js` вне typecheck. Импорт из TS - со спецификатором `.js`
   (`from './shared/filters.js'`), из `dto.js` - как уже принято (`./public-catalog-exclusions.ts`).
2. Никаких отдельных SQL-запросов на тип: всё, что читается из снапшота/индекса, читается
   один раз общим слоем; SQL остаётся только там, где он уже есть (гидратация слотов, range по
   `EventSession`, search, venues SQL) и по одному на назначение, а не на тип.
3. Специфика типа - только правила отбора (какие `landingSlugs`/подкатегории/фильтры считаются
   "своими"), дефолтные сортировки/лимиты и преобразование DTO. Общие предикаты и фасеты не
   дублируются.
4. Публичные контракты (`PublicCatalogDto`, `PublicCatalogListItemDto`, `PublicVenueDto`, ...)
   не меняются: типы лежат в `apps/backend/src/types/public.ts` и `@daibilet/contracts`.
5. `shared/filters.ts` - единственное место для `matchesCatalogQuery` и
   `buildConditionalCatalogFacets`: типы вызывают их с конфигом, а не копируют.

## 4. Синхронизация с full-read ledger (#186)

Ledger `apps/backend/src/catalog-full-read-guard.test.ts` считает вызовы
`getPublicCatalogSessions|getPublicCatalogSessionsSoft|publicCatalogSessions|loadPublicCatalogRows(`
по каждому не-тестовому файлу в `apps/backend/src` и сейчас фиксирует: `dto.js` 17,
`public-catalog.dto.ts` 3, `public-city.dto.ts` 4, `public-venue-read.js` 4 (итого 28). Правила
синхронизации:

1. Чистый перенос кода без изменения числа вызовов (например, перенос `matchesCatalogQuery`
   в `shared/filters.ts`) **не меняет ledger**: функции без вызовов полного каталога туда не
   попадают, счётчики остаются на файлах-владельцах.
2. Если вместе с функцией переносится вызов полного каталога, ledger правится **в том же PR**:
   счётчик у старого файла уменьшается, у нового - появляется с явным `reason`. Это не
   "расширение" ledger (сумма та же), но требует пометки в описании PR.
3. Замена вызова полного каталога на подготовленный индекс/проекцию (цель PR-D..PR-G)
   **уменьшает** сумму. Ledger обновляется вниз в том же PR; тест на устаревшие записи
   (`ledger entries stay in sync`) не даст оставить нулевой счётчик.
4. Ни один PR декомпозиции не добавляет новый файл с вызовами полного каталога. Если для
   нового типа нужен полный каталог - это сигнал, что граница проведена неверно.

## 5. Как остаётся `dto.js`

`dto.js` не удаляется и не переписывается целиком. Он остаётся **совместимым фасадом**: пока
внешние модули (`server-entry.ts`, `dto.js`-консьюмеры, скрипты) импортируют из него функции,
`dto.js` реэкспортирует их из новых модулей (или тонко оборачивает). Критерий удаления
реэкспорта - ни одного импорта из `dto.js` в коде (проверяется `git grep` в PR).

## 6. Порядок миграции (каждый шаг - отдельный PR)

| Шаг | Что делается | Ledger | Проверка |
|---|---|---|---|
| 0 | `shared/`: перенос `indexes`/`pagination`/`normalization`/`filters` без изменения вызовов | без изменений | typecheck, `backend:test:ts`, parity DTO-хешей |
| 1 | Places: `venues.dto` (PR-F) на подготовленной проекции; `public-venue-read.js` 4 -> меньше | вниз | parity городов 7/7, RSS/latency |
| 2 | Events: `concerts/theatre/shows/festivals/exhibitions/excursions/entertainment` - правила и преобразования DTO; общий движок в `shared/filters.ts` | без роста | DTO-хеши по каждому лендингу/категории |
| 3 | `active-leisure` конфиг, `family` проекция | без роста | фасеты `catalogLists` не меняются |
| 4 | `places/museums.dto`, `places/theatres.dto`, `admission` внутри Places | без роста | Places-паритет, `public-venue.dto.ts` |
| 5 | `events.dto.ts` (национальная Афиша) и CityFirst-проекции: `public-catalog.dto.ts` 3 -> меньше | вниз | городские списки без полного чтения, ledger-тест зелёный |
| 6 | Снятие реэкспортов из `dto.js` по мере обнуления импортов | вниз | `git grep` по импортам, полный backend-набор |

## 7. Риски и антипаттерны

- **Возврат городского read-model эксперимента #104 запрещён**: он не был принят (глобальный
  Events p95 26.5 -> 73 ms, нет cgroup-доказательств). Из него берём только цели: city-only
  кэш как тест-ассерт, отсутствие регрессии глобальной Афиши, cgroup-замеры.
- **HTTP-счётчик не равен памяти.** Сокращение числа запросов не доказывает сокращение RSS/PSS:
  каждый шаг принимается по замерам памяти (RSS/PSS, cgroup working set, heapUsed) и latency.
- **Двойной словарь типов.** Слаги таксономии (`performances`) и имена файлов (`theatre.dto`)
  расходятся; соответствие фиксируется один раз в `shared/normalization.ts` или конфиге типов,
  чтобы не появилось двух правд.
- **Дублирование `LANDING_LABELS`** в `catalog-taxonomy.ts` и `LANDING_RULES` в
  `landing-rules.ts`: источник истины - `landing-rules.ts`; тип-модули ссылаются на правила по
  slug.
- **Расползание SQL.** Один запрос на назначение, не на тип: search, hydrate, date-range, venues.
- **Массовый перенос без parity.** Один модуль за PR; до/после - семантический хеш выдачи на
  наборе запросов (города, лендинги, категории, sort, пагинация) и одинаковый набор полей.

## 8. Ограничения этого этапа

- Production, URL, SEO-флаги, таймеры и публичные контракты не меняются.
- Код не переносится до утверждения этой карты владельцем.
- После утверждения первым идёт шаг 0 (`shared/`) - он не меняет поведение и не трогает ledger.
