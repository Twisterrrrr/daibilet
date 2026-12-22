# HOLD-15 — независимая сверка пяти LIZER-карточек

**PR:** #205  
**Рабочая ветка:** `editorial/rewrite-pilot-qa-fixes-2026-12-22`  
**Исходный HEAD до батча:** `9b77f678416053d54260b128f10ac28445ef9e70`  
**Результат:** 3 PASS_SOURCE / 2 HOLD

| Город | Дата | Источники | Вердикт | Результат |
|---|---|---|---|---|
| Тула | 22.01.2028 | Яндекс Афиша, официальный сайт LIZER | PASS_SOURCE | Дата, 19:00, Mini by Concert Hall, 12+, адрес и тур 2027/28 согласованы. |
| Смоленск | 23.01.2028 | Яндекс Афиша, официальный сайт LIZER | PASS_SOURCE | Дата, 19:00, 1865, 12+, адрес и тур 2027/28 согласованы. |
| Пермь | 24.10.2027 | Ticketland, Афиша Города, официальный сайт LIZER | HOLD | Ticketland прямо пишет «тур 2027», официальный сайт — «2027/28». Спорная маркировка удалена из публичного текста. |
| Томск | 29.10.2027 | Qtickets, официальный сайт LIZER | PASS_SOURCE | Qtickets прямо называет тур «2027/28»; дата, 19:00, FACE, 12+, адрес и цена подтверждены. |
| Ижевск | 03.10.2027 | Ticketland, официальный сайт LIZER | HOLD | Ticketland прямо пишет «тур 2027», официальный сайт — «2027/28». Спорная маркировка удалена из публичного текста. |

## Источники

- Тула: [Яндекс Афиша](https://afisha.yandex.ru/tula/concert/lizer-tour), [официальный сайт LIZER](https://lizer.com/).
- Смоленск: [Яндекс Афиша](https://afisha.yandex.ru/smolensk/concert/lizer-tour), [официальный сайт LIZER](https://lizer.com/).
- Пермь: [Ticketland](https://perm.ticketland.ru/kluby/klub-svoboda-concert-hall/lizer-24-oktyabrya-perm/), [Афиша Города](https://perm.afishagoroda.ru/events/lizer-2027), [официальный сайт LIZER](https://lizer.com/).
- Томск: [Qtickets](https://tomsk.qtickets.events/272871-unikalnyy-kontsert-lizer-2027), [официальный сайт LIZER](https://lizer.com/).
- Ижевск: [Ticketland](https://izhevsk.ticketland.ru/kluby/klub-pepelac/lizer-3-oktyabrya-izhevsk/), [официальный сайт LIZER](https://lizer.com/).

## Ограничения

- 51 ранее утверждённая запись и pinned import allowlist не изменялись.
- Ни одна из пяти карточек не добавлена в import allowlist.
- Production и main не затрагивались.
