# MEDIA.OPEN-SEARCH.V3: batch report

> QA-FIX 2026-12-24: этот файл — первый проход пилота (старая семантика `ACCEPTED`).
> После QA-FIX статусы пересчитаны: `ACCEPTED` заменён на `READY_FOR_QA` (автоматическая
> рекомендация), `ACCEPTED` присваивается только по внешнему решению приёмки,
> Commons category больше не даёт `MATCH`. Актуальные метрики, воронка и покрытие:
> `qa-recalc-2026-12-24.md` и `report.summary.json`.

Generated: 2026-12-24T19:14:16.685Z
Profile: gallery | threshold: 40 | enough: 3

## Totals

- places: 50
- queries generated: 242
- raw candidates: 1234
- stored candidates (deduped, above threshold): 289
- duplicates removed: 964
- wikidata items resolved: 17
- elapsed: 282.1 s
- license: {"ALLOW":800,"REVIEW":420,"HOLD":7}
- identity: {"MATCH":242,"PROBABLE":26,"UNKNOWN":959}
- publication: {"ACCEPTED":197,"REJECTED":48,"REVIEW":44}
- cache: {"hits":45,"misses":204,"writes":204}

## Per provider

| provider | requests | cache hits | candidates | ALLOW | REVIEW | BLOCK | HOLD | ACCEPTED | no results | errors |
|---|---|---|---|---|---|---|---|---|---|---|
| wikidata | 65 | 11 | 248 | 0 | 0 | 0 | 0 | 0 | 33 | 0 |
| commons | 82 | 21 | 566 | 800 | 0 | 0 | 7 | 197 | 8 | 0 |
| pastvu | 28 | 7 | 420 | 0 | 420 | 0 | 0 | 0 | 0 | 0 |
| archive | 29 | 6 | 0 | 0 | 0 | 0 | 0 | 0 | 35 | 0 |

## Per place

