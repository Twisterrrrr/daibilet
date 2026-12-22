# HOLD-03 — независимая сверка пяти карточек

**PR:** #205  
**Рабочая ветка:** `editorial/rewrite-pilot-qa-fixes-2026-12-22`  
**Исходный HEAD до батча:** `d28aec8cd26ca95792b1c2e4822dfbc91752fe13`  
**Результат:** 5 PASS_SOURCE / 0 HOLD

Идентификация по `itemId + sourceHash`; номера строк — только навигация.

| Строка ready | Событие | EventPage ID | Вердикт | Результат сверки |
|---:|---|---|---|---|
| 1 | «Новогоднее приветствие», Николай Попов | `7287213b-1743-4143-82be-5f18d320a539` | PASS_SOURCE | Ticketland подтверждает дату, время, 12+, флейтиста, пианистку, авторскую программу, фуршет, чай/кофе/сладости и адрес. |
| 9 | «ОГЭ по ЛИТРЕ» | `d3285238-ad6b-4eec-b0e6-f364539170ab` | PASS_SOURCE | Синопсис конкретного сеанса совпадает с Ticketscloud, Яндекс Афишей и другими event-specific листингами. Альтернативная расширенная версия с дополнительной сюжетной линией исключена. |
| 11 | «Рок-хиты MTV», 14 января | `6592d8dc-9e4b-4c39-8be6-f8c1b2568e51` | PASS_SOURCE | Douglas и ROLLD подтверждают дату, время, 12+, площадку, адрес, вокалистов и программу. |
| 16 | «Рок-хиты MTV», 30 декабря | `8c1d1554-d351-48fc-9921-4f82c1e662b7` | PASS_SOURCE | Ticketland и Kassir подтверждают дату, время, 16+, площадку, адрес и программу. |
| 17 | «У нас в Пютюрбюрге» | `3ce6bc55-cbc0-4cf8-ab09-b2c6bb3c3066` | PASS_SOURCE | Ticketscloud подтверждает дату, место, адрес, цену, семь рассказов Чехова, романсы, рояль, Надежду Алексееву и предспектакльное знакомство с квартирой Бенуа. |

## Источники

- «Новогоднее приветствие»: [Ticketland](https://spb.ticketland.ru/drugoe/muzykalnyy-salon-klassika-bez-granic/novogodnee-privetstvie-nikolay-popov-fleyta/).
- «ОГЭ по ЛИТРЕ»: [Ticketscloud](https://5b813a2bbca8ac000b3a3fd2.ticketscloud.org/e/6af591d6a7d7ca0bcf52592a?partner_id=5b813a2bbca8ac000b3a3fd2), [Яндекс Афиша](https://afisha.yandex.ru/saint-petersburg/theatre_show/oge-po-litre), [театр «Синий Сарафан»](https://bluesarafanteatr.ru/page/oge_po_litre).
- «Рок-хиты MTV», 14 января: [Douglas](https://douglasbar.ru/events/mtv2027/), [ROLLD](https://rolld.ru/event/rok-khity-mtv-v-stile-rok-ogonek-staryi-novyi-god).
- «Рок-хиты MTV», 30 декабря: [Ticketland](https://spb.ticketland.ru/drugoe/zodchiy/rok-khity-mtv-prednovogodniy-shou-koncert/), [Kassir](https://spb.kassir.ru/koncert/rok-hityi-mtv-prednovogodniy-shou-kontsert).
- «У нас в Пютюрбюрге»: [Ticketscloud](https://kupit-bilet-online.ticketscloud.org/e/6b0a9eeecbf71135c5b81ebb?partner_id=5b59e4ff6cdb68000cc05263).

## Ограничения

- 51 ранее утверждённая запись и pinned import allowlist не изменялись.
- Ни одна из пяти карточек не добавлена в import allowlist.
- Production и main не затрагивались.
