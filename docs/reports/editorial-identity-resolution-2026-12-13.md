# Identity resolution for rewrite eligibility — 2026-12-13

Production review completed read-only first, followed by the reviewed merges below. No EventPage content, publication, indexability, canonical, slug, sitemap, or EventPage↔Event links outside the reviewed groups were changed.

## Result

- Reviewed all 1012 active pending pages with the unresolved duplicate blocker, prioritized by next session.
- Grouped them into 32 candidate identity groups using title, city, and venue, then checked complete EventPage link sets with the application merge guards.
- 27 groups passed the full dry-run; 5 remain held.
- Applied 45 reviewed groups in two separate SERIALIZABLE transactions: 18 groups / 37 source pages / 38 links, then 27 / 61 / 61.
- Preserved 98 old routes as HISTORICAL aliases. Source EventPage rows were retained; their event links were moved to the target.
- Before each merge set, a full snapshot of target/source pages, routes, and links was saved outside Git in the editorial snapshots directory.
- All target pages remained DRAFT, `isIndexable=false`, `publishedAt=null`; no pages were published or made indexable.

## Verified state after merge

- Rebuilt the canonical Rewrite Registry from production after the merges.
- EventPages: 9,736; active products: 4,632; active rewrite markers: 3,464; approved: 3,447.
- Active pending: 1,139; in progress: 50; needs review: 866; blocked: 726.
- Newly eligible rewrite candidates: 45. Remaining active pending blockers: 177 conflicting effective source descriptions, 924 unresolved duplicate products, 10 related EventPages with active rewrites.
- Active unlinked events: 2,376.

## Held identity groups

- **Итальянский бранч**: allLinksSameProgram, sameEffectiveDescriptions, allEventsSaleable, allSupplierIdentityMatches.
- **Иммерсивный спектакль «Новогодний огонек 1987»**: sessionsAreDistinct.
- **Новогоднее комбо 1** (Санкт-Петербург): At least one Event already has a different mergeGroupKey.
- **Новогоднее комбо 2** (Санкт-Петербург): At least one Event already has a different mergeGroupKey.
- **Новогоднее комбо "Все включено"** (Санкт-Петербург): At least one Event already has a different mergeGroupKey.

Notably, the three Harry Potter New Year combo groups were rejected by the application guard because their Events already have a different `mergeGroupKey`; they were not altered. The Kazan “Новогодний огонек 1987” group has a duplicate session time and remains held.

## Merge mapping

