# HOLD-10 — независимая сверка пяти карточек

**PR:** #205  
**Рабочая ветка:** `editorial/rewrite-pilot-qa-fixes-2026-12-22`  
**Исходный HEAD до батча:** `9be56b6951d6a76c4e28780392d1eb86b389908c`  
**Результат:** 4 PASS_SOURCE / 1 HOLD

Идентификация по `itemId + sourceHash`; номера строк — только навигация.

| Строка ready | Событие | EventPage ID | Вердикт | Результат сверки |
|---:|---|---|---|---|
| 1 | «АнимациЯ», Белгород | `223f5d67-c419-445e-bea6-8a87a3c5061c` | HOLD | Ticketland в одной карточке одновременно указывает 30 января 2027 и «встречаемся 18 декабря». Дата убрана из публичного текста; требуется исправление источника. |
| 9 | «АнимациЯ», Серпухов | `51165cbc-6a31-46d5-83a5-d4a2299da27c` | PASS_SOURCE | Ticketland подтверждает дату, время, 16+, Old Grange, адрес и программу. |
| 11 | 4 этап РКС | `54c21cd1-44bb-4983-9676-ef953fb6da9b` | PASS_SOURCE | Ticketland подтверждает билетный сеанс 7 августа 10:00, возраст, автодром, классы, дополнительные активности и стартовую решётку; SMP F4 подтверждает этап 7–8 августа. |
| 16 | «451 градус по Фаренгейту», Екатеринбург | `ff0fba21-bc8e-4f7e-96a8-addb1f1d1929` | PASS_SOURCE | Ticketland подтверждает дату, время, 6+, площадку, адрес и «по мотивам романа». Неподтверждённые для этого сеанса имена актёров/режиссёра удалены. |
| 17 | 4n Way, Воронеж | `6ca2bf0e-5b27-466f-9ac2-0ba5b2c58be9` | PASS_SOURCE | Ticketland подтверждает дату, время, 16+, клуб «12» и адрес; Яндекс Афиша подтверждает туровый контекст. |

## Источники

- Белгород: [Ticketland — дата 30.01.2027](https://belgorod.ticketland.ru/kluby/klub-chasy/30012027-belgorod-kostya-kulyasov-i-gruppa-animaciya-animaciyaonline/), [Ticketland — карточка с конфликтующей строкой](https://belgorod.ticketland.ru/kluby/klub-chasy/belgorod-kostya-kulyasov-i-gruppa-animaciya-animaciyaonline/), [Stage On](https://www.stageon.ru/event/cms449hcu035mwbwg4ghqb2r2).
- Серпухов: [Ticketland](https://www.ticketland.ru/drugoe/irlandskiy-pab-old-grange/300420267-serpukhov-kostya-kulyasov-i-gruppa-animaciya-animaciyaonline/).
- 4 этап РКС: [Ticketland](https://www.ticketland.ru/sportivnye-kompleksy/avtodrom-moscow-raceway/4-etap-rks-formula-4-gt4-gt3-lada-iskra-cup/), [SMP F4](https://smpf4.ru/).
- «451 градус по Фаренгейту»: [Ticketland](https://ekb.ticketland.ru/doma-kultury/kulturno-dosugovyy-centr-druzhba/451-gradus-po-farengeytu-1/).
- 4n Way: [Ticketland](https://voronezh.ticketland.ru/kluby/klub-fabrika/4n-way-1/), [Яндекс Афиша](https://afisha.yandex.ru/voronezh/concert/4n-way-tour).

## Ограничения

- 51 ранее утверждённая запись и pinned import allowlist не изменялись.
- Ни одна из пяти карточек не добавлена в import allowlist.
- Production и main не затрагивались.
