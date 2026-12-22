# HOLD-13 — независимая сверка пяти карточек

**PR:** #205  
**Рабочая ветка:** `editorial/rewrite-pilot-qa-fixes-2026-12-22`  
**Исходный HEAD до батча:** `5ced8bb2a4fb90fbbaa45758b17e4c70f38647c3`  
**Результат:** 4 PASS_SOURCE / 1 HOLD

Идентификация по `itemId + sourceHash`; номера строк — только навигация.

| Строка ready | Событие | EventPage ID | Вердикт | Результат сверки |
|---:|---|---|---|---|
| 1 | «Dругой Ветер», Красноярск | `2911ea05-9ad6-48f0-a9e7-f06d7a04e4b4` | PASS_SOURCE | Ticketland подтверждает дату, время, 16+, площадку, адрес и анонс 15-летней дискографии. |
| 7 | Evanescence — Synthesis Live | `74ec6c9d-2b35-437b-b900-89b51529f101` | PASS_SOURCE | Ticketland подтверждает, что это показ концертного фильма, а не выступление группы; дата, время, 12+, площадка, адрес и содержание совпадают. |
| 10 | Farewell Orchestra, Alienations, Diploe, Parsec Away | `9d5c3c98-08c7-4ca6-889f-ef91875338b5` | PASS_SOURCE | Ticketland подтверждает дату, время, 18+, адрес и всех четырёх участников. |
| 1 | Friday Night: Betty Boop Lovers & Елена Моисеенко | `d7cd67ed-fc56-4512-b41d-564c1c019fd7` | PASS_SOURCE | Официальная страница клуба подтверждает дату, время, площадку, адрес, цену, музыкальную программу и состав. Возраст не добавлялся. |
| 1 | LIZER, Орёл | `ffe03abe-1141-465f-aa16-d0f58ed239aa` | HOLD | Ticketland называет тур «2027», официальный сайт артиста относит ту же дату к туру «2027/28». Спорное обозначение тура убрано из публичного заголовка и описания; нужен ответ организатора. |

## Источники

- «Dругой Ветер»: [Ticketland](https://krasn.ticketland.ru/kluby/zakrytyy-klub-64-6/drugoy-veter-krasnoyarsk/).
- Evanescence: [Ticketland](https://www.ticketland.ru/vystavochnye-centry/vdnkh-pavilon-11-kazakhstan/evanescence-synthesis-live/), [Ticket4me](https://ticket4me.ru/msk/afisha/evanescence-synthesis-live-549661).
- Тёмный рок-вечер: [Ticketland](https://spb.ticketland.ru/drugoe/fish-fabrique/farewell-orchestra-alienations-diploe-i-parsec-away-v-sankt-peterburge/), [ROLLD](https://rolld.ru/event/farewell-orchestra-alienations-diploe-i-parsec-away-v-sankt-peterburge).
- Friday Night: [Клуб Алексея Козлова](https://kozlovclub.ru/event/friday-night-betty-boop-lovers-elena-moiseenko-20/), [Ticketscloud](https://5cefa815131c0d000f9e9bb5.ticketscloud.org/e/6b20fafad362dad46bd154ce?partner_id=5cefa815131c0d000f9e9bb5).
- LIZER: [Ticketland](https://orel.ticketland.ru/kluby/klub-gerc/lizer-18-sentyabrya-oryol/), [официальный сайт артиста](https://lizer.com/).

## Ограничения

- 51 ранее утверждённая запись и pinned import allowlist не изменялись.
- Ни одна из пяти карточек не добавлена в import allowlist.
- Production и main не затрагивались.
