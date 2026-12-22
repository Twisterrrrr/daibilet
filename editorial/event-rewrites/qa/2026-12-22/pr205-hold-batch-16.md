# HOLD-16 — независимая сверка пяти карточек

**PR:** #205  
**Рабочая ветка:** `editorial/rewrite-pilot-qa-fixes-2026-12-22`  
**Исходный HEAD до финальной фиксации батча:** `1a00be937544b76561770d7876706ed336cccaa7`  
**Результат:** 5 PASS_SOURCE / 0 HOLD

| Город / событие | Дата и время | Вердикт | Результат |
|---|---|---|---|
| LIZER, Кемерово | 31.10.2027, 19:00 | PASS_SOURCE | Qtickets прямо называет тур «2027/28»; площадка «Эфир», 12+, адрес и цена подтверждены. |
| LIZER, Нижний Новгород | 05.11.2027, 19:00 | PASS_SOURCE | Qtickets прямо называет тур «2027/28»; PREMIO, 12+, адрес и цена подтверждены. |
| LIZER, Казань | 06.11.2027, 19:00 | PASS_SOURCE | Qtickets прямо называет тур «2027/28»; WERK, 12+, адрес и цена подтверждены. |
| LIZER, Чебоксары | 07.11.2027, 19:00 | PASS_SOURCE | Qtickets прямо называет тур «2027/28»; SK, 12+, адрес и цена подтверждены. |
| LOW SIGNAL — Dubstep Night, Санкт-Петербург | 03.01.2027, 23:50 | PASS_SOURCE | Ticketland подтверждает ночной формат 3–4 января, Ионотеку, 18+, адрес и музыкальное описание. |

Все четыре LIZER-карточки согласуются с официальным обозначением тура «2027/28» на Qtickets и в расписании артиста. В отличие от Ticketland-карточек из предыдущих батчей, здесь нет расхождения в названии тура.

## Источники

- [LIZER, Кемерово — Qtickets](https://kemerovo.qtickets.events/272775-unikalnyy-kontsert-lizer-2027)
- [LIZER, Нижний Новгород — Qtickets](https://nnovgorod.qtickets.events/272863-unikalnyy-kontsert-lizer-2027-v-nizhnem-novgorode)
- [LIZER, Казань — Qtickets](https://kazan.qtickets.events/272864-unikalnyy-kontsert-lizer-2027)
- [LIZER, Чебоксары — Qtickets](https://cheboksary.qtickets.events/272865-unikalnyy-kontsert-lizer-2027)
- [Официальный сайт LIZER](https://lizer.com/)
- [LOW SIGNAL — Ticketland](https://spb.ticketland.ru/drugoe/ionoteka/low-signal-dubstep-night/)

## Ограничения

- 51 ранее утверждённая запись и pinned import allowlist не изменялись.
- Ни одна из пяти карточек не добавлена в import allowlist.
- Production и main не затрагивались.
