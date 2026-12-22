# Раздел «Идеи»: аудит лендингов и редакционных подборок (22.12.2026)

**Статус:** аудит и архитектурная спецификация. Код и production не менялись.
**База:** ветка `cline/15b32`, SHA `1cac367c0` (родитель `1dd60e2e6`, PR #184 в `feat/next-monorepo`).
**Метод:** чтение исходников + фактические HTTPS-обходы production `https://daibilet.ru` (22.12.2026).
**Приложение:** полный реестр проверенных URL - [ideas-section-url-inventory-2026-12-22.csv](./ideas-section-url-inventory-2026-12-22.csv) (270 строк).

> Все выводы об индексации сделаны по фактическому HTML (`<meta name="robots">`,
> `<link rel="canonical">`), а не по полям БД. База хранит намерение, рендер решает по факту.

## 1. Методика и границы проверки

### 1.1 Что опрашивалось

| Источник | Результат на 22.12.2026 |
|---|---|
| `https://daibilet.ru/sitemap.xml` | HTTP 200, 7 чанков: `static`, `events`, `cities`, `venues`, `landings`, `landings-v2`, `blog` |
| `/sitemaps/landings.xml` | HTTP 200, 82 URL |
| `/sitemaps/landings-v2.xml` | HTTP 200 (`X-Cache-Status: HIT`), 75 URL |
| `/sitemaps/static.xml` | HTTP 200, 52 URL (из них `/podborki`, 4 городских хаба подборок, 33 intent-URL) |
| `/api/public/landings-catalog` | 26 национальных лендингов с counts; `?city=moscow` - 22, `?city=sankt-peterburg` - 23 |
| `/api/public/landings/river-cruises` | DTO: `landing`, `sessions`, `relatedLandings`, `blocks`, `stats` |
| `/api/public/events` | 4 108 событий; `?landing=concerts-genre` - 1 701; `?date=weekend` - 1 955 |
| `/api/public/venues` | 4 752 площадки |
| Прямой обход URL | 277 запросов (270 уникальных путей): `fetch` с `redirect: manual`, извлечение `<title>`, robots, canonical, `<h1>`, числа якорных ссылок `/events/*`, счётчиков «Найдено N» |

Итог обхода 270 уникальных URL: **214** отдают 200 + `index, follow`, **49** - 200 + `noindex`,
**7** - 3xx, **7** - 404.

### 1.2 Что проверено дважды (правило «проверяй ключ, а не результат»)

- Конфликт `sitemap` ↔ `noindex` перепроверен повторным запросом с `Cache-Control: no-cache`
  и отдельным grep по XML sitemap: 6 URL подтверждены (раздел 4).
- Пустая выдача `intent × city` подтверждена двумя независимыми способами: счётчик в SSR HTML
  («Найдено 0 …», «по этим фильтрам событий нет») и прямой вызов `/api/public/events`
  с тем же параметром `city`.
- Ключ города проверен на 17 вариантах написания (`moscow`, `moskva`, `Москва`,
  `saint-petersburg`, `sankt-peterburg`, `spb`, `nizhny-novgorod`, `nizhniy-novgorod`,
  `Нижний Новгород`, …) - см. 4.1.

### 1.3 Ограничения

- **Нет доступа к production-БД.** Состояние `Landing`/`LandingTheme`/`LandingContentBlock`
  оценивалось через публичный API и HTML, не через SQL.
- **Нет доступа к Search Console и Яндекс.Вебмастеру.** Единственные исторические цифры спроса -
  baseline GSC от 29.09.2026 (`docs/seo/gsc-pages-2026-09-29.csv`, 72 дня, до Wave 1).
  Это нижняя оценка исторического спроса на URL, а не текущее состояние.
- **PR #197 в этой копии не подтверждён**: карта таксономии DTO Decomposition v2 лежит в
  невыделенной ветке `docs/dto-decomposition-taxonomy-map-20261222`
  (`docs/reports/2026/dto-decomposition-taxonomy-map-2026-12-22.md`, коммиты `2b03fdba0`, `f8d0ab8b9`).
- **«Стандарт Encyclopedia v3.0» для Places в репозитории не найден.** Действующий канон мест:
  `docs/domain-url-canon-2026-11-16.md`, `docs/city-region-place-url-canon-2026-11-16.md`,
  `docs/catalog-location-venue-canon.md`, `docs/places-taxonomy-cline-handoff-2026-10.md`.
- **Параллельные ветки уже чинят часть дефектов** (раздел 13). Их не дублируем.

## 2. Что реально существует в коде

В репозитории одновременно живут четыре механизма выдачи «идей», и они не связаны
общим контрактом.

### 2.1 Legacy-лендинги на правилах (основной массив)

- Правила матчинга: `apps/backend/src/landing-rules.ts` - **29 правил** `LANDING_RULES`
  (`river-cruises`, `river-party`, `bridges-night`, `new-year`, `moscow-dinner-boat`,
  `moscow-city-day`, `salute-9-may`, `bus-tours`, `standup`, `planetarium`, `spb-yards`,
  `family-kids`, `concerts-genre`, `moscow-museums`, `walking-tours`, `country-tours`,
  `exhibitions`, `unusual-theatres`, `excursions`, `rooftops`, `active-sport`, `quest-tours`,
  `show-programs`, `self-development`, `intimate-concerts`, `improv-tribute`, `graduation`,
  `international-womens-day`, `maslenitsa`).
- URL-пути и канон: `apps/web/src/lib/landing-routes.ts` - 23 «категорийных» пути
  (`/{categoryPath}` и `/{categoryPath}/{city}`) + 6 city-scoped (`/{city}/{topic}`).
- Рендер: `apps/web/app/[segment]/page.tsx` + `[segment]/[segment2]/page.tsx` →
  `apps/web/src/server/landing-route-page.tsx` → `LandingPageView`.
  Данные: `fetchLandingPageDto` → `/api/public/landings/{slug}`.
- Индексация: `apps/web/src/lib/landing-indexability.ts` (порог `MIN_LISTING_OFFERS_FOR_INDEX`,
  сезонный noindex `shouldNoindexSeasonalLanding`).
- Редакционные тексты: `apps/web/src/data/seo-listing-texts.ts` (474 строки),
  `seo-listing-editorials-batch-2026-11.ts` (814 строк), `landing-content-packs.ts` (905 строк).

### 2.2 Тематические мультилендинги v2 (новый движок)

- Только **три** темы: `PreviewTheme = 'new-year' | 'concerts-genre' | 'family-kids'`
  (`apps/web/app/new-year-ux-preview/preview-format.ts`).
- Данные: `preview-data.ts` - тянет `/api/public/events?landing=<theme>&limit=200&offset=N`
  постранично, группирует сессии, считает фасеты, фильтрует локально.
- Рендер: `ThematicLandingPage` / `NewYearLandingPage` → `NewYearUxPreview` (клиентский
  компонент `preview.client.tsx`, 93 КБ).
- Формат выдачи - **компактная таблица** «Дата и время | Мероприятие | Площадка | Цена |
  Наличие мест» и строка «Найдено N концертов (показано 30)». Это ровно тот формат, который
  требуется в целевом разделе, - его и надо переиспользовать.
- Sitemap: `apps/web/src/lib/thematic-landing-sitemap-provider.ts` +
  `new-year-landing-sitemap-provider.ts` → `buildLandingSitemapV2Paths` → чанк `landings-v2`.
- География: `preview-geo.ts` (Зеленоград → Москва, Пушкин → СПб, Анадырь/Салехард -
  региональные группы), `resolveLandingRegionName`, `data/geo/city-routing.ru.json`,
  `data/geo/region-hubs.ru.json`.

### 2.3 Intent-подборки `/podborki/{intent}[/{city}]`

- 5 интентов: `besplatno`, `na-vyhodnye`, `segodnya-vecherom`, `do-2000`, `skoro`
  (`apps/web/src/lib/catalog-intent-routes.ts`), синоним `na-vyhodnyh` → 301 на `na-vyhodnye`.
- Рендер: `apps/web/app/podborki/[intent]/page.tsx`, `[intent]/[city]/page.tsx` →
  `IntentCollectionView`. Данные: `getCachedCatalog(parseCatalogPageQuery(...))` →
  `/api/public/events?date=…&sort=…&city=…`.
- Индексация: `evaluateListingIndexability` + `stablePilotIndex`/`hasSeoSkeleton` для пилотных
  городов (`PODBORKI_SEO_PILOT_CITY_SLUGS = kaliningrad, saint-petersburg, nizhny-novgorod, perm`).

### 2.4 Городской индекс подборок

- `/podborki` - хаб (26 карточек лендингов, блоки «По типу событий / Для кого / Сезонное»,
  `podborki-categories.ts`, `podborki-moods.ts`, `podborki-bento.ts`).
- `/podborki/c/{city}` - marker-CHPU, только для 4 meta-pilot (`moscow` добавляется, но
  `isPodborkiSeoPilotCitySlug('moscow') === false` → `noindex, follow`).
- `/podborki?city=` - soft-вариант: 301 на city-scoped для пилотов, `noindex` для остальных.

### 2.5 Редакционных подборок как формата нет

«Редакционное» сегодня размазано по четырём местам, и ни одно не является подборкой объектов
каталога с фиксированным составом и порядком:

- тексты листингов (`seo-listing-texts.ts`, `seo-listing-editorials-batch-2026-11.ts`) - это
  SEO-блоки под URL, а не подборки;
- `LandingContentBlock` (`STORY`, `HIGHLIGHTS`, `ITINERARY`, `FAQ`, …) - блоки лендинга,
  привязаны к правилу, а не к списку объектов;
- блог-статьи (`/blog/{slug}`) - текст со ссылками, но без структуры коллекции;
- My Day (`MyDayEditorialRoute` + `MyDayEditorialRouteStop`) - **готовый прецедент**
  «упорядоченного списка ссылок на объекты каталога»: `sourceType` + `sourceId`, `position`,
  `note`, `status`, `publishedAt`, `lastVerified`-полей пока нет.

## 3. Реестр: legacy-лендинги (движок правил)

### 3.1 Национальные и city-scoped URL (29 правил = 23 + 6)

Проверено 22.12.2026. «Карточек» - число уникальных ссылок `/events/*` в SSR HTML
(у v2-движка ссылок в таблице нет - это отдельный дефект D6).

| URL | HTTP | Robots | Sitemap-чанк | Карточек | H1 (сокр.) |
|---|---|---|---|---|---|
| `/rechnye-progulki` | 200 | index | landings | 37 | Речные прогулки по России сегодня, 22 декабря… |
| `/avtobusnye-ekskursii` | 200 | index | landings | 48 | Обзорные автобусные экскурсии по России… |
| `/vecherinki-na-teplohode` | 200 | index | landings | 8 | Вечеринки и дискотеки на теплоходе… |
| `/stendap-i-yumor` | 200 | index | landings | 45 | Стендап и юмор сегодня… |
| `/detyam-i-semyam` | 200 | index | landings-v2 | 0 | Куда сходить с детьми в России… |
| `/kontserty` | 200 | index | landings-v2 | 0 | Концерты в России… |
| `/aktivnyj-otdyh` | 200 | noindex | landings | 4 | Активный отдых и автоспорт… |
| `/kvest-ekskursii` | 200 | index | landings | 46 | Квест-экскурсии… |
| `/shou-programmy` | 200 | index | landings | 46 | Шоу-программы… |
| `/samorazvitie` | 200 | index | landings | 48 | Саморазвитие и лекции… |
| `/kvartirniki` | 200 | index | landings | 45 | Квартирники и камерные вечера… |
| `/improv-i-tribyut` | 200 | index | landings | 46 | Импровизация и трибьют-шоу… |
| `/peshie-ekskursii` | 200 | index | landings | 46 | Пешие экскурсии… |
| `/zagorodnye-ekskursii` | 200 | index | - | 21 | Загородные экскурсии (СПб-онли, нац. URL вне sitemap) |
| `/vystavki-i-muzei` | 200 | index | landings | 48 | Выставки и музеи… |
| `/neobychnye-teatry` | 200 | index | landings | 45 | Необычные театры… |
| `/ekskursii` | 200 | index | landings | 48 | Экскурсии… |
| `/progulki-po-krysham` | 200 | index | landings | 8 | Смотровые площадки и крыши… |
| `/novyj-god` | 200 | index | landings-v2 | 0 | Новый год 2027 в России… |
| `/salut-9-maya` | 200 | noindex | - | 0 | Салют 9 мая… (вне сезона) |
| `/vypusknye` | 200 | noindex | landings | 1 | Выпускные, июнь… (конфликт sitemap↔noindex) |
| `/8-marta` | 200 | noindex | - | 0 | 8 Марта, 1-8 марта… (вне сезона) |
| `/maslenica` | 200 | noindex | - | 0 | Масленица, 16-22 февраля… (вне сезона) |
| `/saint-petersburg/night-bridges` | 200 | index | landings | 4 | Разводные мосты в Санкт-Петербурге… |
| `/saint-petersburg/spb-yards` | 200 | index | landings | 9 | Дворы, парадные и коммуналки… |
| `/moscow/dinner-boat` | 200 | index | landings | 8 | Ужин на теплоходе по Москве-реке… |
| `/moscow/moscow-museums` | 200 | index | landings | 46 | Музеи и выставки в Москве… |
| `/moscow/den-goroda` | 200 | noindex | - | 0 | День города в Москве, 4 сентября… (вне сезона) |
| `/saint-petersburg/planetarium` | 200 | index | landings | 21 | Планетарий 1 в Санкт-Петербурге… |

### 3.2 Городские варианты legacy-лендингов

- В `landings.xml` - 82 URL: **16** национальных + **61** городской вариант + **5** city-scoped
  (`saint-petersburg/night-bridges`, `saint-petersburg/spb-yards`, `saint-petersburg/planetarium`,
  `moscow/dinner-boat`, `moscow/moscow-museums`).
- Крупнейшие городские группы: `stendap-i-yumor` 7 городов, `vystavki-i-muzei` 6,
  `shou-programmy` 6, `improv-i-tribyut` 6, `neobychnye-teatry` 6, `ekskursii` 5,
  `avtobusnye-ekskursii` 4. Полный список - в приложении CSV (`sitemap_chunk=landings`).
- Формируется в `buildLandingsSitemapEntries` по `PRIORITY_LISTING_CITY_SLUGS` + `PODBORKI_SEO_PILOT_CITY_SLUGS`
  (`moscow, saint-petersburg, kazan, ekaterinburg` + `kaliningrad, nizhny-novgorod, perm`).
- Городские варианты вне этого списка отдают 200 + `noindex, follow` (проверено:
  `/stendap-i-yumor/ufa`, `/vystavki-i-muzei/novosibirsk`, `/ekskursii/novosibirsk`,
  `/rechnye-progulki/kazan`, `/rechnye-progulki/kaliningrad`, `/detyam-i-semyam/novosibirsk`).
- `/zagorodnye-ekskursii/moscow` - **404** (город не в `LANDING_ALLOWED_CITY_SLUGS`), корректно.
- `/saint-petersburg/den-goroda` - **404** (у `moscow-city-day` единственный город - Москва), корректно.

### 3.3 Исторические URL, потерявшие индексацию (риск)

Из baseline GSC 29.09.2026 (показы за 72 дня) - URL, которые сегодня отдают `noindex`:

| URL | Показы GSC (72 дн.) | Сегодня | Комментарий |
|---|---:|---|---|
| `/rechnye-progulki/novosibirsk` | 121 | 200 noindex, 0 карточек | самый весомый исторический URL вне sitemap |
| `/rechnye-progulki/tver` | 36 | 200 noindex, 0 карточек | |
| `/rechnye-progulki/rostov-on-don` | 36 | 200 noindex, 2 карточки | |
| `/rechnye-progulki/volgograd` | 17 | 200 noindex, 0 карточек | |
| `/rechnye-progulki/samara` | 13 | 200 noindex, 0 карточек | |
| `/rechnye-progulki/nizhny-novgorod` | 14 | 200 noindex, 0 карточек | |
| `/landings/river-cruises/novosibirsk` | 14 | 301 → `/rechnye-progulki/novosibirsk` | редирект есть, цель noindex |
| `/novyj-god/rostov-on-don` | 6 | 200 noindex | |
| `/kontserty/habarovsk` | 15 | 200 noindex | |

Вывод: вода в Новосибирске/Твери/Ростове - нулевое предложение, порог 6 не пройден,
`noindex` по коду корректен. Но исторический спрос существовал; решение «оставить noindex или
дать сезонный/низкопороговый режим» - продуктовое (раздел 8.2, P2).

## 4. Реестр: тематические мультилендинги v2

75 URL в `landings-v2.xml`, три семейства (все 75 проверены поштучно):

| Семейство | Всего URL | Нац. | Города/регионы | Индексируемых (по факту) |
|---|---:|---:|---:|---:|
| `/novyj-god` | 20 | 1 | 17 городов + 2 региона | 19 (Москва - noindex) |
| `/kontserty` | 42 | 1 | 33 города + 8 регионов | 41 (Москва - noindex) |
| `/detyam-i-semyam` | 13 | 1 | 12 городов | 12 (Москва - noindex) |

**Дефект D2 (P0): 3 URL из `landings-v2.xml` отдают `noindex, follow`:**
`/novyj-god/moscow`, `/kontserty/moscow`, `/detyam-i-semyam/moscow`.
Причина расхождения: sitemap-провайдер считает `offers` по `facet.count`
(`thematic-landing-sitemap-provider.ts`), а `generateMetadata` - по `resolved.data.total`
(`landing-route-page.tsx`); это разные контуры подсчёта. `assertSitemapNoindexInvariant`
проверяет только события (`isEventsCatalogSitemapEligibleUrl`), лендинги не валидирует.

**Дефект D3 (P0, уже есть ветка-фикс): пустой SSR-снапшот.**
На 22.12.2026 `/kontserty/moscow`, `/novyj-god/moscow`, `/detyam-i-semyam/moscow` отдают
в HTML «0 концертов», «0 городов с событиями», «Найдено 0 концертов (показано 0)»,
«Под фильтры ничего не подошло» - при том, что национальные страницы тех же тем дают
«Найдено 1663 концерта», а `/kontserty/kazan` - «16 концертов».
Симптом совпадает с ветками `fix/thematic-empty-snapshot-isr-20261222`
(`b70c6de05`, `a5c9f0e87`) и `fix/thematic-hero-city-chip-spb-20261222`. Аудит это
подтверждает; исправление берём из ветки, вторым кодом не дублируем.

**Дефект D6 (P1): в SSR-таблице v2 нет ссылок на EventPage.**
В HTML `/kontserty` - 49 якорей, ни одного на `/events/*`; строки таблицы «Дата и время |
Мероприятие | Площадка | Цена | Наличие мест» не являются ссылками. У legacy-лендингов
и у intent-страниц якоря `/events/{slug}` в SSR есть (37-48 на страницу).
Следствие: v2-лендинги не передают вес на карточки и не дают роботу обходного пути.

**Дефект D7 (P1): падежи в шаблонах метаданных.**

| URL | Фактический Title/H1 | Нужно |
|---|---|---|
| `/rechnye-progulki/novosibirsk` | «Речные прогулки по **Новосибирске**» | «по Новосибирску» |
| `/rechnye-progulki/rostov-on-don` | «по **Ростове-на-Дону**» | «по Ростову-на-Дону» |
| `/rechnye-progulki/volgograd` | «по **Волгограде**» | «по Волгограду» |
| `/rechnye-progulki/nizhny-novgorod` | «по **Нижнем Новгороде**» | «по Нижнему Новгороду» |
| `/rechnye-progulki/krasnoyarsk` | «по **Красноярске**» | «по Красноярску» |
| `/rechnye-progulki/yaroslavl` | «по **Ярославле**» | «по Ярославлю» |
| `/avtobusnye-ekskursii/ekaterinburg` | «по **Екатеринбурге**» | «по Екатеринбургу» |
| `/avtobusnye-ekskursii/saint-petersburg` | «по **Санкт-Петербурге**» | «по Санкт-Петербургу» |
| `/avtobusnye-ekskursii/nizhny-novgorod` | «по **Нижнем Новгороде**» | «по Нижнему Новгороду» |
| `/kontserty/vladivostok` | «Концерты **в Владивостоке**» | «во Владивостоке» |

Источник: `buildCategoryCityListingMeta` / `resolveLandingSeo` используют предложный падеж
(`prepositional`) там, где после «по» нужен дательный, и не знают правила «в/во».

## 5. Реестр: intent-подборки `/podborki/{intent}[/{city}]`

В `static.xml` - 33 intent-URL: 5 национальных + 28 городских
(`saint-petersburg`, `kaliningrad`, `nizhny-novgorod`, `perm` по 5; `kazan`, `ekaterinburg` по 4).

| Intent | Нац. URL | Robots (нац.) | Выдача (нац.) | Города в sitemap | Пустые среди них |
|---|---|---|---|---|---|
| `besplatno` | 200 | index, follow | 12 карточек | spb, kaliningrad, nn, perm | spb, nn, perm |
| `na-vyhodnye` | 200 | index, follow | «1 437 событий · показано 50» | spb, kazan, ekb, kaliningrad, nn, perm | spb, nn |
| `segodnya-vecherom` | 200 | index, follow | «3 298 событий» | spb, kazan, ekb, kaliningrad, nn, perm | spb, nn |
| `do-2000` | 200 | index, follow | 1 карточка | spb, kazan, ekb, kaliningrad, nn, perm | spb, nn |
| `skoro` | 200 | index, follow | «Найдено» | spb, kazan, ekb, kaliningrad, nn, perm | spb, nn |

**Дефект D1 (P0): 11 индексируемых пустых страниц** (все в sitemap, `index, follow`):
`/podborki/{besplatno,na-vyhodnye,segodnya-vecherom,do-2000,skoro}/{saint-petersburg,nizhny-novgorod}`
+ `/podborki/besplatno/perm`. На страницах - «0 событий» и «Сейчас по этим фильтрам событий нет».

Причина - **несовпадение ключа города**, а не отсутствие событий:

| Значение `city` в `/api/public/events` | `total` |
|---|---:|
| `moskva` / `Москва` | 1 158 |
| `moscow` | 0 |
| `sankt-peterburg` / `Санкт-Петербург` | 1 115 |
| `saint-petersburg` | 0 |
| `Нижний Новгород` | 82 |
| `nizhny-novgorod`, `nizhniy-novgorod` | 0 |
| `kazan` / `Казань` | 77 |
| `kaliningrad` | 49 |
| `perm` | 33 |
| `ekaterinburg` | 102 |

`/podborki/[intent]/[city]` передаёт в каталог SEO-слаг пути как есть. В
`apps/web/app/[segment]/events/page.tsx` этот же разрыв уже закрыт: там берут
`loaded.payload.city.slug` из DTO города и комментируют «The API's public event filter expects
its stored destination slug (e.g. `moskva`)». В intent-страницах нормализации нет.
Побочно: `/podborki/c/saint-petersburg` тоже прокидывает `catalogCity: 'saint-petersburg'`.

**Дефект D5 (P1): intent-страницы фактически сироты.** Во всём сайте только **2** HTML-якоря
на intent-URL (оба - в футерном блоке «Популярные направления»:
`/podborki/besplatno/moscow`, `/podborki/na-vyhodnye/saint-petersburg`). Ни `/podborki`,
ни `/events`, ни городские хабы, ни v2-лендинги на 33 URL из sitemap не ссылаются.
`catalog-links.ts` (`buildCatalogPresetHref`) в рендере не используется.

**Дефект D4 (P0 для «На выходных»): смысл `date=weekend` не совпадает с ожиданием.**
`matchesCatalogPresetDate` (`apps/backend/src/public-catalog-date-filter.ts`) трактует
`weekend` как «сеанс приходится на субботу или воскресенье **в любой будущей дате**», без
ограничения горизонта. Плюс intent-пресет сортирует `sort=popular`. Фактический результат
`/podborki/na-vyhodnye` на 22.12.2026: первая карточка - «10 апр», вторая - «23 апр».
Это не «ближайшие выходные». Подробная спецификация - раздел 10.

## 6. Прочие проверенные страницы

| URL | HTTP | Robots | Класс |
|---|---|---|---|
| `/podborki` | 200 | index, follow | хаб подборок (26 карточек) |
| `/podborki/c/kaliningrad`, `/c/saint-petersburg`, `/c/nizhny-novgorod`, `/c/perm` | 200 | index, follow | city-хаб подборок (SEO pilot) |
| `/podborki/c/moscow` | 200 | noindex, follow | meta-pilot, не SEO-pilot; ссылка есть из `/cities/moscow` |
| `/podborki?city=moscow` | 301 | - | → `/podborki/c/moscow` |
| `/podborki/na-vyhodnyh` | 301 | - | алиас → `/podborki/na-vyhodnye` |
| `/landings/river-cruises`, `/landings/river-cruises/moscow`, `/landings/river-cruises/novosibirsk` | 301 | - | legacy-префикс |
| `/river-cruises` | 308 | - | слаг-алиас |
| `/river-walks`, `/razvodnye-mosty`, `/mosty`, `/koncerty`, `/teatry` | 404 | noindex | старые/несуществующие адреса |
| `/new-year-ux-preview`, `/new-year-hero-preview`, `/afisha2`, `/home2`, `/places2`, `/cities2`, `/blog2`, `/perm2`, `/preview-cards`, `/notfound` | 200 | noindex, nofollow | превью/легаси-дизайны, вне sitemap |
| `/events2` | 404 | noindex | |
| `/events?date=weekend`, `/events?date=evening` | 200 | index, follow | каталог с пресетом, canonical `/events` |
| `/cities/saint-petersburg` | 301 | - | → `/cities/sankt-peterburg` |
| `/moscow`, `/saint-petersburg` | 404 | noindex | канон города - `/cities/{slug}` |
| `/places`, `/places/institution`, `/places/c/moscow` | 200 | index, canonical `/moscow/places` | Places-навигация для подборок мест |
| `/my-day` | 200 | noindex, nofollow | персональный планировщик |
| `/zagorodnye-ekskursii/moscow`, `/saint-petersburg/den-goroda` | 404 | noindex | корректный отказ |

Городские хабы (`/cities/moscow`, `/cities/sankt-peterburg`) ссылаются на тематические лендинги
напрямую: `/novyj-god/moscow`, `/kontserty/moscow`, `/detyam-i-semyam/moscow`,
`/podborki/besplatno/moscow`, `/podborki/na-vyhodnye/saint-petersburg` (в том числе с московского
хаба на петербургский intent). Три из этих целей сегодня `noindex` (D2/D3).

## 7. Классификация, дубли и устаревшие страницы

### 7.1 Типы поверхностей

| Тип | Кол-во URL | Источник данных | Генерация | Где код |
|---|---:|---|---|---|
| A. Legacy-лендинги на правилах | 82 в sitemap (+ серые городские) | Events (правила `LANDING_RULES`) | SSR/ISR 3600 + DTO `/api/public/landings/{slug}` | `landing-route-page.tsx` |
| B. v2-мультилендинги | 75 в sitemap | Events (`?landing=`) + локальная группировка | SSR/ISR 3600 + динамический sitemap-провайдер | `thematic-landing-page.tsx` |
| C. Intent-подборки | 33 в sitemap (+ серые города) | Events (`/api/public/events` пресеты) | SSR/ISR 300 | `podborki/[intent]` |
| D. Городской индекс подборок | 1 хаб + 4 city + `?city=` | каталог лендингов (`/api/public/landings-catalog`) | SSR/ISR 600 | `podborki-catalog-surface.tsx` |
| E. Редакционные подборки | **0** | - | - | нет модели |
| F. Служебные/превью | ~14 | - | noindex | `*/preview*`, `*2` |

### 7.2 Дубли и пересечения

| Что с чем | Оценка | Рекомендация |
|---|---|---|
| `/podborki/na-vyhodnye` (C) и `/events?date=weekend` (каталог) | Пересечение по смыслу, но разные типы (посадочная vs фильтр) | Оставить оба; канон каталога - `/events`, intent - посадочная с окном выходных |
| `/podborki/segodnya-vecherom` и `/events?date=evening` | То же | Оставить оба |
| `/podborki/besplatno` и `/podborki/do-2000` (0 ₽ ⊂ ≤2000 ₽) | Частичное пересечение выдачи | Оставить: разные намерения, разные пороги |
| `/podborki/c/{city}` и `/podborki?city=` | Один контент, два URL | Уже: 301 + noindex soft для не-пилотов. Не менять |
| `/places/c/{city}` и `/{city}/places` | Дубль | Уже: canonical `/moscow/places`. Не менять |
| `/novyj-god` (v2) и карточка «Отмечаем Новый год» в `/podborki` (26) | Не дубль URL, но разные счётчики (555 в каталоге vs окно 24.12-14.01) | Пометить в UI: счётчик лендинга - по окну сезона |
| `*2`-страницы (`/home2`, `/afisha2`, `/places2`, …) | Легаси-превью, `noindex, nofollow` | Не в sitemap, ссылок нет. Кандидаты на удаление отдельным PR после проверки логов |
| `/new-year-ux-preview`, `/new-year-hero-preview`, `/preview-cards` | Внутренние превью | Оставить до закрытия v2-миграции; позже - убрать из прода |

### 7.3 Устаревшее / полумёртвое

- `apps/public` (legacy Vite) содержит `LandingPage`, `LandingsCatalogPage`, `seasonal-landings.ts`,
  `river-landings.ts` - **не собирается и не деплоится** (AGENTS.md). Его URL-семейство `/landings/…`
  закрыто редиректами в `resolveLegacyLandingRedirect`. Не реанимировать.
- `/zagorodnye-ekskursii` - национальный URL при `LANDING_ALLOWED_CITY_SLUGS = ['saint-petersburg']`;
  страница индексируема (21 карточка), но в sitemap не попадает (условие национального добавления
  требует Москву, СПб и Казань). Решение: либо добавить в sitemap как «СПб и пригороды», либо
  канонизировать на `/zagorodnye-ekskursii/saint-petersburg`. Требует продуктового выбора.
- `active-sport` отсутствует и в каталоге `/api/public/landings-catalog`, и в sitemap, и отдаёт
  `noindex` при 4 карточках. Правило живое, порог не пройден.

## 8. SEO-карта и решения по миграции URL (без переноса адресов)

### 8.1 Принцип

Адреса не меняем. Ни один из 209 индексируемых URL (82 + 75 + 33 + хабы) не получает новый
путь. Работаем с тремя рычагами: (1) корректность контента и выдачи, (2) согласованность
robots ↔ sitemap ↔ canonical, (3) перелинковка. 301 - только там, где адрес уже мёртв
(3xx-слой) или где страница структурно не может существовать (404).

### 8.2 Таблица решений по семействам

| Семейство / URL | Действие | Обоснование |
|---|---|---|
| A. 82 URL `landings.xml` (кроме 3 конфликтных) | Оставить без изменений | 200, self-canonical, `index, follow`, карточки в SSR |
| `/aktivnyj-otdyh`, `/vypusknye`, `/improv-i-tribyut/ekaterinburg` | Синхронизировать sitemap ↔ robots (убрать из sitemap или поднять порог) | Конфликт D2; менять robots без оснований нельзя |
| B. `landings-v2` 75 URL, кроме Москвы | Оставить | География и редакционные тексты уже в проде |
| `/novyj-god/moscow`, `/kontserty/moscow`, `/detyam-i-semyam/moscow` | Починить выдачу (D3) → тогда robots станет `index`; до фикса - не отдавать в sitemap | Сейчас пустая SSR-выдача + noindex при наличии в sitemap |
| C. 33 intent-URL, кроме 11 пустых | Оставить, добавить перелинковку (D5) | Сироты в sitemap |
| 11 пустых intent×city (D1) | Либо починить ключ города, либо снять `index` и убрать из sitemap до фикса | Не отдавать `index` на «0 событий» |
| `/podborki/na-vyhodnye` + города | Оставить URL, поменять семантику окна (раздел 10) | Историю URL сохраняем, спрос на «выходные» высокий |
| `/podborki/c/{city}` (4 pilot) | Оставить | 200, index, self-canonical |
| `/podborki/c/moscow`, `/podborki?city=*` | Оставить `noindex, follow` | Мало уникального контента, дубль `/podborki` |
| `/landings/*`, `/river-cruises` | Оставить 301/308 | Работают, историчны |
| `/river-walks`, `/razvodnye-mosty`, `/mosty`, `/koncerty`, `/teatry` | Оставить 404 (не 301) | Целевой страницы с релевантной выдачей нет; 301 на общий каталог запрещён (несоответствие) |
| `/rechnye-progulki/{novosibirsk,tver,rostov-on-don,volgograd,samara}` | Отдельное продуктовое решение: оставить `noindex` или дать сезонный режим | Исторический спрос GSC 13-121 показов, сейчас 0 предложений |
| `/zagorodnye-ekskursii` | Решить: sitemap или canonical на `/zagorodnye-ekskursii/saint-petersburg` | Индексируется, но вне sitemap |
| `*2`-страницы и `*preview*` | Оставить `noindex, nofollow`, позже удалить | Не в sitemap, ссылок нет |

### 8.3 Исторические URL с входящими ссылками и трафиком (нижняя оценка, GSC 29.09.2026)

Наибольшие исторические показы среди не-событийных URL (полный список - в CSV-приложении GSC):
`/moscow/dinner-boat` 182, `/kontserty/moscow` 173, `/kontserty/penza` 170,
`/kontserty/krasnodar` 138, `/rechnye-progulki/novosibirsk/` 121, `/kontserty/voronezh` 98,
`/kontserty/ufa` 82, `/kontserty/saratov` 80, `/saint-petersburg/spb-yards` 72.
Из них сегодня `noindex` - только `/rechnye-progulki/novosibirsk` (и `/kontserty/moscow` из-за D3).
Все остальные остаются индексируемыми - массовой потери SEO-ценности при предлагаемой
миграции нет: она не меняет URL и не снимает индексацию с рабочих страниц.

## 9. Сезонная политика (реестр тематик)

### 9.1 Что есть в коде сегодня

`apps/web/src/lib/landing-season.ts` (и зеркало `apps/backend/src/landing-rules.ts`, синхронизация
держится руками) + окна показа сессий `apps/web/src/lib/landing-event-windows.ts`:

| Slug | Окно сезона в `isLandingOffSeason` (Europe/Moscow) | Окно сессий (`landing-event-windows.ts`) |
|---|---|---|
| `new-year` | 15 нояб - 15 янв | 24 дек - 14 янв (перенос через год) |
| `salute-9-may` | апр + 1-15 мая | 9 мая (перенос) |
| `moscow-city-day` | авг - сент | 1-я суббота сентября ±1 день |
| `graduation` (`vypusknye`) | июнь | 1-30 июня |
| `international-womens-day` (`8-marta`) | фев + 1-10 марта | 1-8 марта |
| `maslenitsa` | фев + 1-10 марта | таблица 2026-2030, fallback 24 фев |
| `river-cruises`, `bridges-night`, `river-party`, `moscow-dinner-boat` | 15 апр - 31 окт | - |

Правило noindex: `shouldNoindexSeasonalLanding` - вне сезона **и** 0 будущих продаваемых событий.
То есть «вне сезона, но с билетами» остаётся индексируемым: `/novyj-god` в декабре `index`,
а `/8-marta` и `/maslenica` в декабре - `noindex`.

### 9.2 Чего не хватает

1. Нет **периода предварительной публикации**: `new-year` появляется в `/podborki` с 15 ноября,
   а сезонные сессии начинаются с 24 декабря.
2. Нет **момента снятия с навигации** отдельно от SEO-режима: `filterInSeasonLandings` убирает
   сезонное из `/podborki` жёстко, тогда как лендинг остаётся 200/noindex.
3. Нет единого реестра: окна продублированы в web и backend, даты Масленицы захардкожены до 2030.
4. Нет решения по **повторной активации** и сохранению накопленного URL-веса.

### 9.3 Предлагаемая модель (единый реестр)

Источник: `apps/web/src/lib/seasonal-landings-policy.ts` + экспорт окон для backend
(через общий пакет либо синхронизация тестом, чтобы не держать две правды).
Запись на тематику:

| Поле | Смысл | Пример (`new-year`) |
|---|---|---|
| `slug` | id правила | `new-year` |
| `prePublishFrom` | предпубликация: страница доступна, в sitemap и в «Сезонном», но не в hero | 1 октября |
| `activeFrom` / `activeTo` | активный сезон: hero, приоритет в навигации, максимум ссылок | 15 ноября - 15 января |
| `navigationHideFrom` | снятие из актуальных рекомендаций | 20 января |
| `seoRetention` | `keep-index` / `noindex-when-empty` / `archive` | `keep-index` для тем с накопленным спросом |
| `revalidateAt` | дата перепроверки состава | 1 сентября |
| `reactivationRule` | когда возвращать | автоматически по `prePublishFrom` |

Политика:

- **До сезона:** 200; `index` только если предложений ≥ порога или есть редакционный скелет;
  в sitemap - да, с `prePublishFrom`; ссылки из «Сезонного» и городского хаба, не в hero.
- **В сезоне:** активное продвижение, hero, приоритет в `/podborki`.
- **После сезона:** убрать из навигации и hero в `navigationHideFrom`, но **не удалять** и не
  снимать индексацию автоматически: 200 + скелет; `noindex` только при 0 предложений без скелета.
- **Повторная активация:** автоматически по `prePublishFrom`, состав перепроверяется по `revalidateAt`.

### 9.4 Реестр сезонных тематик с предлагаемыми периодами

| Тематика | Предпубликация | Активный сезон | Снятие с навигации | SEO после сезона |
|---|---|---|---|---|
| Новый год (`novyj-god`, `new-year`) | 1 окт | 15 ноя - 15 янв | 20 янв | keep-index |
| 8 Марта (`8-marta`) | 15 янв | 20 фев - 10 марта | 15 марта | noindex-when-empty |
| Масленица (`maslenica`) | за 5 недель до Пасхи | масленичная неделя ±3 дня | +7 дней | noindex-when-empty |
| День Победы (`salut-9-maya`) | 1 апр | 25 апр - 12 мая | 20 мая | keep-index |
| День города Москвы (`moscow-city-day`, `/moscow/den-goroda`) | 1 авг | 25 авг - 15 сент | 25 сент | keep-index |
| Выпускные (`vypusknye`) | 1 апр | 20 мая - 30 июня | 10 июля | noindex-when-empty |
| Речная навигация (`river-*`, `bridges-night`, `dinner-boat`) | 1 апр | 15 апр - 31 окт | 5 ноя | noindex-when-empty |
| Хэллоуин, День защиты детей, «летние прогулки», «зимние развлечения» | - | - | - | Не заводить правило, пока нет инвентаря; частично покрыто `river-*` и `new-year` |

## 10. Спецификация мультилендинга «На выходных»

### 10.1 Решение по URL

- **Канон остаётся `/podborki/na-vyhodnye`** и городские варианты
  `/podborki/na-vyhodnye/{city}` (города из `PODBORKI_SEO_PILOT_CITY_SLUGS` + Kazan/Ekaterinburg,
  как сейчас в sitemap). Новый `/vyhodnye` не вводим.
- Алиас `/podborki/na-vyhodnyh` остаётся 301 на канон.
- Перенос в `/idei/...` - отдельное решение с 301 и сохранением входящих ссылок, не в этой итерации.

### 10.2 Временные окна (точная логика)

Ось времени - локальный календарь города (`resolveCityTimeZone`, для национальной страницы
Europe/Moscow). «Сейчас» = `now` в этой зоне.

| Окно | Формула | Пример (чт 22.12.2026) |
|---|---|---|
| `current` (эти выходные) | ближайшая суббота `sat`: пн…пт → `today + (6 - dow)`; сб → `today`; вс → `today - 1`. Диапазон `[sat 00:00, sat+1 23:59]` | сб 26.12 - вс 27.12 |
| `next` (следующие) | `[sat + 7, sat + 8]` | сб 02.01 - вс 03.01.2027 |

Правила краёв:

- **Воскресенье вечером**: `current` - ещё сегодня; `next` - через 6 дней. В понедельник 00:00
  `current` перескакивает на следующие выходные.
- **Переход года**: арифметика дат, не строки. 26.12.2026 (сб) → `current` 26-27.12,
  `next` 02-03.01.2027.
- **Переход месяца и високосный февраль** - `new Date(y, m, d + 7)`.
- **Национальная страница**: окна общие, но принадлежность сессии - по локальному времени
  площадки (`isSessionWeekend(startsAt, tz)`), поэтому Владивосток и Калининград считаются
  по своим календарям.
- **Сессия на стыке суток**: попадание в окно - по времени площадки (`session.timeZone ||
  resolveCityTimeZone(city, destination)`).

### 10.3 Как считать (переиспользование, без нового каталога)

- Каталог - существующий `/api/public/events`; параметры `from` и `to` уже поддержаны
  (`matchesCatalogDayRange`, календарный день inclusive, SQL-диапазон `EventSession`).
  Запрос 1: `from=sat&to=sun&sort=time`; запрос 2: `from=sat+7&to=sun+7&sort=time`.
- Город: **обязательна** нормализация ключа к значению API (`moskva`, `sankt-peterburg`,
  `nizhniy-novgorod`) - дефект D1. Без неё городские страницы пустые.
- Доступность билетов: каталог уже отдаёт только сессии с будущими продажами
  (`ACTIVE_SESSION_SQL`); дополнительно исключаем стартовавшие (`startsAt < now`).
- Если понадобится русифицированное «сегодня / завтра» внутри окна - в
  `apps/web/src/lib/datetime.ts` уже есть `isSessionToday`, `isSessionTomorrow`,
  `isSessionWeekend`, `sessionTimeSlotFilter`.

### 10.4 Состав страницы

```
H1: На выходных в Москве: 26-27 декабря
Блок 1 «Эти выходные»       (current, до 30 строк, сортировка по времени старта)
Блок 2 «Следующие выходные» (next, до 30 строк)
Блок 3 «Если планы изменились»: ссылки на /podborki/segodnya-vecherom, /podborki/besplatno,
        /events, соседние лендинги, городской хаб
```

- Формат строки - компактная таблица v2 (Дата и время | Мероприятие | Площадка | Цена |
  Наличие мест), **с `<a href="/events/{slug}">` на названии** (дефект D6).
- Без крупных изображений в каждой строке.
- «Показать ещё» по 30 внутри блока; отдельные индексные страницы пагинации не создаём.

### 10.5 SEO и пустая выдача

- Title: `На выходных в {городе} {даты}: афиша и билеты | Дайбилет`; национальная -
  `Что посмотреть на выходных {даты}: афиша и билеты | Дайбилет`.
- Даты в title/H1 берутся из `current`, формат «26-27 декабря», дефис короткий.
- Canonical - self, дат в URL нет. URL стабилен, даты меняются внутри → вес накапливается.
- Robots: `index`, если суммарно по двум окнам ≥ порога (`MIN_LISTING_OFFERS_FOR_INDEX = 6`)
  или есть редакционный скелет города; иначе `noindex, follow`.
- Sitemap: только страницы, прошедшие **тот же** резолвер индексации, что и metadata
  (единый helper, чтобы не повторить D2).
- Пустая выдача: не 404; текст «На этих выходных в {городе} сеансов нет», ниже - `next`-блок
  (если он непустой) и ссылки на соседние подборки; `noindex`.

### 10.6 Кэш и обязательные тесты

- `revalidate = 300`, ключ кэша включает даты окна, а не только URL, иначе ISR «залипнет» на
  прошлой неделе.
- После деплоя - сброс тегов/прогрев: сейчас страницы отдаются с `X-Cache-Status: HIT`.
- Тесты: вс 23:59 → пн 00:01; 31.12 → 02.01; 28.02 → високосный; Владивосток vs Калининград;
  пустое окно; title/H1 при смене года.

### 10.7 Порядок внедрения

1. PR-1: фикс ключа города (D1).
2. PR-4: окно выходных в intent-странице `na-vyhodnye` (два блока, `from`/`to`, ссылки).
3. PR-5: перелинковка (хаб `/podborki`, городские хабы, футер) на `na-vyhodnye`.

## 11. Целевая архитектура раздела «Идеи»

### 11.1 Инварианты

1. Каталог один: Events (EventPage) и Places (Venue / PDP). Никаких параллельных каталогов.
2. Автоматические лендинги не получают персональную реализацию: один движок правил +
   один движок рендера. Новое семейство (`На выходных`, `Сегодня вечером`, `Бесплатно`) -
   запись в реестре, а не новый каталог.
3. Редакционная подборка не дублирует сущности: только ссылки `sourceType + sourceId` на
   существующие EventPage / Venue / DestinationPdp / MyDay-маршрут.
4. Редакционные подборки не смешиваются с автоматическими: разные модели, разные URL-семейства,
   разный рендер; общая только оболочка раздела и перелинковка.
5. Все существующие URL, canonical и robots сохраняются; раздел добавляет надстройку.

### 11.2 URL-карта раздела

| URL | Тип | Назначение |
|---|---|---|
| `/idei` | хаб раздела | 5 блоков: актуальные лендинги, тематические направления, идеи по городам, редакционные подборки, сезонное |
| `/idei/podborki` | индекс подборок | список опубликованных редакционных коллекций (не путать с `/podborki`) |
| `/idei/{slug}` | редакционная подборка | фиксированный состав, порядок, комментарии, критерий отбора |
| `/podborki`, `/podborki/{intent}[/{city}]`, `/podborki/c/{city}` | автоматические | **не меняются** |
| `/{categoryPath}[/{city}]`, `/{city}/{topic}`, `/novyj-god*`, `/kontserty*`, `/detyam-i-semyam*` | автоматические | **не меняются** |
| `/{city}` | существующий хаб города | получает блок «Идеи» со ссылками на лендинги и подборки |

### 11.3 Модель редакционной подборки (Prisma, предложение)

По образцу `MyDayEditorialRoute` / `MyDayEditorialRouteStop` - ссылки на объекты каталога, а не копии:

```
IdeaCollection
  id, slug @unique
  kind            // TOP_LIST | CITY_GUIDE | SEASONAL | THEMED
  status          // DRAFT | REVIEW | PUBLISHED | ARCHIVED
  citySlug?, regionSlug?
  title, subtitle, intro @db.Text
  selectionCriteria @db.Text        // почему эти объекты и по какому признаку
  heroImageUrl?, imageAlt?
  seoTitle?, seoDescription?, seoH1?
  isIndexable (default false), canonicalMode (CanonicalMode), canonicalUrl?
  authorName?, authorRole?
  sources Json?
  lastVerifiedAt DateTime?
  publishedAt?, createdAt, updatedAt
  items IdeaCollectionItem[]

IdeaCollectionItem
  id, collectionId, position
  sourceType    // EVENT_PAGE | EVENT | VENUE | DESTINATION | MY_DAY_ROUTE
  sourceId
  comment? @db.Text                 // редакционный комментарий к объекту
  isPinned Boolean
  @@unique([collectionId, position])
```

Почему не `Landing` + `LandingContentBlock`: `Landing` - правило каталога с `LandingMatch` и
авто-составом; подборка - ручной упорядоченный список. Объединять их - это и есть та
«старая архитектура подборок», которую решили не модернизировать. Общее, что уже есть:
`SeoEntityType.COLLECTION`, `SeoOverride`, `PublishStatus`, `CanonicalMode`.

### 11.4 Контракты и API

- DTO в `packages/contracts`: `IdeaCollectionSummary`, `IdeaCollectionDetail` (элементы -
  ссылки + публичный минимум: name, slug, city, priceFrom, ближайшая дата). Изменение
  `packages/contracts` - отдельным коммитом на ревью владельцу (зона Codex).
- Ручки: `/api/public/ideas`, `/api/public/ideas/{slug}`; админские - отдельно, с аудитом.
- Кэш: ISR 600 + тег-инвалидация при публикации.

### 11.5 Рендер и SEO

- Серверные компоненты, список-таблица как у v2, **со ссылками** `/events/{slug}` и `/venues/{slug}`.
- JSON-LD: `ItemList` + `BreadcrumbList` (`buildLandingItemListJsonLd`, `buildBreadcrumbListJsonLd`).
- Индексация: тот же порог (≥ 6 «живых» объектов + редакционный скелет), иначе `noindex, follow`.
- Sitemap: чанк `ideas` либо добавление в `static` (решить на PR).
- Мёртвые ссылки: архивированный/404 объект не рендерится и не участвует в пороге;
  «протухшие» подсвечиваются редактору.

### 11.6 Навигация и перелинковка

**Хаб `/idei`:**

1. Актуальные лендинги - то, что в сезоне и/или с максимумом предложений
   (`/novyj-god`, `/kontserty`, `/detyam-i-semyam`, `/rechnye-progulki`, …).
2. Тематические направления - постоянные темы (`/stendap-i-yumor`, `/ekskursii`,
   `/vystavki-i-muzei`, `/neobychnye-teatry`, …).
3. Идеи по городам - города из `CITY_HUB_CONFIG` и SEO-пилотов: лендинги города,
   `/podborki/c/{city}`, редакционные подборки города.
4. Редакционные подборки - `/idei/podborki` и топ-3.
5. Сезонные рекомендации - только в окне `prePublishFrom`…`navigationHideFrom`.

**Рёбра перелинковки (обычные HTML-ссылки):**

| Откуда | Куда |
|---|---|
| `/idei` | лендинги, `/podborki`, `/idei/{collection}`, `/cities/{city}`, `/podborki/c/{city}` |
| `/cities/{city}` | лендинги города (уже есть) + `/idei` + редакционные подборки города |
| `/podborki` | интенты (сейчас 0 ссылок - D5) + `/idei` |
| `/podborki/{intent}[/{city}]` | `/idei`, городской хаб, соседние интенты |
| `/idei/{collection}` | EventPage и Places PDP объектов, городской хаб, My Day, релевантные статьи, другие подборки |
| `/{landing}` | `/idei`, «см. также» подборки по теме |

### 11.7 Что переиспользуем, а не пишем заново

- Компонент таблицы-списка v2 (`preview.client.tsx`) - вынести в общий `CompactEventTable`
  без изменения визуала: «На выходных» и «Идеи» не рисуют свою таблицу.
- `landingCategoryHref`, `normalizeKnownCitySlug`, `cityPathSegment` - единый генератор ссылок.
- `isLandingRouteIndexable` / `evaluateListingIndexability` - единый резолвер индексации.
- `resolveCityTimeZone`, `isSessionWeekend`, `landing-event-windows` - окна и таймзоны.
- `LandingPageView` + `LandingContentBlock` - для редакционных блоков самих лендингов
  (не для подборок).

## 12. План миграции и разбивка на PR

Ни один PR не смешивает автоматические и редакционные подборки. Порядок - по зависимостям.

### P0 - дефекты текущей выдачи (без новых URL)

| PR | Объём | Файлы | Проверка |
|---|---|---|---|
| PR-1 | Нормализация ключа города в intent-страницах и city-хабе: SEO-слаг → API-слаг (`moscow→moskva`, `saint-petersburg→sankt-peterburg`, `nizhny-novgorod→nizhniy-novgorod`), по образцу `[segment]/events/page.tsx` | `apps/web/app/podborki/[intent]/[city]/page.tsx`, `apps/web/src/lib/routes.ts` (`CITY_API_SLUGS_BY_PUBLIC_SLUG`), `apps/web/src/server/podborki-catalog-surface.tsx` | unit-тест на 17 написаний; live: 11 пустых страниц перестают быть пустыми; sitemap-порог пересчитан |
| PR-2 | Единый инвариант «sitemap ⊆ indexable» для лендингов (все 3 чанка): один helper на metadata и sitemap; убрать 6 конфликтных URL | `apps/web/src/lib/sitemap-data.ts`, `thematic-landing-sitemap-provider.ts`, `landing-indexability.ts`, `assertSitemapNoindexInvariant` | тест-инвариант на сгенерированных путях; live-обход 82+75 |
| PR-3 | Принять готовый фикс пустого снапшота (ветка `fix/thematic-empty-snapshot-isr-20261222`) и перепроверить `/kontserty/moscow`, `/novyj-god/moscow`, `/detyam-i-semyam/moscow` | ветка-источник, без нового кода | live: «Найдено N» вместо «0»; robots `index` |
| PR-4 | «На выходных»: окна `current`/`next` по разделу 10, два блока, `from`/`to`, сортировка по времени, пустое состояние, даты в title/H1 | `apps/web/app/podborki/[intent]/page.tsx`, `[intent]/[city]/page.tsx`, `apps/web/src/lib/catalog-intent-routes.ts`, новый `apps/web/src/lib/weekend-window.ts` | тесты границ (вс 23:59, 31.12, 28.02, таймзоны); live: первая карточка - ближайшие выходные |
| PR-5 | Перелинковка: `/podborki` → интенты, городские хабы → интенты города, футер/хаб → `/podborki/na-vyhodnye` | `PodborkiInteractive.client.tsx`, `PodborkiCatalogSsrFallback.tsx`, `city-hub-config.ts`, `SiteFooter.tsx`, `seo-internal-links.ts` | SSR-якоря; тест «интент-страница достижима за ≤ 2 клика» |

### P1 - качество и структура

| PR | Объём |
|---|---|
| PR-6 | Падежи и «в/во» в шаблонах метаданных (D7), тесты на список городов |
| PR-7 | SSR-ссылки в строках v2-таблицы (D6), вынос `CompactEventTable` |
| PR-8 | Единый реестр сезонности (раздел 9.3) + синхронизация web/backend тестом |
| PR-9 | Хаб `/idei` на существующих данных (лендинги + интенты + города), без новых сущностей; вход в навигации |
| PR-10 | `/zagorodnye-ekskursii` (sitemap или canonical) + решение по `active-sport` |

### P2 - редакционные подборки и автоматизация

| PR | Объём |
|---|---|
| PR-11 | Prisma-модель `IdeaCollection`/`IdeaCollectionItem` + миграция (`packages/db`, зона Codex) |
| PR-12 | Контракты `packages/contracts` + публичные ручки `/api/public/ideas` |
| PR-13 | Страница `/idei/{slug}`, `/idei/podborki`, JSON-LD, sitemap, админка |
| PR-14 | LLM-конвейер подготовки подборок (раздел 14) + батчи в `data/editorial/ideas/` |
| PR-15 | Уборка `*2`-превью и ревизия historical noindex (речные прогулки в регионах) |

## 13. Технические риски и зависимости

| Риск / зависимость | Влияние | Что делать |
|---|---|---|
| Параллельные ветки: `fix/thematic-empty-snapshot-isr-20261222` (`b70c6de05`, `a5c9f0e87`), `fix/thematic-hero-city-chip-spb-20261222`, `feat/landing-geo-gazetteer-20261222` (`b014471b6`), `feat/cityfirst-*`, `docs/dto-decomposition-taxonomy-map-20261222` | Конфликт по `preview-data.ts`, `thematic-landing-sitemap-provider.ts`, `sitemap-data.ts` | Не трогать эти файлы до мержа веток; PR-2/PR-7 готовить после |
| `packages/contracts` и `packages/db` - зона Codex | Любой DTO/модель для «Идей» | Отдельный коммит + ревью владельца, не в общем diff |
| nginx/CDN кэш: `X-Cache-Status: HIT` на страницах и sitemap | Фиксы не видны сразу; «пустой» HTML живёт в кэше | После деплоя - ревалидация тегов и прогрев; в PR-2/PR-4 проверять с `Cache-Control: no-cache` |
| ISR и границы суток у «На выходных» | Страница может отдать вчерашнее окно | Ключ кэша с датами; тесты границ; `revalidate=300` |
| Дорогой снапшот v2 (`limit=200` × N страниц на рендер) | Нагрузка на API при массовом обходе | Не увеличивать PAGE_SIZE без нужды; кэш страниц уже постраничный |
| Порог индексации `MIN_LISTING_OFFERS_FOR_INDEX = 6` | Пустые/тонкие страницы, конфликты sitemap | Единый резолвер; не менять порог без продуктового решения |
| Ключ города (`moskva` vs `moscow`) | 11 пустых indexable страниц | PR-1; заодно закрыть `catalogCity` в `podborki-catalog-surface.tsx` |
| Падежи/предлоги в шаблонах | Мусор в Title/H1 на индексируемых страницах | PR-6 с тестами по списку городов |
| Сироты-интенты (2 ссылки на весь сайт) | 33 URL в sitemap без внутренних ссылок | PR-5 |
| Нет доступа к GSC/Вебмастеру из этой среды | Нельзя подтвердить текущий спрос | После PR-1/PR-2/PR-3 запросить переобход и снять свежий срез |
| Дублирование окон сезонности web/backend | Расхождение правил noindex | PR-8 |
| LLM-контент | Фактические ошибки, «ИИ-шный» стиль (длинное тире) | Раздел 14: только факты из каталога, обязательное ревью, линтер текста |
| Деплой-лок и cadence (AGENTS) | Не гонять полный MSK build под каждый PR | Группировать веб-релизы; docs-only - без деплоя |

## 14. LLM-автоматизация редакционных подборок

### 14.1 Пайплайн (человек утверждает, машина готовит)

1. **Вход:** город/тема, тип подборки (`TOP_LIST`, `CITY_GUIDE`, `SEASONAL`), лимит объектов
   (например, 10), окно актуальности.
2. **Кандидаты:** только из публичного каталога (`/api/public/events`, `/api/public/venues`)
   - по городу, категории, тегам, наличию будущих продаваемых сеансов, рейтингу/просмотрам.
   Никаких внешних источников фактов.
3. **Проверка фактов:** название, город, площадка, цена, ближайшая дата берутся из DTO
   (LLM не имеет права менять числа - правило AGENTS «не выдумывать факты»).
4. **Скоринг и состав:** LLM упорядочивает кандидатов по критерию подборки и объясняет
   выбор; дубли и «почти одинаковые» события схлопываются по `EventPage`/`groupKey`.
5. **Текст:** заголовок, лид, критерий отбора, комментарий к каждому объекту (1-2 предложения),
   заключение. Линтер: короткий дефис вместо длинного/среднего тире, без англицизмов-статусов,
   без технических id.
6. **Ревью:** результат падает в `DRAFT`/`REVIEW`, редактор утверждает состав и текст
   (как `ArticleStatus.REVIEW` и батчи в `data/ticketscloud/editorial/`).
7. **Публикация:** `PUBLISHED`, `publishedAt`, `lastVerifiedAt = now`, запись ledger-файла
   батча в репозиторий (`data/editorial/ideas/{date}-{slug}.json` + исходники).
8. **Сопровождение:** раз в N дней перепроверка состава: объект ушёл (404/архив/нет сеансов) -
   заменить или убрать; обновить `lastVerifiedAt`; если живых объектов < порога - `noindex`
   и снятие с навигации.

### 14.2 Гардрейлы

- LLM не пишет в БД напрямую: только JSON-черновик + применение скриптом с ledger и rollback
  (по образцу `teg-editorial-apply/rollback`).
- Обязательные поля подборки: `selectionCriteria`, `lastVerifiedAt`, `authorName`,
  `sources` (если утверждение не из каталога - не публикуется).
- Запрещено: создавать новые события/места, копировать описания из внешних источников,
  менять URL, canonical и robots.
- Обложка/изображения - из существующего медиа-контура (никаких city-placeholder).

### 14.3 Метрики

- доля подборок, ушедших в `PUBLISHED` без правок редактора;
- доля «протухших» объектов на дату перепроверки;
- CTR/показы подборок против листингов (после накопления данных в GSC/Вебмастере);
- ошибки фактов, пойманные ревью (должны падать до нуля).

## 15. Приложения

- `ideas-section-url-inventory-2026-12-22.csv` - 270 проверенных URL:
  `url, http_status, redirect_location, robots, canonical, sitemap_chunk, ssr_event_cards, title, h1`.
- Sitemap-срезы на 22.12.2026: `landings.xml` 82 URL, `landings-v2.xml` 75 URL, `static.xml` 52 URL.
- Исторический спрос: `docs/seo/gsc-pages-2026-09-29.csv` (baseline 29.09.2026, 72 дня, Google).
- Кодовые ориентиры: `apps/web/src/lib/landing-routes.ts`, `landing-indexability.ts`,
  `landing-season.ts`, `landing-event-windows.ts`, `catalog-intent-routes.ts`,
  `apps/web/src/server/landing-route-page.tsx`, `apps/backend/src/landing-rules.ts`,
  `apps/backend/src/public-catalog-date-filter.ts`, `apps/web/app/new-year-ux-preview/preview-data.ts`.