| Product | City | Target EventPage ID | Target slug | Source pages | Moved Event links |
|---|---|---|---|---:|---:|
| Цирк Бруно в г. Омск ЦТР "Дом учителя" | Омск | 3bb3057a-4734-4ff9-a720-9fc999866006 | cirk-bruno-v-g-omsk-ctr-dom-uchitelya-omsk | 1 | 1 |
| «Снегопад в стакане»: творим зимнюю сказку вместе с ребёнком | Иркутск | 758ac96d-049b-4b49-be77-f44374a38bc0 | snegopad-v-stakane-tvorim-zimnyuyu-skazku-vmeste-s-rebenkom-irkutsk | 1 | 1 |
| Цианистый Калий... С молоком или без? | Москва | 2f1beee8-8ff8-4635-90f6-fbfe66b255a2 | cianistyi-kalii-s-molokom-ili-bez-moskva | 1 | 1 |
| Максим Калашников | Москва | 7e746dd3-d5ad-4201-a476-9243330af63a | maksim-kalashnikov-moskva | 1 | 1 |
| Комедийное шоу «Без проблем» | Калининград | 8296894c-fba6-40ca-9d53-bd32924c191c | komediinoe-shou-bez-problem-kaliningrad | 1 | 1 |
| «Контент завод» | Омск | aefc202a-bf94-4343-b659-03689394c250 | kontent-zavod-omsk-19 | 17 | 17 |
| Иммерсивный спектакль «Кабаре Флёр» | Казань | f410c76f-a4b3-4903-8e3e-e49b88b20e14 | immersivnyi-spektakl-kabare-fler-kazan | 1 | 1 |
| Музыкальное лото MuseBingo | Москва | 32bda2f6-4995-4cab-8060-87170136c734 | muzykalnoe-loto-musebingo-moskva-21 | 1 | 1 |
| STAND UP\| 5 КОМИКОВ В ВАЙБЕ | Ставрополь | 1ef27e40-77ad-47d1-96f5-1e1a80178b58 | stand-up-5-komikov-v-vaibe-stavropol | 2 | 2 |
| Экскурсия Бахметевский хрусталь вчера и сегодня + угощение | Москва | ce3bc280-dba4-4944-b6a8-c374bbf630bd | ekskursiya-bahmetevskii-hrustal-vchera-i-segodnya-ugoschenie-moskva | 1 | 1 |
| Экскурсия в отель Националь | Москва | 5e493107-305a-433e-b620-16355082005b | ekskursiya-v-otel-nacional-moskva | 1 | 1 |
| Пати Гринч + коктейль в подарок | Москва | b1de1162-bcc7-4818-9f38-6d2ed81e9c82 | pati-grinch-kokteil-v-podarok-moskva | 1 | 1 |
| Экскурсия в усадьбу Муравьевых-Апостолов | Москва | ddbd9f69-9013-46e3-823a-dbfa6e2fc3a3 | ekskursiya-v-usadbu-muravevyh-apostolov-moskva | 1 | 1 |
| Женитьба Бальзаминова | Москва | a172249f-e19f-47ed-ab42-ca97ccc9ea54 | zhenitba-balzaminova-moskva-3 | 1 | 2 |
| Италия Романтика Джаз. Саксофон + гитара: Хиты в стиле Джаз. Новогодняя ретро вечеринка с патефон-шоу с призами и фуршетом в салоне на Невском | Санкт-Петербург | c8fdcfd1-2a13-4247-8fe1-932d554bec33 | italiya-romantika-dzhaz-saksofon-gitara-hity-v-stile-dzhaz-novogodnyaya-retro-vecherinka-s-patefon-sho-sankt-peterburg | 3 | 3 |
| Сольный концерт Жени Синякова "Съемки концерта" | Москва | c027cd0f-cc4e-462e-94ac-3645ed57d52b | solnyi-koncert-zheni-sinyakova-semki-koncerta-moskva | 1 | 1 |
| «Письма в Новый год» (6+) | Пушкин | f97912d4-c49b-47d8-bb61-9d262319ead4 | pisma-v-novyi-god-6-pushkin | 1 | 1 |
| Музей ватной игрушки | Москва | 48352e58-5460-42ba-9fed-419c06b77763 | muzei-vatnoi-igrushki-moskva | 1 | 1 |
| Миссия: Спасти Новый Год! | Воронеж | d4acad8f-b095-40e1-91db-e156f4c971fc | missiya-spasti-novyi-god-voronezh | 1 | 1 |
| Автобиография | Краснодар | 84cbe33f-1312-4982-9a2c-19da2a75f6e5 | avtobiografiya-krasnodar | 1 | 1 |
| Снежная Королева: Битва за Волшебство | Воронеж | 511779f3-2a50-4067-865b-0b562e8f6bd8 | snezhnaya-koroleva-bitva-za-volshebstvo-voronezh | 4 | 4 |
| «Тайна ледяного посоха»: новогодняя ёлка-спектакль на теплоходе | Москва | 814b96eb-c4ce-47e7-b4f6-fefb8db7a868 | taina-ledyanogo-posoha-novogodnyaya-elka-spektakl-na-teplohode-moskva | 1 | 1 |
| ЦИРК "ФантастиК" | Реутов | 4271fad1-e1c1-4b54-b638-44dcdc2ae54d | cirk-fantastik-reutov | 5 | 5 |
| Рождественский маркет в особняке XIX века | Санкт-Петербург | d9b0d9f4-9e96-470e-a339-a563b4ec9361 | rozhdestvenskii-market-v-osobnyake-xix-veka-sankt-peterburg | 14 | 14 |
| «Дискотека MIX 80–90-х»: новогодний концерт на теплоходе «Императрица» | Москва | b36cc90b-56c6-4e9d-885d-311a075ff402 | diskoteka-mix-80-90-h-novogodnii-koncert-na-teplohode-imperatrica-moskva | 1 | 1 |
| Новогодний мастер-класс. «Роспись ёлочных игрушек» | Санкт-Петербург | 3c5124b6-bca7-4f08-95b4-f7d199ccf586 | novogodnii-master-klass-rospis-elochnyh-igrushek-sankt-peterburg | 1 | 1 |
| Интерактивный спектакль: Гринч против Бабы Яги. Битва за Новый год! | Воронеж | 2b6247b0-b9f8-4b71-81f9-8d95108e4ee8 | interaktivnyi-spektakl-grinch-protiv-baby-yagi-bitva-za-novyi-god-voronezh | 2 | 2 |
| Экскурсия в квартиру Людмилы Гурченко | Москва | 381e7692-7c5a-46c3-afa8-654ac0170beb | ekskursiya-v-kvartiru-lyudmily-gurchenko-moskva | 1 | 1 |
| Поезд, Чехов, Новый год | Саратов | 8017a525-7af7-4a28-9d36-63331ca2f106 | poezd-chehov-novyi-god-saratov | 1 | 1 |
| Цирк ФантастиК | Ногинск | 089a5871-2871-4e11-9316-f654ea206356 | cirk-fantastik-noginsk | 6 | 6 |
| АРМИР ЛИ & MODERN BOP ELECTRIC BAND | Москва | 592e1055-93e8-4abf-b45a-6c1a284c3b95 | armir-li-modern-bop-electric-band-moskva | 1 | 1 |
| Снежная королева | Москва | 952f7016-5a99-415d-9688-7c0327ee3c68 | snezhnaya-koroleva-moskva | 2 | 2 |
| Обзорная экскурсия по зданию ГПИБ России «Историческая библиотека: прошлое и настоящее» | Москва | 85117319-3939-4506-a754-2daca43ad711 | obzornaya-ekskursiya-po-zdaniyu-gpib-rossii-istoricheskaya-biblioteka-proshloe-i-nastoyaschee-moskva-8 | 3 | 3 |
| Бранч в ритме блюза | Москва | 6afbe5c3-db93-44ab-bc88-d783094a580d | branch-v-ritme-blyuza-moskva | 1 | 1 |
| Как Коза-Дереза символом года стала | Воронеж | 7681e4cd-51ba-4d40-8acd-bd6174d78163 | kak-koza-dereza-simvolom-goda-stala-voronezh | 1 | 1 |
| Самые знаменитые блюзовые композиции всех времен | Москва | 4ec444e7-801f-4a02-9c2e-b222c1133e5d | samye-znamenitye-blyuzovye-kompozicii-vseh-vremen-moskva | 1 | 1 |
| Ёлка в Парадном доме усадьбы Середниково | Зеленоград | 5feef0ea-98fc-44fa-a122-218c7f9a695a | elka-v-paradnom-dome-usadby-serednikovo-zelenograd | 4 | 4 |
| "Кинобранч: мелодии большого экрана" | Москва | 194c79be-d3d4-434c-aadf-5eda1e4f3a6a | kinobranch-melodii-bolshogo-ekrana-moskva | 1 | 1 |
| Повелитель мух | Москва | 82603b35-21e3-430e-a83c-da06e139c880 | povelitel-muh-moskva | 3 | 3 |
| ТУГАН ЯК ШОУ | Уфа | 9f7e0b52-c975-4cae-b128-d788d2d820a8 | tugan-yak-shou-ufa | 1 | 1 |
| Сюрприз | Уфа | 40b64184-7d02-4af1-bb07-da25060a1d8a | syurpriz-ufa | 1 | 1 |
| Корова.ПРЕМЬЕРА!! | Санкт-Петербург | 47213dc6-76eb-48c3-b6ad-e6dc5ca38a1c | korova-premera-sankt-peterburg-2 | 1 | 1 |
| Шура - Большой сольный концерт! | Якутск | d4c8aa3c-b39f-4cf1-af78-a2fbad279f5c | shura-bolshoi-solnyi-koncert-yakutsk | 1 | 1 |
| Неоклассический концерт композитора Дениса Стельмаха в Калининграде. | Калининград | 93e7f2f0-cf3c-41e0-9b24-c14e640b0c3b | neoklassicheskii-koncert-kompozitora-denisa-stelmaha-v-kaliningrade-kaliningrad | 1 | 1 |
| Николай Гринько в Новосибирске | Новосибирск | fbf523b6-0dcc-460c-ba73-9c848c670623 | nikolai-grinko-v-novosibirske-novosibirsk | 1 | 1 |

## Rewrite queue status — updated 2026-12-13

The 45 candidates were subsequently reserved through the official exporter under claim `ac7cc23b-70ed-41b6-b662-e2dc555f1aab`. The 42 texts that passed editorial review and production preflight were imported and published/indexed; 3 results were recorded as `NEEDS_REVIEW`. No claim or daily-limit guard was bypassed.

After import and a fresh registry rebuild: 9,736 EventPages; 4,632 active products; 3,506 active rewrite markers; 3,489 approved; 1,094 active pending; 50 in progress; 869 needs review; 726 blocked. The current eligible candidate count is **0** because 177 pages have conflicting effective source descriptions, 924 have unresolved duplicate-product relationships, and 10 have a related EventPage with an active rewrite. Active unlinked Events: 2,376.

The per-page results, scores and URLs are in [the batch report](eventpage-rewrite-batch-ac7cc23b-2026-12-13.md) and [its CSV](eventpage-rewrite-batch-ac7cc23b-2026-12-13.csv). The 42 published routes were verified HTTP 200 with `index, follow`, self-canonical, and inclusion in a fresh events sitemap response. No additional rewrite batch can be safely claimed until the identity/source blockers are resolved and the official exporter finds eligible products.
