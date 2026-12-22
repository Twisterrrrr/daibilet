# HOLD-08 — независимая сверка пяти карточек

**PR:** #205  
**Рабочая ветка:** `editorial/rewrite-pilot-qa-fixes-2026-12-22`  
**Исходный HEAD до батча:** `62f20765aeca2aa0c8806a221ff105db977067d5`  
**Результат:** 4 PASS_SOURCE / 1 HOLD

Идентификация по `itemId + sourceHash`; номера строк — только навигация.

| Строка ready | Событие | EventPage ID | Вердикт | Результат сверки |
|---:|---|---|---|---|
| 1 | El Mental — 11 лет и День пельменей | `f614a8ed-fcb0-44dc-8395-c3127c293252` | PASS_SOURCE | Ticketland подтверждает дату, время, Glastonberry, 6+, адрес, описание музыкального формата, welcome и приглашённых представителей фолк-сцены. |
| 9 | Канцлер Ги, Челябинск | `2cc0c00f-754c-45cb-bcc8-21fbf10b8a68` | PASS_SOURCE | Ticketland подтверждает дату, открытие дверей 19:00, начало 20:00, 16+, OZZ и адрес. Убрана общая жанровая биография, не входящая в точный анонс. |
| 11 | Костя Кулясов и «АнимациЯ», Коломна | `72291716-7eba-4bfc-af95-a1cc42764f64` | PASS_SOURCE | Ticketland подтверждает дату, время, 18+, арт-клуб «Хаммер», адрес и программу. |
| 16 | Костя Кулясов и «АнимациЯ», Зеленоград | `8338b764-d353-4e4e-b353-c21c4e200999` | HOLD | Ticketland указывает «Клуб Сова», а Ticketscloud и отдельная карточка Tbank — VIBE. Публичное описание очищено от спорного названия площадки и возраста; требуется подтверждение организатора/Ticketland. |
| 17 | Slipknot Russian, Санкт-Петербург | `5b910744-c6de-48c5-bf97-ed834f993c38` | PASS_SOURCE | Ticketland подтверждает дату, время, 16+, клуб «Ласточка», адрес и tribute-программу. |

## Источники

- El Mental: [Ticketland](https://www.ticketland.ru/kluby/klub-glastonberry/2102-el-mental-11-let/).
- Канцлер Ги: [Ticketland](https://chel.ticketland.ru/kluby/klub-ozz/22-yanvarya-kancler-gi-chelyabinsk/).
- Коломна: [Ticketland](https://www.ticketland.ru/kluby/art-klub-khammer-kolomna/kolomna-kostya-kulyasov-i-gruppa-animaciya-animaciyaonline/).
- Зеленоград: [Ticketland](https://www.ticketland.ru/kluby/klub-sova/zelenograd-kostya-kulyasov-i-gruppa-animaciya-animaciyaonline/), [Ticketscloud](https://5c3dd67567fc0b000fa940e4.ticketscloud.org/e/6b0d80fecbf3f9872cd565eb?partner_id=5b59e4ff6cdb68000fa940e4), [Tbank / Афиша в Городе — точный сеанс](https://www.tbank.ru/gorod/afisha/moscow/concerts/24-04-2027-zelenograd-kostya-kulyasov-i-gruppa-animaciya-animaciya-online-713789/).
- Slipknot Russian: [Ticketland](https://spb.ticketland.ru/kluby/klub-lastochka/2504-slipknot-russian-lastochka-spb/).

## Ограничения

- 51 ранее утверждённая запись и pinned import allowlist не изменялись.
- Ни одна из пяти карточек не добавлена в import allowlist.
- Production и main не затрагивались.
