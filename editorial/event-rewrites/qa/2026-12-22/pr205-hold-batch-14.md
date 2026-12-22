# HOLD-14 — независимая сверка пяти LIZER-карточек

**PR:** #205  
**Рабочая ветка:** `editorial/rewrite-pilot-qa-fixes-2026-12-22`  
**Исходный HEAD до батча:** `3d31d50c7016cf9db73f8fbaa8ea579ca3fe6c4a`  
**Результат:** 3 PASS_SOURCE / 2 HOLD

Все пять карточек проверены отдельно по `itemId + sourceHash`.

| Город | Дата | Источник события | Вердикт | Причина |
|---|---|---|---|---|
| Краснодар | 19.11.2027 | Qtickets | PASS_SOURCE | Страница прямо называет тур LIZER «2027/28»; дата, время, 12+, VPISKA, адрес и цена подтверждены. |
| Липецк | 19.09.2027 | Ticketland | HOLD | Ticketland называет тур «2027», официальный сайт артиста — «2027/28». Спорное обозначение убрано из публичного текста. |
| Киров | 02.10.2027 | Ticketland | HOLD | Та же разница в названии тура: «2027» против «2027/28». Спорное обозначение убрано из публичного текста. |
| Ростов-на-Дону | 20.11.2027 | Qtickets | PASS_SOURCE | Страница прямо называет тур LIZER «2027/28»; дата, время, 12+, «Родня», адрес и цена подтверждены. |
| Воронеж | 21.11.2027 | Qtickets | PASS_SOURCE | Страница прямо называет тур LIZER «2027/28»; дата, время, 12+, DIESEL, адрес и цена подтверждены. |

Официальный сайт артиста включает все пять городов в расписание тура 2027/28. Для трёх Qtickets-карточек это обозначение совпадает с заголовком и текстом билетной страницы. Для Липецка и Кирова Ticketland пока сохраняет отдельную маркировку «2027», поэтому эти две записи не пропускаются автоматически.

## Источники

- Краснодар: [Qtickets](https://krasnodar.qtickets.events/272867-unikalnyy-kontsert-lizer-2027), [официальный сайт LIZER](https://lizer.com/).
- Липецк: [Ticketland](https://lipetsk.ticketland.ru/teatry/krk-megapolis-lipeck/lizer-19-sentyabrya-lipeck/), [официальный сайт LIZER](https://lizer.com/).
- Киров: [Ticketland](https://kirov.ticketland.ru/kluby/mr-green/lizer-2-oktyabrya-kirov/), [официальный сайт LIZER](https://lizer.com/).
- Ростов-на-Дону: [Qtickets](https://rostovdon.qtickets.events/272868-unikalnyy-kontsert-lizer-2027-v-rostove), [официальный сайт LIZER](https://lizer.com/).
- Воронеж: [Qtickets](https://voronezh.qtickets.events/272870-unikalnyy-kontsert-lizer-2027), [официальный сайт LIZER](https://lizer.com/).

## Ограничения

- 51 ранее утверждённая запись и pinned import allowlist не изменялись.
- Ни одна из пяти карточек не добавлена в import allowlist.
- Production и main не затрагивались.
