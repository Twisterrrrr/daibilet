# Двухконтурная сборка DAIBILET: локальная интеграция и приёмка (30.12.2026)

Статус: локальный кандидат для независимой проверки, **не GO на production**. База f95474f3 + CityFirst 851b6d63, локальное сведение 2756db00. Основной рабочий checkout и действующие серверы не менялись. Не переносить данные или секреты в Git.

## Проверенные изменения

- Проекции V3 Events: city/alias, city+type, city+landing, их пересечения; стабильные идентификаторы и порядок. 210 основных citySlug, 727 ключей города/алиасов, 482 ключа категории/алиаса, 27 landing. 4192 записи хранятся ровно один раз. Нет автоматической типизации неподтверждённых категорий.
- Physical sidecar: immutable manifest SHA + addressed city records + compact facet basis. Повтор на публичной выгрузке 29.12: 347/347 идентичных DTO после нормализации generatedAt. Холодные p50 322.807→138.918 ms, p95 429.969→173.611 ms (43 замера). Прогретые 34.988→7.196 ms, p95 109.252→56.038 ms (1032 на вариант). 26.49→11.70 MB прочитано. Это локальный внутрипроцессный замер, а не TTFB сайта.
- Native HTTP: подтверждён physical sidecar reader с активным native PostgreSQL epoch, A→B→rollback A; 144/144 проверок, включая query только по городу и popular (My Day), на синтетической изолированной БД. Флаг только NODE_ENV=test. В A/B не меняли production. Механизм LKG проверяет кандидат до сохранения и переключения in-memory.
- Old admin: полный eager warm при invalidation/после warmPublicCaches теперь только opt-in (было всегда). SQL read model Events остался прежним. 9/9 тестов readiness/SQL/warm. Кэш admin Landings теперь хранит compact rule/card fields и готовый membership по правилу, без descriptions/widget payload. 24/24 rule/readiness tests; на 16 synthetic admin groups 117/117 ответов list/detail/candidates совпали, retained serialized groups 39412→6643 bytes. Cold raw DB retrieval ещё требует отдельной адресной/worker схемы.
- Events ↔ Places: exact same-cut forward/reverse index готовится один раз при принятии проекции; запрет подмены на fuzzy name, неоднозначные ID исключаются, stale pin rejected. Не подменяет авторитет реальных сеансов, цен, продаж и билетов.
- Rewrite diff: 5/5 тестов общей логики. Добавлен bounded cursor обычного native register (32 EventPage за FETCH, REPEATABLE READ READ ONLY) и компактный rewrite-diff.json из реальных native статусов MISSING/STALE/HOLD без придуманных sourceHash и публикации. 4/4 native register tests, 16/16 exact query/hash parity в disposable DB с batch=2 (9 FETCH). Существующий post-sync hook вызывает этот exporter; production load и --batch import path отдельно проверять.

## Матрица разделов для последующих сквозных повторных замеров

| Поверхность | Наблюдение исходного кода | Целевой read model / приёмка |
|---|---|---|
| Главная | getHomeDestinations, публичные блоки | отдельные небольшие выдачи/kpi; не читать национальный список на рендер |
| Афиша, городская афиша | getCachedCatalog(pageQuery), адресные DTO Events | city / type / landing; фильтры, сортировка, пагинация и национальные facet counts без полного JSON |
| Город/энциклопедия | loadCityDto + статьи и admissions | один city projection; отдельно Places, Events, Journal/Ideas, карта |
| Places | getCachedVenuesCatalog, committed Places уже принимает ограниченную выдачу | Place ID и типы, page/pins; exact crosslinks; не читать все карточки для первого экрана |
| Event PDP / Place PDP | loadEventDto, venue detail, same-cut pin | exact ID/slug, только соответствующее место и события, отдельно сеансы; сохранить canonical, SEO, ticket widget |
| Тематические лендинги | preview-data.ts берёт все страницы landing по 200 последовательно; устранено повторное чтение/группировка при geo SSR (cached source + повторное использование, 11/11 WEB тестов). Адресная схема с compact facets ещё нужна | отдельно компактные geo/facet данные + адресные city/type карточки, без потери условных facets, сезонной логики и canonical |
| Поиск | собственный public search API | bounded/typed results; city scope при выбранном городе и точная выдача по ID |
| My Day | запросы событий city+limit, два places family запроса limit=500 | city-only physical read проверен HTTP; Places адресно по типу и viewport/странице, matches по ID |
| Журнал | getCachedBlogPageData | пагинация статей, связанная афиша адресно, без национального полного DTO |
| Старая админка | Events SQL group page; landings list, detail, candidates всё ещё getCachedAdminGroupedEvents | вынести компактные admin landing projections/агрегаты, загружать детали по ID; отделить draft/readiness от публичного snapshot; eager warm off |
| ЛК покупателя | buildAccountPurchases уже SQL по сессии пользователя + count и limit 1..50; links по ID | сохранить owner scope; проверить изолированные учётки, историю, билет, ошибки, страницы; внутренние покупки требуют подтверждённой серверной идентичности, финансовые записи не копировать |
| AUTH | отдельный AUTH-14 lab-снимок, не входит в текущую базу | объединить целевое изменение с текущим source, повторить полный browser matrix; MFA QR/private enrollment + recovery, RBAC, без общих паролей |

