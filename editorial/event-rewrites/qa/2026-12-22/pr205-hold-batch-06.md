# HOLD-06 — независимая сверка пяти карточек

**PR:** #205  
**Рабочая ветка:** `editorial/rewrite-pilot-qa-fixes-2026-12-22`  
**Исходный HEAD до батча:** `eec8d043fefaa40f426ca58bcd6498aeff9bd02c`  
**Результат:** 5 PASS_SOURCE / 0 HOLD

Идентификация по `itemId + sourceHash`; номера строк — только навигация.

| Строка ready | Событие | EventPage ID | Вердикт | Результат сверки |
|---:|---|---|---|---|
| 1 | «Обними Кита. Концерт-Свидание» | `0f35bfe4-f1d9-4c3d-a3c4-fde1af8e4ee6` | PASS_SOURCE | Ticketland подтверждает дату, время, площадку, 16+, адрес, исполнителей и формат двух концертов в двух столицах. |
| 9 | Костя Кулясов и «АнимациЯ», Ижевск | `82a8c57a-05e8-4001-a643-fa61fa9f9788` | PASS_SOURCE | Ticketland подтверждает дату, время, площадку, 16+, адрес, день рождения артиста и программу. |
| 11 | Ирина Ежова, Казань | `dd8a4b2f-13a1-4ed5-bef0-de2b9fb15926` | PASS_SOURCE | Ticketland подтверждает дату, время, площадку, 18+, адрес и песни; Kassir подтверждает длительность 2 часа. |
| 16 | Костя Кулясов и «АнимациЯ», Оренбург | `8b9e40a4-ead0-4734-ad33-8014fa9bea7e` | PASS_SOURCE | Ticketland подтверждает дату, время, 16+, бар «Кинтана», адрес и программу «Все хиты». |
| 17 | Slipknot Russian, Москва | `28fe8a33-f6a9-4fed-992a-0201052507b6` | PASS_SOURCE | Kassir подтверждает дату, время, 16+, клуб, адрес, длительность 4 часа и tribute-программу, посвящённую Полу Грею и Джои Джордисону. |

## Источники

- «Обними Кита»: [Ticketland](https://spb.ticketland.ru/kluby/klub-the-place/1202-obnimi-kita-koncert-svidanie-sankt-peterburg/).
- «АнимациЯ», Ижевск: [Ticketland](https://izhevsk.ticketland.ru/drugoe/nobel-izhevsk/13022027-izhevsk-kostya-kulyasov-i-gruppa-animaciya-animaciyaonline/).
- Ирина Ежова, Казань: [Ticketland](https://kzn.ticketland.ru/drugoe/rockstar-bar/1402-irina-ezhova-kazan-rockstar-bar/), [Kassir](https://kzn.kassir.ru/koncert/irina-ejova).
- «АнимациЯ», Оренбург: [Ticketland](https://orenburg.ticketland.ru/drugoe/kintana/14022027-orenburg-kostya-kulyasov-i-gruppa-animaciya-animaciyaonline/).
- Slipknot Russian: [Kassir](https://msk.kassir.ru/koncert/klub-urban/slipknot-russian_2027-05-14).

## Ограничения

- 51 ранее утверждённая запись и pinned import allowlist не изменялись.
- Ни одна из пяти карточек не добавлена в import allowlist.
- Production и main не затрагивались.
