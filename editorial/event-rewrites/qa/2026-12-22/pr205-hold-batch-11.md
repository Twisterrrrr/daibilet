# HOLD-11 — независимая сверка пяти карточек 4n Way

**PR:** #205  
**Рабочая ветка:** `editorial/rewrite-pilot-qa-fixes-2026-12-22`  
**Исходный HEAD до батча:** `298864cf0746b3798a1d5b7b0c4c0472dcfb6d5a`  
**Результат:** 5 PASS_SOURCE / 0 HOLD

Все пять карточек — разные городские сеансы одного тура. У них совпадает исходный `sourceHash`, но разные `itemId` и `eventPageId`; каждая сверена отдельно и не объединялась.

| Строка ready | Город | Дата и время | Площадка | EventPage ID | Вердикт |
|---:|---|---|---|---|---|
| 1 | Екатеринбург | 21.03.2027, 18:00 | «Фабрика» | `9f37b6dc-3174-4483-89cf-86af74123ab6` | PASS_SOURCE |
| 9 | Казань | 12.03.2027, 18:00 | Drink Mall Korston | `6aae0f24-e040-43b3-a434-175608439f3f` | PASS_SOURCE |
| 11 | Краснодар | 06.03.2027, 18:00 | «Мишкин Мишкин» | `bbcdc848-4897-4033-8466-569cbfbf13b5` | PASS_SOURCE |
| 16 | Нижний Новгород | 14.03.2027, 18:00 | Nenavist' | `3cb4e11e-358a-4961-a3d6-ceeb755498eb` | PASS_SOURCE |
| 17 | Новосибирск | 19.03.2027, 18:00 | «Подземка» | `80225c31-83f2-4def-9fb5-67a61b7442d0` | PASS_SOURCE |

Ticketland на каждой отдельной странице подтверждает дату, время, площадку, город, возраст 16+ и короткий анонс сольного концерта 4n Way. Адреса в карточках отсутствуют и в описания не добавлялись.

## Источники

- [Екатеринбург — Ticketland](https://ekb.ticketland.ru/kluby/klub-fabrika/4n-way-1/)
- [Казань — Ticketland](https://kzn.ticketland.ru/kluby/klub-fabrika/4n-way-1/)
- [Краснодар — Ticketland](https://krasnodar.ticketland.ru/kluby/klub-fabrika/4n-way-1/)
- [Нижний Новгород — Ticketland](https://nnov.ticketland.ru/kluby/klub-fabrika/4n-way-1/)
- [Новосибирск — Ticketland](https://nsk.ticketland.ru/kluby/klub-fabrika/4n-way-1/)

## Ограничения

- 51 ранее утверждённая запись и pinned import allowlist не изменялись.
- Ни одна из пяти карточек не добавлена в import allowlist.
- Production и main не затрагивались.
