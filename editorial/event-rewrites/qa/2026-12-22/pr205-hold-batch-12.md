# HOLD-12 — независимая сверка пяти карточек

**PR:** #205  
**Рабочая ветка:** `editorial/rewrite-pilot-qa-fixes-2026-12-22`  
**Исходный HEAD до батча:** `0c8890c64b74a5def6ada37b3e08172942445808`  
**Результат:** 5 PASS_SOURCE / 0 HOLD

Идентификация по `itemId + sourceHash`; номера строк — только навигация.

| Строка ready | Событие | EventPage ID | Вердикт | Результат сверки |
|---:|---|---|---|---|
| 1 | Marina, Саратов | `314a6886-1792-4d54-adcc-4e84d2ba5c9c` | PASS_SOURCE | Ticketland подтверждает группу, дату, площадку, 16+, адрес и биографию; Kassir подтверждает 4 ч 30 мин и цену от 1 500 ₽. |
| 7 | Ambient на Тьмаке, Тверь | `862992bb-a275-4ae3-b7e7-2b4168dd94ea` | PASS_SOURCE | Ticketscloud подтверждает время, площадку, Олега Витта, Павла Аргентова и секретного гостя; возраст и адрес не добавлены. |
| 10 | ASYLUM, Москва | `a6b6fc12-cab3-4caa-9900-3a549108a6ff` | PASS_SOURCE | Resident Advisor подтверждает полный lineup 35 артистов, пять шоукейсов, три танцпола, хедлайнеров, дату, окно 23:00–10:00, DEX, адрес и 18+. Полный список артистов восстановлен. |
| 1 | dotla., Москва | `ae3d0548-6a07-44a6-8b19-3dd6b3e7c0f8` | PASS_SOURCE | Ticketland подтверждает дату, время, 16+, площадку, адрес, прежнее название Drug Flash, Марка Шора, Green Day и песни «Снова»/«Тишина». |
| 2 | DRAGON FLY, Тверь | `d897f46c-d81c-40c7-8b1e-ff0acc9cc932` | PASS_SOURCE | Афиша и Ticketscloud подтверждают дату, время, 16+, Big Ben, адрес, программу, мастер-класс и полный состав с инструментами. |

## Источники

- Marina: [Ticketland](https://sarat.ticketland.ru/kluby/klub-machine-head-saratov/08-04-27-marina-saratov-machine-head/), [Kassir](https://saratov.kassir.ru/koncert/marina-5).
- Ambient на Тьмаке: [Ticketscloud](https://tverkassa.ticketscloud.org/e/6b24741178918f9011134060?partner_id=5d3f4324c79630d4e61863a1).
- ASYLUM: [Resident Advisor](https://ra.co/events/2606457), [Ticketland](https://www.ticketland.ru/kluby/dex/asylum-asaylum-1/).
- dotla.: [Ticketland](https://www.ticketland.ru/drugoe/stereo-people-ul-novoslobodskaya/dotla-25-aprelya-moskva/).
- DRAGON FLY: [Афиша](https://www.afisha.ru/concert/dragon-fly-irlandskie-melodii-i-tancy-6064004/), [Ticketscloud](https://tverkassa.ticketscloud.org/e/6b25073a6da22fea189dd6a3?partner_id=5d3f4324c79630d4e61863a1).

## Ограничения

- 51 ранее утверждённая запись и pinned import allowlist не изменялись.
- Ни одна из пяти карточек не добавлена в import allowlist.
- Production и main не затрагивались.
