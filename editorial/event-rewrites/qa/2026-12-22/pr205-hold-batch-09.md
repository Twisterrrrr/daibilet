# HOLD-09 — независимая сверка пяти карточек

**PR:** #205  
**Рабочая ветка:** `editorial/rewrite-pilot-qa-fixes-2026-12-22`  
**Исходный HEAD до батча:** `e85e95ef41048d4e12508d0c880dbbfb2c3f4564`  
**Результат:** 4 PASS_SOURCE / 1 HOLD

Идентификация по `itemId + sourceHash`; номера строк — только навигация.

| Строка ready | Событие | EventPage ID | Вердикт | Результат сверки |
|---:|---|---|---|---|
| 1 | ChipaChip, Брянск | `5bcacc82-8e48-484f-b99c-0ae66268148c` | HOLD | В карточке и заголовке Брянск, но тело исходного анонса содержит «Вологда — не пропусти». Город и адрес убраны из описания; требуется исправление источника. |
| 9 | Жека Басотский, Чита | `8de9dabe-0faa-4056-931d-3533b9b2ac19` | PASS_SOURCE | ROLLD подтверждает 18:30 Meet&Greet, 19:10 общий вход и 20:00 начало. Сохранено 19:10, а не 19:00 из шапки карточки. |
| 11 | Костя Кулясов и «АнимациЯ», Ульяновск | `4cb85261-fd52-4aae-8877-4d454bb55722` | PASS_SOURCE | Ticketland и Kassir подтверждают дату, время, 16+, адрес, двухчасовую длительность и программу. Исходник подтверждает, что это третья встреча в серии. |
| 16 | 3 этап РКС, «Игора Драйв» | `2870a5bc-7b04-4d9d-8fa4-efea8d552986` | PASS_SOURCE | Ticketland подтверждает сеанс 3 июля 10:00 и классы; SMP F4 подтверждает даты этапа 3–4 июля. Отдельная категория для стартовой решётки указана в билетной карточке. |
| 17 | Metal-корпоратив Dark Secret Love | `8d2d4552-ac3e-4e5e-ae91-6a3cfa5ebe58` | PASS_SOURCE | Ticketland и Rupor подтверждают дату, время дверей/начала, возраст, адрес и четыре группы «большой четвёрки». |

## Источники

- ChipaChip: [ROLLD](https://rolld.ru/event/25-11-chipachip-bryansk), [Ticketland](https://www.ticketland.ru/kluby/koncert-holl-tsenzura/2511-chipachip-bryansk/).
- Жека Басотский: [ROLLD](https://rolld.ru/event/27-04-zheka-basotskii-chita), [Tbank](https://www.tbank.ru/gorod/afisha/chita/concerts/zheka-basotskiy-722132/), [Ticketland](https://chita.ticketland.ru/kluby/harats-republic/2704-zheka-basotskiy-chita/).
- Ульяновск: [Ticketland](https://ulsk.ticketland.ru/kluby/rzhavyy-klyuch/kostya-kulyasov-i-gruppa-animaciya-animaciyaonline-ulyanovsk/), [Kassir](https://ulyanovsk.kassir.ru/koncert/kostya-kulyasov-12).
- 3 этап РКС: [Ticketland](https://spb.ticketland.ru/drugoe/avtodrom-igora-drayv/3-etap-rks-formula-4-gt4-gt3-lada-iskra-cup/), [SMP F4](https://smpf4.ru/).
- Metal-корпоратив: [Ticketland](https://krasnodar.ticketland.ru/kluby/bar-the-rock-bar-krasnodar/30-dekabrya-metal-korporativ-ot-dark-secret-love/), [Rupor Events](https://rupor.events/event/2026-12-30-the-rock-bar-30-dekabria-metal-korpora).

## Ограничения

- 51 ранее утверждённая запись и pinned import allowlist не изменялись.
- Ни одна из пяти карточек не добавлена в import allowlist.
- Production и main не затрагивались.
