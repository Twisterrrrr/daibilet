# HOLD-07 — независимая сверка пяти карточек

**PR:** #205  
**Рабочая ветка:** `editorial/rewrite-pilot-qa-fixes-2026-12-22`  
**Исходный HEAD до батча:** `3e7b022d171af4fa74cd783e8ad08db895bb3bb4`  
**Результат:** 5 PASS_SOURCE / 0 HOLD

Идентификация по `itemId + sourceHash`; номера строк — только навигация.

| Строка ready | Событие | EventPage ID | Вердикт | Результат сверки |
|---:|---|---|---|---|
| 1 | Slipknot Russian, Нижний Новгород | `21d33b83-6ad2-4f69-ad73-e226cadb4593` | PASS_SOURCE | Ticketland подтверждает дату, время, 16+, Alcatraz, адрес и tribute-программу. |
| 9 | «АнимациЯ», Сыктывкар | `04a425b5-f8e6-4fe0-8430-b3e6e9654303` | PASS_SOURCE | Ticketland подтверждает дату, время, 16+, клуб «Маяковский», адрес и программу. |
| 11 | «АнимациЯ», Киров | `695bcdba-db4c-41b1-be23-9a74f7245fda` | PASS_SOURCE | Ticketland подтверждает дату, время, 16+, площадку, адрес и программу; Kassir подтверждает двухчасовую продолжительность. |
| 16 | Galper, Санкт-Петербург | `49f29e66-9cc3-4506-99b6-348159e2e477` | PASS_SOURCE | Ticketland подтверждает дату, время, 12+, Union, адрес и музыкальное описание. |
| 17 | 2 этап РКС, Казань | `47fd07ce-e790-4c21-b6b9-357124f63d8b` | PASS_SOURCE | Официальный календарь подтверждает даты и состав этапа. Яндекс Афиша подтверждает билетные условия. Исправлено обобщение детских тарифов: скидка для 8–10 лет относится только к категории «РКС Премиум». |

## Источники

- Slipknot Russian, Нижний Новгород: [Ticketland](https://nnov.ticketland.ru/kluby/klub-alcatraz/1604-slipknot-russian-nizhniy-novgorod-alcatraz/).
- «АнимациЯ», Сыктывкар: [Ticketland](https://komi.ticketland.ru/kluby/klub-mayakovskiy/syktyvkar-kostya-kulyasov-i-gruppa-animaciya-animaciyaonline/).
- «АнимациЯ», Киров: [Ticketland](https://kirov.ticketland.ru/drugoe/muzykalnyy-arbat/kirov-kostya-kulyasov-i-gruppa-animaciya-animaciyaonline/), [Kassir](https://kirov.kassir.ru/koncert/kostya-kulyasov-animatsiya-1).
- Galper: [Ticketland](https://spb.ticketland.ru/drugoe/bar-union/18-aprelya-galper-sankt-peterburg/).
- 2 этап РКС: [Яндекс Афиша](https://afisha.yandex.ru/kazan/sport/2-etap-rks-formula-4-gt4-lada-iskra-cup), [SMP F4](https://smpf4.ru/), [Formula K Russia](https://fkrussia.com/).

## Ограничения

- 51 ранее утверждённая запись и pinned import allowlist не изменялись.
- Ни одна из пяти карточек не добавлена в import allowlist.
- Production и main не затрагивались.
