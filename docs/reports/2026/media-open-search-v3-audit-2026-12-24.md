# MEDIA.OPEN-SEARCH.V3: независимый аудит источников (2026-12-24)

Scope: аудит реестра `data/media/media-source-registry.json` (61 источник), матрицы
`data/media/license-policy.json`, адаптеров PR #227/#228 и новых адаптеров V3.
Проверка выполнена на дату 2026-12-24 (UTC+3), без ключей, только публичные
эндпоинты и документация источников. Наличие записи в реестре не считается
доказательством открытой лицензии.

## 1. Целостность реестра

- 61 запись, `source_id` и `source_name` уникальны, каскад покрывает все 61
  (проверено тестом `media-source-registry.test.mjs`).
- Дубли URL: `commons.wikimedia.org` встречается дважды. Разбор:
  `wikimedia_crowdsource` - не отдельный фотобанк, а кампании, загружающие на
  Commons (помечен `alias_of: wikimedia_commons`); `prokudin_gorsky` - тематическая
  коллекция на Commons (помечен `collection_of: wikimedia_commons`). Искусственных
  дублей не осталось.
- Статусы верификации после аудита: 9 `verified`, 38 `documented`, 14 `unverified`.
  У каждой `verified` записи есть `verification_evidence` (URL + дата) и
  `last_verified_at`; записи без доказательства понижены (тест проверяет правило).

## 2. Фактическая доступность API (проверено 2026-12-24, без ключей)

| Источник | Результат | Вывод |
|---|---|---|
| Wikimedia Commons | 200 (text + geosearch + category) | auto, VERIFIED |
| Openverse | 200, `x-ratelimit-...anon_search: 10/day` | auto, VERIFIED, кап 4 запроса/прогон |
| PastVu API2 | 200 `photo.giveNearestPhotos` | auto, REVIEW (права у загрузчиков) |
| Library of Congress | 200 JSON | auto, REVIEW (права на item) |
| Panoramax | 200 GeoJSON, `license: etalab-2.0` (FR) | auto, REVIEW |
| Internet Archive | 200 `advancedsearch` | auto, REVIEW |
| Wikidata | 200 (search + entity) | resolver: P18/P373/P625, MATCH |
| Art Institute of Chicago | 200 | auto, VERIFIED |
| Cleveland Museum of Art | 200 | auto, VERIFIED |
| Wellcome Collection | 200 (`/images`) | auto, VERIFIED |
| Europeana | 401 без `wskey` | api_key |
| Flickr | 100 Invalid API Key без ключа | api_key, только license ids 4,5,9,10 |
| Smithsonian / Rijksmuseum / DPLA / Mapillary | требуют ключ/токен | api_key |
| NYPL | 401 без токена | api_key |
| Met Museum | `search` - HTTP 410 Gone; `objects/1` - 200 | переведён в `manual` |
| Geograph | syndicator требует ключ; endpoint без ключа не подтверждён | `api_key` |
| DigitaltMuseum | `api.digitaltmuseum.org` не резолвится | `manual`, `api_available: false` |

Отсутствие ключей не блокирует остальных: адаптеры без ключа продолжают работу,
ключевые источники пропускаются с записью `Skipped (no API key)` / `manual next`.

## 3. Условия API: атрибуция и hotlinking

- **Unsplash API**: Guideline требует атрибуцию и hotlinking возвращаемых URL -
  `attribution_required: yes_api`.
- **Pexels API**: Guideline требует ссылку на Pexels и указание автора -
  `attribution_required: yes_api`.
- **Flickr API**: условия требуют атрибуцию; лицензии запрашиваются фильтром.
- **Pixabay API**: условия требуют проверки перед публикацией -
  `attribution_required: depends`.
- **Openverse**: агрегатор; лицензия обязана проверяться на странице первоисточника.
- **PastVu**: кандидаты, права принадлежат загрузившим; только REVIEW.
- **Wikimedia**: hotlink разрешён через `upload.wikimedia.org` с User-Agent,
  атрибуция обязательна для CC BY / CC BY-SA.

## 4. Матрица лицензий

`data/media/license-policy.json` (15 правил, порядок: NC, all rights reserved,
fair use, ND, no known restrictions, GFDL, затем разрешающие). Проверено тестами:
ALLOW = CC0 / PD / CC BY / CC BY-SA / Unsplash License / Pexels License / Pixabay
Content License; REVIEW = CC BY-ND, no known copyright restrictions, GFDL, etalab,
source-owned; BLOCK = NC, all rights reserved, fair use; HOLD = неизвестная или
отсутствующая лицензия.

`ALLOW` не является разрешением на публикацию: в V3 публикация возможна только при
`publication_status = ACCEPTED` (ALLOW + identity MATCH + quality PASS) и остаётся
ручным решением.

## 5. Внесённые исправления

- Реестр: добавлены `verification_evidence`, `hotlink_policy`, `attribution_notes`,
  `alias_of`, `collection_of`; скорректированы `attribution_required` для API
  (Unsplash, Pexels, Flickr), статусы Met/Geograph/DigitaltMuseum/NYPL; добавлен
  блок `audit` с находками и датой.
- Код V3: статусы разделены (license / identity / quality / publication);
  identity MATCH только из Wikidata P18 / Commons category; каскад останавливается
  на ACCEPTED, а не на числе ALLOW; введены профили hero/gallery/article/historical/
  card; стоковые банки отключены от идентичности места (MISMATCH).
- SOURCES.md: строки генерируются из структурированных записей атрибуции
  (`formatSourcesFromMetadata`), формат совпадает с существующими SOURCES.md.

## 6. Что осталось ручным

Smithsonian, Rijksmuseum, Getty, DPLA, NYPL, DigitaltMuseum, Met, Geograph,
Mapillary (ключи) и все 13 российских специализированных источников. Для них в
отчётах печатается `Manual next` и `Skipped`; автоматизация не ставится самоцелью.
