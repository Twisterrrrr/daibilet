# HOLD-01 — независимая сверка пяти карточек

**PR:** #205  
**Рабочая ветка:** `editorial/rewrite-pilot-qa-fixes-2026-12-22`  
**Исходный HEAD до батча:** `e07bdd037f2eb62e86fe1c71545d750f1b776bb5`  
**Результат:** 3 PASS_SOURCE / 2 HOLD

Порядок: исходное описание из `ready/batch-001.jsonl` → текущий рерайт → независимая сверка по исходнику и точной странице организатора/билетного оператора. Идентификация записей выполнялась по `itemId + sourceHash`; номера строк исходного файла приведены только для навигации.

## Итоги

| Строка ready | Событие | EventPage ID | Вердикт | Причина |
|---:|---|---|---|---|
| 1 | «Контент завод», Омск | `aefc202a-bf94-4343-b659-03689394c250` | HOLD | В исходной карточке конфликтуют адреса Масленникова, 134 и Комарова, 6/1. В рерайт возвращена дегустация крио-мороженого. Адрес не публикуется до разрешения конфликта. |
| 9 | «Императрица», Москва | `4262f526-959d-44df-85ad-0ad8254d08e2` | PASS_SOURCE | Точная страница Gorbilet подтверждает музыку, круговой маршрут, ресторан, посадку за 30 минут, рассадку и правило своего алкоголя. |
| 11 | «Муз-экспресс», Москва | `cc975eb7-32c9-4b14-98fc-d361d37f4e2a` | PASS_SOURCE | Официальная страница МосФлота подтверждает теплоход, 2,5 часа, дискотеку, тарифы и питание. Дата и время конкретного рейса не выдумывались. |
| 16 | «Новогоднее настроение», Москва | `27febeb7-579f-45ec-b3b3-f24f4db71d50` | PASS_SOURCE | Официальная страница МосФлота подтверждает маршрут, суда, отдельные столики, ресторан/бар, тарифы и ограничения на свою еду/алкоголь. |
| 17 | Ночной выпускной «Ривьера», Москва | `fe8e5e0e-9fcd-43ee-933e-17062237c789` | HOLD | Содержание ночной программы подтверждено, но исходный slug указывает 2026 год и 13:00, тогда как текущая страница — ночной рейс. Год/даты EventPage требуют разрешения. |

## Источники

- «Контент завод»: [Ticketscloud](https://5b59e4ff6cdb68000cc05263.ticketscloud.org/e/6acf783a7641db2d5f7fc5ce?partner_id=5b59e4ff6cdb68000cc05263), [Kassir](https://omsk.kassir.ru/detyam/trk-mayak-moll-interaktiviti-park-gugol_boom/kontent-zavod-4407_2026-12-22).
- «Императрица»: [Gorbilet](https://gorbilet.ru/msk/actions/vechernjaja-progulka-na-teplohode-imperatritsa-s-muzykalnym-soprovozhdeniem/).
- «Муз-экспресс»: [МосФлот](https://www.mosflot.ru/moskva/progulki-na-teplohode/vypusknoy-vecher-na-teplokhode-v-moskve/).
- «Новогоднее настроение»: [МосФлот](https://www.mosflot.ru/moskva/progulki-na-teplohode/novogodnee-nastroenie-elektrohod-kitay-gorod/).
- «Ривьера»: [МосФлот](https://www.mosflot.ru/moskva/progulki-na-teplohode/nochnoj-vypusknoj-na-teplohode-rivera/), [RiverMoscow](https://rivermoscow.ru/catalog/graduation/graduation-ship-riviera-night).

## Ограничения

- 51 ранее утверждённая запись и pinned import allowlist не изменялись.
- Ни одна из пяти карточек не добавлена в import allowlist.
- HOLD не превращён в PASS только на основании похожей страницы организатора.
- Production и main не затрагивались.
