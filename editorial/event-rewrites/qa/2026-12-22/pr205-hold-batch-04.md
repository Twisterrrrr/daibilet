# HOLD-04 — независимая сверка пяти карточек

**PR:** #205  
**Рабочая ветка:** `editorial/rewrite-pilot-qa-fixes-2026-12-22`  
**Исходный HEAD до батча:** `432737a51ca99f39b3d348b90a85f8b83c26fa4b`  
**Результат:** 5 PASS_SOURCE / 0 HOLD

Идентификация по `itemId + sourceHash`; номера строк — только навигация.

| Строка ready | Событие | EventPage ID | Вердикт | Результат сверки |
|---:|---|---|---|---|
| 1 | «Трэшмания», Санкт-Петербург | `e46aa2d5-b7a2-4f1e-a705-8a6e99652d8e` | PASS_SOURCE | Ticketland подтверждает дату, время, 18+, площадку, адрес и формат мош/сёркл-пит. |
| 9 | Б.А.У., Томск | `9d48bd88-432c-4380-88a0-07214227b71a` | PASS_SOURCE | Ticketland подтверждает дату, время, 18+, площадку, адрес и туровую программу; условность появления нового басиста сохранена. |
| 11 | Костя Кулясов и «АнимациЯ», Раменское | `c05f0ab7-59ee-41da-aee4-7c23d35dbe5e` | PASS_SOURCE | Ticketland подтверждает дату, время, 16+, Art House, адрес и программу «Все хиты». |
| 16 | 1 этап РКС | `acd10b6f-fc95-4ed7-bc00-8d125a479eab` | PASS_SOURCE | Ticketland подтверждает билетный сеанс 22 мая 10:00, классы гонок, 0+, экскурсии и отдельную категорию для стартовой решётки; официальные SMP F4/Formula K подтверждают этап 22–23 мая. Детские тарифы не добавлялись. |
| 17 | ШТЫКНОЖ — «Звёздная Пыль» | `91f7bf1f-de4e-4ae0-b7e0-b1142617045e` | PASS_SOURCE | Ticketland подтверждает дату, 16+, клуб, адрес и исходный анонс. 19:00 — время открытия дверей, не время начала выступления. |

## Источники

- «Трэшмания»: [Ticketland](https://spb.ticketland.ru/kluby/klub-zoccolo-20/0801-treshmaniya-cokol-20-spb/).
- Б.А.У., Томск: [Ticketland](https://tomsk.ticketland.ru/kluby/rok-bar-varyag/bau-tomsk/).
- «АнимациЯ», Раменское: [Ticketland](https://www.ticketland.ru/drugoe/art-house/ramenskoe-kostya-kulyasov-i-gruppa-animaciya-animaciyaonline/).
- 1 этап РКС: [SMP F4](https://smpf4.ru/), [Formula K Russia](https://fkrussia.com/novosti/gonki/smp-f4-2027/), [Ticketland](https://www.ticketland.ru/sportivnye-kompleksy/avtodrom-moscow-raceway/1-etap-rks-formula-4-gt4-gt3-lada-iskra-cup/).
- ШТЫКНОЖ: [Ticketland](https://spb.ticketland.ru/kluby/klub-lastochka/1001-shtyknozh-zvyozdnaya-pyl/).

## Ограничения

- 51 ранее утверждённая запись и pinned import allowlist не изменялись.
- Ни одна из пяти карточек не добавлена в import allowlist.
- Production и main не затрагивались.
