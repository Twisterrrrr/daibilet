# HOLD-05 — независимая сверка пяти карточек

**PR:** #205  
**Рабочая ветка:** `editorial/rewrite-pilot-qa-fixes-2026-12-22`  
**Исходный HEAD до батча:** `968b2d884134243a0e2e8fdeac346f6d46b8c865`  
**Результат:** 5 PASS_SOURCE / 0 HOLD

Идентификация по `itemId + sourceHash`; номера строк — только навигация.

| Строка ready | Событие | EventPage ID | Вердикт | Результат сверки |
|---:|---|---|---|---|
| 1 | Костя Кулясов и «АнимациЯ», Ставрополь | `df6b4783-a647-46fa-b014-05747cc746a4` | PASS_SOURCE | Ticketland подтверждает дату, время, 16+, площадку, адрес и «Все хиты». |
| 9 | Б.А.У., Новосибирск | `9eb75857-82c3-47f6-a8c6-43375bf40a51` | PASS_SOURCE | Ticketland подтверждает дату, время, 18+, площадку, адрес и полный туровый анонс. |
| 11 | Б.А.У., Красноярск | `7f2bafc2-dda2-4fbd-9c41-23bac13fe074` | PASS_SOURCE | Та же программа, но отдельный город и EventPage. sourceHash совпадает с Новосибирском; itemId/eventPageId разные, записи не склеены. |
| 16 | Костя Кулясов и «АнимациЯ», Рязань | `b7b8e28a-6f28-4088-8762-7e2c1c9a4926` | PASS_SOURCE | Ticketland подтверждает акустический формат, дату, время, 16+, площадку, адрес и около 15 хитов. |
| 17 | Ирина Ежова, Владимир | `d04e9b84-457b-4229-9140-a671e4f879c0` | PASS_SOURCE | Ticketland подтверждает дату, время, 18+, площадку, адрес, юбилей альбома и четыре перечисленные песни. |

## Источники

- Ставрополь: [Ticketland](https://stavropol.ticketland.ru/kluby/rock-bar-by-abrikos-inc/kostya-kulyasov-i-gruppa-animaciya-animaciyaonline-stavropol/).
- Новосибирск: [Ticketland](https://nsk.ticketland.ru/koncertnye-zaly/loft-park-podzemka/bau-novosibirsk/).
- Красноярск: [Ticketland](https://krasn.ticketland.ru/kluby/bar-ermitazh/bau-krasnoyarsk/).
- Рязань: [Ticketland](https://ryazan.ticketland.ru/kluby/pab-dve-budki-v-irlandii/11042027-ryazan-vse-khity-kostya-kulyasov-gr-animaciya-akustika-animaciyaonline/), [Ticket4me](https://ticket4me.ru/ryazan/afisha/vse-hity-kostya-kulyasov-gr-animaciya-akustika-547679).
- Владимир: [Ticketland](https://vladimir.ticketland.ru/drugoe/bar-drugoy-20/1202-irina-ezhova-vladimir-drugoy-bar-20/).

## Ограничения

- 51 ранее утверждённая запись и pinned import allowlist не изменялись.
- Ни одна из пяти карточек не добавлена в import allowlist.
- Production и main не затрагивались.