## Реальная граница CityFirst

Формат physical sidecar и HTTP reader проверены локально. Review-only publisher теперь может создать physical descriptor из проверенного и очищенного combined cut; на отдельной синтетической копии 8 проверок helper, SHA и tamper PASS. Guarded Linux review publisher + two isolated API + A/B/rollback: 55/55 PASS, 71/71 миграций, fixture 16 events, receipt EECF29C3142AD67C35FAB483772353E2B411D012876516CF3F97AC9D62913E38 (source 33a1cbc5). Проверка native approved-delivery production path и настоящего SPB→MSK транспорта ещё нужна; review-процесс работает только с локальной БД и loopback, без сети. Нельзя считать разделение завершённым. Единственная authority активного поколения — PostgreSQL catalog_pointer. Не добавлять второй активный файловый указатель. В native admission формировать physical shards только после независимого same-cut validation и того же проверенного/очищенного DTO (не передавать непроверенные media/widget). Digest и артефакт должны быть связаны, хранить previous для rollback. Доставка и активация должны быть атомарными, отказ на повреждении или несовпадении, без потери current offers. Текущий reader ещё resident full DTO; фактическое снижение RSS проверять после облегчённого чтения metadata и selective load. DEV flag не включать в production до интеграции.

## Venue -> Places

Сейчас storage остаётся существующим Prisma Venue, связки и IDs сохраняются. Backend alias /api/public/places использует точно тот же handler, старый /api/public/venues совместим (7/7 тестов с crosslink). Остаются WEB adoption, storage contract и точный crosswalk Venue ID→Place ID. Отдельно провести приёмку admission/events/place/supplier без обязательного собственного места; public URL compatibility. Не заменять storage сущность массово без миграции и проверки всех связей. Не отключать старые URL и не менять canonical без отдельного подтверждённого SEO family mapping. Обратный индекс membership не является коммерческим event count.

## AUTH

Принятый локальный AUTH-14 tar c5ec7d589e4c82eb53e014414bfde040f2915cdd9693c13c1cb0336b864435a9, отдельный lab PASS. Полный целевой AUTH delta сведен: 39 чистых путей, 2 трёхсторонних слияния (схема и event-pages), 5 общих конфликтов разрешены сохранением текущих runtime/test/export контрактов и адресной интеграцией gateway; добавлены две недостающие UI-компоненты из того же архива. Backend/WEB typecheck PASS, 38+13 targeted tests PASS, 4/4 миграций на изолированной БД PASS; после AUTH повторно 144/144 native HTTP. Браузерная приёмка именно объединённого кандидата ещё нужна. Использовать синтетические credentials, disposable DB, browser QA. Production mailbox/MFA enrolment остаётся персональной операцией владельца.

## SEO и релизные ворота

1. Полный локальный сквозной SPB→MSK→WEB: native delivery, смена поколения, rollback, no stale Flight/cache, виджеты, 404 vs 503, HTML и JSON-LD.
2. Не менять действующие URL; снять before/after пары robots, sitemap, stable canonical, редиректы, query links. 68/68 targeted SEO regression PASS. Единственный старый конфликт теста блога связан с историческим fe2e1e01d: актуальный редирект семейства истёкшего Fentezi Fest напрямую на city hub, исправлено только ожидание теста, URL не менялся. У новых URL только проверенные семейства. У legacy /venues сохранить совместимость.
3. Рерайты: компактный post-sync register без полного JSON, точная идентичность, sourceHash, идемпотентная native приёмка, только approved без HOLD, receipt, targeted revalidate; 970 подготовленных не являются подтверждённо опубликованными.
4. Повторить функциональные и p50/p95/TTFB/RSS/heap/прочитанные байты для всех таблиц выше, cold/warm, одинаковая версия данных/фильтры и A/B. Сохранить raw evidence отдельно от Git.
5. Перед production: штатная операторская инвентаризация MSK диска и аккуратная очистка подтверждённых старых артефактов/временных файлов, зафиксировать свободное место. Сохранить действующую и rollback сборки, БД, finance, медиа и логи для диагностики; без автоматического reset и удаления всего.