| place | city | wikidata | kept | ACCEPTED | REVIEW | HOLD | REJECTED | steps | ms |
|---|---|---|---|---|---|---|---|---|---|
| Государственный Русский музей | Санкт-Петербург | Q211043 | 16 | 9 | 0 | 0 | 7 | wikidata_identity | 18 |
| Государственный исторический музей | Москва | Q1140429 | 32 | 1 | 15 | 0 | 16 | wikidata_identity,commons_structured,historical_archives,museums,keyed_geographic,stock | 19 |
| Музейный центр Площадь Мира | Красноярск | - | 1 | 0 | 1 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,museums,keyed_geographic,stock | 12 |
| Омский музей изобразительных искусств имени Врубеля | Омск | - | 1 | 0 | 1 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,museums,keyed_geographic,stock | 17 |
| Корабль-музей Гото Предестинация | Воронеж | - | 2 | 0 | 2 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,museums,keyed_geographic,stock | 17 |
| Национальный музей Республики Татарстан | Казань | Q4315032 | 17 | 2 | 1 | 0 | 14 | wikidata_identity,commons_structured,historical_archives,museums,keyed_geographic,stock | 32 |
| Дворец Олега | Рязань | - | 1 | 0 | 1 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,museums,keyed_geographic,stock | 12 |
| Челябинский краеведческий музей | Челябинск | - | 0 | 0 | 0 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,museums,keyed_geographic,stock | 7122 |
| Тверской областной краеведческий музей | Тверь | - | 0 | 0 | 0 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,museums,keyed_geographic,stock | 20313 |
| Арсенал ГЦСИ | Нижний Новгород | - | 0 | 0 | 0 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,museums,keyed_geographic,stock | 8701 |
| Памятник Салавату Юлаеву | Уфа | - | 2 | 0 | 2 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 6378 |
| Николаевские триумфальные ворота | Владивосток | Q28667682 | 15 | 13 | 0 | 0 | 2 | wikidata_identity | 2197 |
| Памятник Иммануилу Канту | Калининград | - | 5 | 0 | 5 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 13427 |
| Памятник Тачанка-Ростовчанка | Ростов-на-Дону | - | 2 | 0 | 2 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 13305 |
| Памятник Якорь и Пушка | Сочи | - | 2 | 0 | 0 | 0 | 2 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 14179 |
| Памятник Левше | Тула | - | 0 | 0 | 0 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 10126 |
| Памятник Александру III | Новосибирск | Q19844049 | 7 | 7 | 0 | 0 | 0 | wikidata_identity | 2449 |
| Памятник Ярославу Мудрому | Ярославль | Q4343431 | 12 | 10 | 0 | 0 | 2 | wikidata_identity | 1818 |
| Доходный дом Питшу | Саратов | - | 0 | 0 | 0 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 19155 |
| Дом Севастьянова | Екатеринбург | - | 1 | 0 | 1 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 6092 |
| Дом торговли Черняева | Пенза | - | 0 | 0 | 0 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 6260 |
| Дача купца Головкина | Самара | - | 0 | 0 | 0 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 6809 |
| Дом Павлова | Волгоград | Q203479 | 15 | 13 | 0 | 0 | 2 | wikidata_identity | 1790 |
| Дом связи (Главпочтамт) | Тюмень | - | 0 | 0 | 0 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 6711 |
| Дом Грибушина | Пермь | - | 0 | 0 | 0 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 5964 |
| Адмиралтейство | Санкт-Петербург | - | 2 | 0 | 2 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 9191 |
| Парк Зарядье | Москва | Q19908995 | 16 | 16 | 0 | 0 | 0 | wikidata_identity | 2285 |
| Национальный парк Красноярские Столбы | Красноярск | - | 0 | 0 | 0 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 14720 |
| Парк культуры и отдыха имени 30-летия ВЛКСМ | Омск | - | 0 | 0 | 0 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 19414 |
| Кольцовский сквер | Воронеж | Q4229020 | 16 | 16 | 0 | 0 | 0 | wikidata_identity | 3339 |
| Парк культуры имени Горького | Казань | - | 0 | 0 | 0 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 7068 |
| Парк Морской славы | Рязань | - | 1 | 0 | 1 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 7825 |
| Сквер на площади Революции | Челябинск | - | 1 | 0 | 1 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 2648 |
| Ландшафтный парк Тьмака | Тверь | - | 0 | 0 | 0 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 6561 |
| Верхне-Волжская набережная | Нижний Новгород | Q4108270 | 16 | 16 | 0 | 0 | 0 | wikidata_identity | 1679 |
| Набережная реки Белой | Уфа | Q56549036 | 15 | 15 | 0 | 0 | 0 | wikidata_identity | 1921 |
| Корабельная набережная | Владивосток | - | 0 | 0 | 0 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 2474 |
| Набережная Петра Великого | Калининград | - | 8 | 0 | 8 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 6321 |
| Набережная реки Дон | Ростов-на-Дону | Q13634540 | 16 | 16 | 0 | 0 | 0 | wikidata_identity | 1948 |
| Центральная Приморская набережная | Сочи | - | 0 | 0 | 0 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 5748 |
| Казанская набережная | Тула | Q60850576 | 16 | 16 | 0 | 0 | 0 | wikidata_identity | 1695 |
| Михайловская набережная | Новосибирск | Q65133481 | 16 | 16 | 0 | 0 | 0 | wikidata_identity | 1804 |
| Храм Знамения Иконы Божией Матери в Дубровицах | Московская область | - | 0 | 0 | 0 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 5874 |
| Ачаирский Крестовый монастырь | Омская область | Q4073334 | 3 | 3 | 0 | 0 | 0 | wikidata_identity | 2104 |
| Церковь Ильи Пророка | Ярославль | Q4177920 | 16 | 16 | 0 | 0 | 0 | wikidata_identity | 1606 |
| Храм Утоли моя печали | Саратов | - | 1 | 0 | 1 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 5713 |
| Храм на Крови | Екатеринбург | Q631979 | 15 | 12 | 0 | 0 | 3 | wikidata_identity | 1942 |
| Самарская Детская железная дорога | Самара | - | 0 | 0 | 0 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 2562 |
| Здание железнодорожного вокзала Волгоград-1 | Волгоград | - | 0 | 0 | 0 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 5902 |
| Здание железнодорожного вокзала Тюмени | Тюмень | - | 0 | 0 | 0 | 0 | 0 | wikidata_identity,commons_structured,historical_archives,keyed_geographic,stock | 6578 |

## Notes

- ALLOW is only legal pre-suitability; ACCEPTED requires ALLOW + identity MATCH (Wikidata P18 / Commons category) + quality PASS.
- Stock banks are excluded from place identity by default (--include-stock to query them, they stay MISMATCH).
- Nothing here publishes a photo; visual acceptance stays with DOT/GPT.
