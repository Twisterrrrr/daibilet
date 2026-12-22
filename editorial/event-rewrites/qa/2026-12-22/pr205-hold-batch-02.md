# HOLD-02 — независимая сверка пяти карточек

**PR:** #205  
**Рабочая ветка:** `editorial/rewrite-pilot-qa-fixes-2026-12-22`  
**Исходный HEAD до батча:** `85937846dbc9843d2da2bdb9129e0f35f30cc880`  
**Результат:** 5 PASS_SOURCE / 0 HOLD

Идентификация по `itemId + sourceHash`. Строки исходных JSONL приведены только для навигации.

| Строка ready | Событие | EventPage ID | Вердикт | Результат сверки |
|---:|---|---|---|---|
| 1 | Последний звонок 2027 «Муз-экспресс» | `acd0a7cb-907c-450a-bd16-40076d749a38` | PASS_SOURCE | Подтверждены «Добрыня», 2 ч 30 мин, DJ, дискотека, тарифы, меню. Исправлено ошибочное 18 июня: актуальная страница показывает 14 мая, 15:05/17:54/20:43. |
| 9 | Последний звонок и выпускной 2027 с фуршетом | `a23cc82f-08ee-40ea-9979-44b6162940ab` | PASS_SOURCE | Подтверждены Крымский мост, 14 мая–2 июля, 12:30/16:00/19:30, три теплохода, 3 часа, минимум 90 человек, объединение групп, меню и цена. |
| 11 | Премиум-выпускной «Александрия», 23–24 июня | `b7fbcfda-1e52-4f8b-b07c-7d6812ff928d` | PASS_SOURCE | Подтверждены расписание, причал №16, 4 часа, программа, меню, рассадка, сопровождающий, адрес и тарифы. |
| 16 | Премиум-выпускной «Александрия», 25–27 июня | `490319d5-b954-4063-99b7-a8822ae04953` | PASS_SOURCE | Те же параметры подтверждены отдельной карточкой именно для дат 25–27 июня; тариф от 10 000 ₽. |
| 17 | «Зимняя серенада», Санкт-Петербург | `dab2106c-743a-4170-b590-3bb44ceb19f5` | PASS_SOURCE | Ticketland и Яндекс Афиша с первоисточником Филармонии подтверждают дату, время, площадку, возраст, длительность, программу и Александра Кашпурина. |

## Источники

- «Муз-экспресс»: [МосФлот — Последний звонок 2027](https://www.mosflot.ru/moskva/progulki-na-teplohode/vypusknoy-i-posledniy-zvonok-na-teplokhode-v-moskve/posledniy-zvonok/).
- Последний звонок и выпускной 2027: [River-Travel](https://river-travel.ru/bilety-na-progulki/poslednij-zvonok-i-vypusknoj/).
- «Александрия», 23–24 июня: [Мегафлот](https://www.megaflot.ru/progulki/premium-vypusknoy-na-teplokhode-aleksandriya-23-24-iyunya-2027).
- «Александрия», 25–27 июня: [Мегафлот](https://www.megaflot.ru/progulki/premium-vypusknoy-na-teplokhode-aleksandriya-25-27-iyunya-2027).
- «Зимняя серенада»: [Ticketland](https://spb.ticketland.ru/koncertnye-zaly/filarmoniya-malyy-zal/zimnyaya-serenada-koncert/), [Яндекс Афиша](https://afisha.yandex.ru/saint-petersburg/concert/zimniaia-serenada).

## Ограничения

- 51 ранее утверждённая запись и pinned import allowlist не изменялись.
- Ни одна из пяти карточек не добавлена в import allowlist.
- Production и main не затрагивались.
