# Батч 048 — редакторская приёмка и production

Дата: 12 декабря 2026, МСК  | Claim: `69e8abfc-1563-4f71-a388-5bf508fb82f5`

## Результат

| Показатель | Результат |
| --- | ---: |
| Заданий и полученных результатов | 100 / 100 |
| ID, sourceHash и sourceEventIds прошли побайтную сверку | 100 / 100 |
| Принято и импортировано | 14 |
| Скорректировано редактором до импорта | 6 |
| NEEDS_REVIEW, записано в реестр | 86 |
| Отклонено/пропущено | 0 |
| Импортёр: dry-run / apply | 14 / 14 без ошибок |
| Опубликовано, indexable | 14 |
| Публичная проверка: 200 + index/follow + self-canonical + sitemap | 14 / 14 |
| IndexNow | поставлены в очередь все 14 URL |

Шесть формулировок исправлены, сохранив исходные ID и хеши. Остальные восемь принятых текстов прошли редакторскую проверку без изменений. Уникальность по штатному импортёру: 95–100%; итоговый quality score: 91–99.

## Опубликованные EventPage

| EventPage | Город | URL | Quality | Uniqueness |
| --- | --- | --- | ---: | ---: |
| Рождество с секретом в доме на Котельнической. Иммерсивная игра | Москва | [/events/rozhdestvo-s-sekretom-v-dome-na-kotelnicheskoi-immersivnaya-igra-moskva](https://daibilet.ru/events/rozhdestvo-s-sekretom-v-dome-na-kotelnicheskoi-immersivnaya-igra-moskva) | 95 | 97% |
| Spiritual Seasons | Подольск | [/events/spiritual-seasons-podolsk](https://daibilet.ru/events/spiritual-seasons-podolsk) | 95 | 99% |
| Макс Евдокимов | Челябинск | [/events/maks-evdokimov-chelyabinsk](https://daibilet.ru/events/maks-evdokimov-chelyabinsk) | 96 | 100% |
| КАВЕР-ГРУППА "МАМЕ ПОНРАВИТСЯ". Народный концерт | Екатеринбург | [/events/kaver-gruppa-mame-ponravitsya-narodnyi-koncert-ekaterinburg](https://daibilet.ru/events/kaver-gruppa-mame-ponravitsya-narodnyi-koncert-ekaterinburg) | 94 | 97% |
| Toly Summer | Санкт-Петербург | [/events/toly-summer-sankt-peterburg](https://daibilet.ru/events/toly-summer-sankt-peterburg) | 93 | 98% |
| Электропартизаны. Подольск. 12АТМ | Подольск | [/events/elektropartizany-podolsk-12atm-podolsk](https://daibilet.ru/events/elektropartizany-podolsk-12atm-podolsk) | 94 | 100% |
| Концерт ЛЕГЕНДЫ РУССКОГО РОКА | Видное | [/events/koncert-legendy-russkogo-roka-vidnoe](https://daibilet.ru/events/koncert-legendy-russkogo-roka-vidnoe) | 98 | 100% |
| ЛЮДМИЛ ОГУРЧЕНКО \| ВОРОНЕЖ \| 12 ФЕВРАЛЯ \| DIESEL HALL | Воронеж | [/events/lyudmil-ogurchenko-voronezh-12-fevralya-diesel-hall-voronezh](https://daibilet.ru/events/lyudmil-ogurchenko-voronezh-12-fevralya-diesel-hall-voronezh) | 91 | 100% |
| Романтический орган при свечах | Санкт-Петербург | [/events/romanticheskii-organ-pri-svechah-sankt-peterburg](https://daibilet.ru/events/romanticheskii-organ-pri-svechah-sankt-peterburg) | 94 | 95% |
| 13.02 \| Ирина Ежова \| Нижний Новгород \| Бар52 | Нижний Новгород | [/events/13-02-irina-ezhova-nizhnii-novgorod-bar52-nizhniy-novgorod](https://daibilet.ru/events/13-02-irina-ezhova-nizhnii-novgorod-bar52-nizhniy-novgorod) | 96 | 97% |
| VALENTINE’S DAY — LIZER & SECRET GUEST | Москва | [/events/valentine-s-day-lizer-secret-guest-moskva](https://daibilet.ru/events/valentine-s-day-lizer-secret-guest-moskva) | 93 | 100% |
| Станислав Дробышевский. Анатомия человека. | Санкт-Петербург | [/events/stanislav-drobyshevskii-anatomiya-cheloveka-sankt-peterburg](https://daibilet.ru/events/stanislav-drobyshevskii-anatomiya-cheloveka-sankt-peterburg) | 97 | 96% |
| The DARTZ - 30 лет - 14.02 - СТАРЫЙ ПАРК | Рязань | [/events/the-dartz-30-let-14-02-staryi-park-ryazan](https://daibilet.ru/events/the-dartz-30-let-14-02-staryi-park-ryazan) | 99 | 98% |
| Мельница \| Ярославль | Ярославль | [/events/melnica-yaroslavl](https://daibilet.ru/events/melnica-yaroslavl) | 98 | 98% |

## 86 карточек на проверке

В реестр записаны со статусом NEEDS_REVIEW; тексты не активированы. Причины из обратной связи автора: 71 повторов/совпадающих исходников и существующих страниц, 8 неразрешённых связей серии/гастроли, 4 фактических конфликтов, 2 недостаточно конкретных исходников, 1 прочая нехватка подтверждений. Категории в отчёте сведены по основной причине каждой карточки.

## Проверки и побочные изменения

- Импортёр заархивировал источник и создал активную редакцию; связи EventPage↔Event, slug и маршруты не менялись.
- Публикация установила `READY`, `isIndexable=true`, `publishedAt` и self-canonical.
- Первый publish проход встретил одну serialization conflict на «Романтическом органе при свечах»; повторный scoped apply прошёл без ошибок.
- Internal revalidate принял 17 путей и отдельно поставил 14 индексируемых URL в очередь IndexNow. Для двух страниц был удалён только их exact-match Nginx cache; после этого публичные metadata и sitemap проверены повторно.
- Код и production deploy не менялись.

## Реестр

После публикации запущен штатный exporter для локального реестра и очереди. Снимок `2026-12-12T11:18:30Z`: 9 736 EventPage, 4 861 активный продукт, 3 114 активных рерайтов, 0 активных рерайтов на DRAFT/noindex, 1 278 ожидающих. Все 1 278 кандидатов сейчас исключены по конфликту эффективных описаний (178), неразрешённым дублям (1 107) или связанной EventPage с активным рерайтом (10); группы причин могут пересекаться.

## Файлы

- `results.jsonl` — исходный результат автора.
- `reviewed-results.jsonl` — версия редактора, сохранены ID, claim и source hashes.
- `writer-notes.md` — исходные замечания автора.
- `production-import-report.json`, `production-publish-report.json`, `public-verification.json` — проверяемые production отчёты.
- `reviewed-results-manifest.json`, `REVIEWED_READY` — контрольная сумма проверенного JSONL.
