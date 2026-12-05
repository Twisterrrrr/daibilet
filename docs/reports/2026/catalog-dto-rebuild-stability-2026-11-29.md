# DTO-пересборка каталога: стабильность и инструментирование - 29.11.2026

## Резюме

Read-only проверка production от 28.11.2026 (20:00-22:16 UTC) показала:

- после `e02b7dc` новых OOM-kill в просмотренном периоде не было;
- из 12 последних запусков DTO-пересборки 3 завершились успешно, 9 остановились по `status=124` на лимите 180 секунд;
- успешные сборки занимали 49-130 секунд;
- последний запуск достиг пика 2,5 ГиБ и использовал около 750 МиБ swap; в CPU/RAM-сэмплах во время неудачных запусков свободный swap временами опускался до нуля;
- последний успешно записанный snapshot на момент проверки имел возраст около 54 минут, то есть превысил alert-порог 16 минут.

Старая версия snapshot не повреждается: запись выполняется через временный файл и атомарное переименование. API продолжает отдавать старый snapshot и после `staleUntil`; это режим Soft-SWR, а не сигнал актуальности. Изменение политики выдачи в этой итерации не выполняется.

За первые 13 запусков с production-инструментированием к 08:34 UTC 29.11 четыре systemd-wrapper попытки получили `status=124`: три оборвались до публикации, а одна (`dto-1378153`) сначала успешно записала snapshot и событие `attempt_result=ok`, но процесс не завершился до общего timeout 180 секунд. Поэтому outcome внутреннего rebuild и код завершения systemd учитываются раздельно: 9 из 13 полностью успешны, 3 не опубликовали snapshot, 1 опубликовал snapshot, но wrapper завершился timeout.

## Где измеряем

Локальная реализация на ветке `codex/dto-rebuild-observability-20261129` добавляет структурированные JSON-события в логи worker/API. Для каждого этапа пишутся `runId`, длительность, CPU user/system, стартовая/конечная память и sampled peak RSS/heap/external/arrayBuffers.

Этапы:

1. `sql_catalog_rows` - основной SQL каталога, число строк результата.
2. `sql_pinned_event_ids` - выборка закреплённых событий.
3. `collect_city_hubs`, `map_catalog_rows`, `group_dedupe_filter` - CPU-этапы подготовки карточек.
4. `sql_review_aggregates_N` и `ratings` - длительность каждой SQL-порции отзывов и общее обогащение карточек.
5. `sql_eventpage_slug_resolution`, `sql_eventpage_peer_city_counts`, `sql_eventpage_indexability`, `eventpage_slugs` - SQL и полное обогащение EventPage.
6. `serialize_indexes`, `adopt_memory_cache`, `write_disk_snapshot` - построение индексов и обновление кэша.
7. `load_previous_snapshot`, `measure_sessions_json_bytes`, `serialize_snapshot_json`, `write_temporary_file`, `atomic_rename` - внутренние этапы публикации JSON.

При длительной фазе worker пишет heartbeat каждые 15 секунд. Если процесс будет убит по таймауту, последняя незавершённая фаза и её накопленный sampled peak останутся в логе. Точность peak ограничена частотой семплирования 100 мс и событиями event loop; это не системный максимум RSS.

SQL-метрика измеряет время от вызова Prisma до получения/декодирования результата. В неё входят ожидание пула соединений и передача результата, поэтому она показывает узкое место вызова приложения, но не изолированное серверное execution time. Параметры и текст SQL в метрики не выводятся. Для дальнейшего разделения времени БД нужны безопасная статистика PostgreSQL или `EXPLAIN` на копии данных.

Worker записывает возраст предыдущего snapshot при старте, исход и длительность попытки, возраст и размер опубликованного snapshot, число catalog items, представленных Event-групп и слотов. Таймаут в shell-wrapper получает явную строку с `status`, временем выполнения и возрастом прошлого snapshot. Успешно построенный в памяти каталог больше не считается успешным запуском, если snapshot не был опубликован: CLI вернёт ненулевой код, а старый файл останется целым.

При запросах к API, но не чаще одного раза за пять минут, пишется диагностическое событие, если каталог выдаётся после `staleUntil`: возраст snapshot, `builtAt`, количество catalog items, Event-групп и слотов, режим rebuild. Данные продолжают отдаваться по прежнему Soft-SWR правилу.

## Покупка и свежесть данных

Карточки каталога получают из DTO-snapshot даты, цену, наличие/статус предложения, счётчики слотов и URL/идентификатор поставщика (`public-catalog-list-item.ts`). Значит, эти поля могут быть устаревшими при просроченном snapshot. UI также блокирует часть CTA по статусу и `vacant=0` из этого payload.

Публичная страница события использует отдельный DB-backed loader `public-event.dto.ts` с собственным коротким in-process cache, а не shared catalog snapshot.

Покупка остаётся widget-first: Ticketscloud запускается через vendor `tcwidget.js`, Teplohod - через их widget.js/checkout iframe. DAIBILET перед показом CTA не делает отдельную server-side проверку остатков или окончательной цены. Поэтому stale snapshot может дать старую цену/дату или ошибочно заблокировать/разрешить переход; окончательные цена и доступность должны подтверждаться поставщиком в его checkout. Поведение конкретных поставщиков следует подтвердить отдельным smoke перед изменением пользовательских правил.

## Границы и статус

- Изменения касаются только логов и распознавания факта публикации snapshot.
- SQL, grouping/dedupe, формат snapshot, лимит 180 секунд и cgroup лимиты не меняются.
- Atomic write и anomaly guard сохранены.
- Prisma schema не менялась. Инструментирование выпущено на production коммитом `e4ffc6e94162c0ceb725cdd678499aba6dc5a39f` через workflow Deploy MSK web.
- Backend typecheck прошёл после локального `pnpm db:generate`.
- Целевой тест атомарной публикации snapshot: 5/5; backend typecheck прошёл. Полный backend test suite не запускался.

## Первые пять production-запусков после выпуска

Запуски `dto-1364565`-`dto-1382732` прошли по timer каждые 8 минут 29.11.2026. Все пять опубликовали snapshot и записали `outcome=ok`, `diskWriteOk=true`; 3 817-3 818 карточек, около 8 218 представленных Event-групп и 33 495-33 500 учтённых сеансов. Однако `dto-1378153` после публикации оставался жить, и shell-wrapper завершил его по таймауту: из пяти запусков четыре имеют чистый service exit, один завершился `124` уже после успешной публикации. Это не сбой атомарной записи, но это всё равно неуспешный systemd job.

| Метрика | Медиана | Худшее значение | Примечание |
|---|---:|---:|---|
| Полная стадия `total` | 41,3 с | 89,2 с | В одном прогоне `write_disk_snapshot` занял дополнительно около 51,5 с |
| Сборка каталога до snapshot write (`complete.elapsedMs`) | 36,4 с | 39,8 с | Все прогоны заметно ниже лимита 180 с |
| `map_catalog_rows` | 21,8 с | 23,0 с | Главная стабильная стадия по времени |
| `sql_catalog_rows` | 13,8 с | 15,8 с | Метрика Prisma-вызова, не чистое execution time PostgreSQL |
| sampled peak RSS | 2,55 ГБ | 2,67 ГБ | Пик процесса во время группировки/сборки и snapshot write |

В четвёртом прогоне `measure_sessions_json_bytes` занял 13,5 с, а `serialize_snapshot_json` - 24,6 с; в остальных прогонах эти операции заняли от 0,14 до 6,3 с. Это большой разброс, поэтому пока нельзя объявлять сериализацию постоянным узким местом. `complete.elapsedMs` снимается до записи на диск и не включает `write_disk_snapshot`; для оценки полного времени использовать стадию `total` и shell-wrapper.

SQL формирует сгруппированные строки каталога, включая JSON-представление сеансов; затем `map_catalog_rows` преобразует каждую строку в DTO. Эти действия связаны внутри одной последовательной сборки, а не являются отдельной параллельной загрузкой и типизацией 33,5 тыс. JS-объектов слотов. Параллельно запускается только независимая выборка закреплённых ID. Разбивать pipeline ради типизации пока не обосновано: сначала отдельно исследовать стоимость mapper и изменчивость snapshot serialization.

**Исправление ошибочной промежуточной сводки:** ранее запуск 2 был ошибочно приписан значениям запуска 1 из-за выбора первого `runId` в `tail`. В итоговой таблице выше каждый запуск заново сопоставлен по точному `runId`; фактические значения запуска 2: total 37,8 с, mapper 21,8 с, SQL 12,9 с.

## Слоты и хранение истории: production-срез 29.11.2026

`representedSlotCount` в snapshot - сумма `sessionCount` по каталоговым группам. SQL считает активные по расписанию `EventSession`: `isActive` не false, нет `cancelledAt`, статус не в списке заблокированных и сеанс начинается не ранее чем за 15 минут до текущего времени либо сейчас идёт (длительность меньше 36 часов). Это не доказательство наличия свободного места: данный предикат сам по себе не требует `ticketsVacant > 0`.

В read-only срезе production БД после архивации 29.11: 171 562 строки `EventSession`, 118 920 помечены архивными, 51 476 имеют `isActive=true`, 42 MB heap и 74 MB индексов, 117 MB суммарно. Повторный подсчёт по временному/статусному фильтру `ACTIVE_SESSION_SQL` дал 33 512 строк, против 33 492 учтённых текущим snapshot. Срезы отличаются временем выполнения и дополнительными условиями подготовки публичного каталога; эти значения нельзя называть числом гарантированно покупаемых слотов.

Прошедшие сеансы Ticketscloud архивируются после успешного sync, когда корректный `endsAt` старше текущего времени минимум на два часа. Архивирование выставляет `archivedAt`, `archiveReason=session_ended` и `isActive=false`; физического удаления и срока очистки в описанном процессе нет. Строки сохраняются для истории и старых билетов. См. `docs/ticketscloud-session-retention-2026-11-03.md`. 117 MB - это весь текущий размер таблицы с индексами, а не только архивная часть.

## Синхронизация поставщиков и восстановление post-sync шагов

29.11 полный TC импорт сам завершился и записал каталог: 49 686 source events и sessions, 127 274 offers; импорт создал 107 новых Event. Unit `daibilet-tc-catalog-sync.service` всё же получил `failed`, потому что его завершающий DTO warm до выпуска наблюдаемой версии завершился `status=124`. Полный TEP sync в 00:20 UTC того же дня завершился с `exitCode=0`.

После выпуска DTO snapshot был успешно опубликован в 07:29 UTC. Затем был вручную запущен штатный `daibilet-tc-session-archive.service`, пропущенный из-за неуспешного статуса TC unit: он архивировал 2 417 завершённых сеансов. Следующая автоматическая DTO-пересборка после архиватора завершилась `outcome=ok`, `diskWriteOk=true` в 07:37:50 UTC; snapshot имеет время записи 07:37:42 UTC и учитывает 33 492 сеанса. Публичный API после обновления отвечает `200` и выдаёт каталог.

Итак, полный повторный импорт сейчас не нужен: сегодняшний полный TC импорт и полный TEP sync уже прошли, а новый DTO snapshot успешно построен после них и после штатного архивационного шага. Повторять тяжёлый full sync только из-за прежнего `failed` статуса TC unit не следует: тот статус был вызван post-sync warm timeout, а не доказанным провалом загрузки каталога.


## Дополнительное наблюдение 29.11.2026

В следующих семи попытках было четыре чистых service exit и три wrapper timeout. Запуск `dto-1391605-1795938313461` завершился за 40,4 с (total stage около 38,7 с; mapper 22,9 с; SQL catalog 14,6 с; sampled peak RSS 2,33 ГБ). Попытка `dto-1396741-1795938794704` стартовала в 07:53:14 UTC и была остановлена через 182,3 с на `sql_eventpage_slug_resolution`.

Для `dto-1378153-1795936854327` (07:20 UTC) snapshot был опубликован успешно: `write_disk_snapshot` завершился за 50,5 с, `public_catalog_rebuild_complete` - за 37,7 с, total stage - за 89,2 с, `attempt_result=ok` записан в 07:22:24 UTC. Wrapper, однако, оставался активным до 07:23:55 UTC и завершился `124` спустя примерно 91 с после успешного результата. Systemd зафиксировал 2,5 ГБ пикового memory и 1,0 ГБ пикового swap. На этом запуске причина незавершения процесса после snapshot не установлена. Другой запуск (`dto-1373459`) имел около 54 секунд разницы между успешным `attempt_result` и `done` wrapper, хотя остался успешным.

В неудачном запуске этап `ratings` занял 25,8 с, после чего в 07:54:59.731 UTC начался `sql_eventpage_slug_resolution`. Запись завершения этого SQL-stage и перехода к следующим этапам отсутствует до таймаута. RSS в последнем heartbeat на 103,4 секунде был около 2,78 ГБ; CPU process time составляло около 27,6 с. Это локализует участок ожидания, но не доказывает, что именно PostgreSQL исполнял запрос все оставшиеся 76 секунд: измерение stage включает Prisma-вызов, ожидание соединения и получение/декодирование результата. Для установленной причины нужны дополнительные безопасные замеры; менять запрос, лимит, память или алгоритм пока не следует.

В следующей попытке `dto-1402076-1795939275206` от 08:01:15 UTC полная работа заняла 39,99 с; `sql_eventpage_slug_resolution` завершился за 150 мс, 38 мс и 60 мс по трём вызовам. Пиковый sampled RSS total-stage был около 2,0 ГБ; snapshot опубликован с mtime 08:01:55 UTC, `diskWriteOk=true`.

Попытка `dto-1405514-1795939759729` от 08:09:19 UTC закончилась `status=124` через 180,95 с. В отличие от предыдущего timeout, все три `sql_eventpage_slug_resolution` завершились за 1,28 с, 220 мс и 115 мс. `map_catalog_rows` занял 33,15 с (sampled peak RSS около 2,72 ГБ), после чего `serialize_indexes` начал работу в 08:10:27.558 UTC, но не записал завершение до таймаута. В этот момент cgroup DTO показывал 2,5 ГБ памяти, swap лимита 1 ГБ исчерпан; Node был в `D`-состоянии ожидания I/O. На хосте оставалось около 2,3 ГиБ доступной RAM и лишь 59 МиБ свободного swap. Это указывает на сильное давление памяти/I/O в cgroup, но не позволяет без дополнительных замеров доказать конкретную первичную операцию.

После второго таймаута snapshot-файл не обновился (mtime остался 08:01:55 UTC), а `/api/public/events?limit=1` вернул HTTP 200 и каталог на 3 781 запись. После завершения процесса `MemAvailable` восстановился примерно до 5,2 ГиБ; root filesystem оставался заполнен на 59%.

Попытка `dto-1409460-1795940241177` от 08:17:21 UTC завершилась `status=124` через 184,3 с. Heartbeat показывал `map_catalog_rows` как текущий этап: на 135-й секунде elapsed этапа составлял 121,4 с против обычных ~22 с, sampled peak RSS вырос до 2,80 ГБ. Cgroup снова достиг 2,5 ГБ памяти и исчерпал swap лимита 1 ГБ; Node находился в `D`-состоянии I/O wait. После timeout snapshot оставался с mtime 08:01:55 UTC, endpoint `/api/public/events?limit=1` отвечал 200, каталог сообщал `total=3781`; host `MemAvailable` восстановился до ~5,0 ГиБ, swap использован на 962 MiB. OOM-kill в проверенном журнале ядра для этого интервала не найден.

Итак, три подряд идущих timeout до snapshot завершались на разных участках: SQL slug resolution, `serialize_indexes`, `map_catalog_rows`. Последние два сопровождались исчерпанием cgroup swap и I/O wait. Кроме них, ещё один timeout случился уже после успешной публикации. Это больше похоже на переменное системное давление памяти/I/O и/или незавершение процесса после snapshot, чем на один всегда медленный SQL-stage; причинная связь пока не доказана.

Пассивное накопление ещё нескольких запусков прекращено по решению владельца: уже есть три timeout до публикации на разных этапах и один timeout после успешной публикации. Остался один целевой сравнительный сэмпл плановой DTO-попытки при неактивном disk-maintenance. Новые сборки вручную не запускать; каждый systemd-wrapper status сверять с `attempt_result`, так как успешная публикация не гарантирует, что worker завершился.

## Целевая проверка совпадения timer’ов - 29.11.2026

В 08:25:22 UTC стартовала штатная DTO-пересборка `dto-1413599-1795940722622`. В 08:25:28 стартовал `daibilet-web-disk-maintenance.service`, закончившийся в 08:25:29. Реальное совпадение процессов составило около одной секунды. Maintenance запустил `maintain-web-disk.sh --apply`, удалил 268 записей route cache (281 MiB), оставив кэш в установленном лимите 511 MiB; fetch cache был 105 MiB, image cache 5 MiB. Это ограниченная очистка Next runtime cache; maintenance не занимается Docker, ротацией логов или полной перестройкой диска.

DTO завершился успешно: `public_catalog_rebuild_complete` за 36,1 с, shell attempt за 38,4 с, опубликовано 3 812 карточек / 8 209 Event-групп / 33 453 учтённых слота, `diskWriteOk=true`. `map_catalog_rows` занял 21,1 с; snapshot записан в 08:26:01 UTC. На сэмпле 08:25:56 cgroup DTO показывал `memory.current=2 527 981 568` байт, `memory.peak=2 530 750 464`, `memory.swap.current=0`; все счётчики `memory.events` и `memory.swap.events` были нулевыми, cgroup memory PSI - 0. Его накопленный `io.stat` был около 1,94 MiB чтения и 4 KiB записи. В том же сэмпле Node использовал CPU, не находился в `D`-состоянии.

Сэмпл дисковой статистики был снят уже после окончания maintenance, а не внутри его односекундного окна: `iostat` показал для `sda` 0,3% busy и 3,5 ms write await. Поэтому он исключает длительную сохраняющуюся очередь I/O на момент измерения, но сам по себе не описывает пик в 08:25:28-29. Доступная host RAM затем была около 4,9 GiB, swap занят на 962 MiB. Обслуживание не вызвало заметного cgroup swap pressure в DTO после его окончания.

Это успешный случай DTO при реальном кратком совпадении расписаний. Однако он не доказывает, что maintenance не мог усиливать задержки в другом запуске. Есть также неуспешная попытка 08:09-08:12, которая пересеклась с maintenance в 08:10:27-28, и неуспешная попытка 08:17-08:20 без такого пересечения. Следовательно, overlap не является ни достаточным условием timeout, ни необходимым; размер причинного эффекта по имеющимся данным не установлен.

Следующая попытка `dto-1417314-1795941202715` стартовала в 08:33:23 UTC без активного disk-maintenance и завершилась штатно: total stage 37,48 с, attempt 37,73 с, wrapper 46,98 с, `diskWriteOk=true`, 3 812 карточек / 8 209 Event-групп / 33 452 представленных слота. Sampled peak RSS был 2,28 ГБ; `sql_eventpage_slug_resolution` занял 0,55 с, `serialize_indexes` - 0,52 с. Это ещё один нормальный запуск в отдельном расписании. Live `memory.events`, `memory.swap.current` и PSI-счётчики именно во время этой попытки не были сняты, поэтому их нельзя приписывать ей по результату или post-run host metrics.

В 08:34:09 UTC корректно сгруппированный read-only запрос `pg_stat_activity` после завершения worker увидел только собственное соединение запроса и не выявил оставшегося worker session. Он не показывает, были ли соединения worker открыты в течение короткого интервала после `attempt_result`.

### Предварительный code review завершения процесса

Production SHA-256 для `scripts/rebuild-public-catalog-dto-cache.mjs` и `packages/db/src/client.ts` совпадает с проверенной рабочей веткой. CLI вызывает `getPublicCatalogSessions(true, { hydrateSlots: false })`, записывает `attempt_result` и лишь устанавливает `process.exitCode`; `disconnectPrisma()` в нём не вызывается. В `@daibilet/db` эта функция существует и закрывает и Prisma-клиент (`$disconnect()`), и общий `pg.Pool` (`pool.end()`); ряд других одноразовых backend-скриптов вызывает её из `finally`. Инструментальные `setInterval` sampler/progress timers в DTO явно `unref()` и очищаются в конце каждого stage.

Отсутствие DB pool cleanup - конкретный и сильный кандидат на обычную задержку завершения после сборки (частые service exit происходят примерно через 9 секунд после attempt result), но оно пока не объясняет весь 91-секундный хвост `dto-1378153`. Пока не менять production script и не добавлять принудительный `process.exit()`. Запуск 08:33 прошёл до того, как был присоединён live-сэмплер; после его завершения `pg_stat_activity` не показал worker session, но это не исключает открытых соединений в коротком post-result интервале. Прямое наблюдение Node PID/его PostgreSQL TCP connections во время этого интервала остаётся пунктом последующего P1 review.

## Локальная правка lifecycle CLI - 29.11.2026

В worker CLI `scripts/rebuild-public-catalog-dto-cache.mjs` добавлен `finally`, который ожидает существующий `disconnectPrisma()`. Функция из `@daibilet/db` закрывает Prisma client и общий `pg.Pool`. Очистка вызывается после успешной публикации и после ошибки rebuild; ошибка очистки отдельно логируется, а исходная ошибка rebuild сохраняется. Принудительный `process.exit()` не используется. Пакет разрешается через `createRequire`, привязанный к `apps/backend/package.json`, где `@daibilet/db` объявлен workspace-зависимостью; код не предполагает его случайное размещение в root `node_modules` или вручную фиксирует путь до `node_modules`. Инициализация Prisma остаётся в экспортируемом модуле пакета. Алгоритм DTO, SQL, лимиты, таймауты и systemd не менялись.

Добавлены четыре целевых теста: cleanup после успеха, cleanup после ошибки, сохранение исходной ошибки при сбое cleanup и завершение отдельного Node-процесса после освобождения удерживаемого handle на успешном и ошибочном пути; process test также проверяет завершение при ошибке импорта DB-модуля. `node --test scripts/rebuild-public-catalog-dto-cache.test.mjs` и `pnpm backend:typecheck` прошли.

DB-backed smoke запускался штатным systemd wrapper command (`node apps/backend/node_modules/tsx/dist/cli.mjs ...`) только против локальных Docker-БД. Импорт workspace-пакета отработал в этом запуске, CLI дошёл до SQL; это подтверждает совместимость текущего package resolution с установленным `tsx` runner. Контейнер `daibilet-tours-postgres` имеет несовместимую/разошедшуюся историю миграций: последняя общая миграция `20261014170000_places_taxonomy`, 21 миграция ожидает применения, а 5 миграций из DB отсутствуют в этой ветке; rebuild остановился на отсутствующей колонке `venue.editorialTitle`. Второй контейнер доступен, но пуст: SQL завершился, однако каталог из 0 строк не публикует snapshot по действующей защите от пустой выдачи. Миграции и данные не менялись. Поэтому завершение процесса проверено тестом и локальными попытками, но успешный snapshot на согласованной локальной копии данных ещё не подтверждён. Production wrapper не запускался; его совместимость проверяется по исходной команде systemd и будет подтверждена фактическим первым штатным запуском после отдельного release review.

Правка остаётся локальной до review; production deployment не выполнялся. Сценарии таймаута до публикации не объяснены и остаются отдельной диагностической задачей.

## Release attempt and production gates - 2026-12-02

PR #74 is merged at `87305d394725b2f387d42a4563730c115ed8b69b`. GitHub Actions run [46870316675](https://github.com/Twisterrrrr/daibilet/actions/runs/46870316675) built the web artifact successfully, but the MSK swap failed before checkout/reset: the host could not resolve `github.com` during the remote `git fetch`. No release occurred. Production remains at `ab366d5bb3c0f576916f3177489dc8eddeab0bf6`; web and API are active. Delayed checks reported public probes and Googlebot/YandexBot routes as HTTP 200, with zero bot 5xx/reference errors.

The active catalog snapshot remains v2, 22,616,738 bytes, last written 2026-12-02 11:13:29 UTC. A scheduled rebuild at 11:37:05 UTC ended with `status=124` at 11:40:08; the snapshot did not change and v3 was not generated. The local 10-run Intl-cache benchmark is not a production post-release measurement.

Before the release attempt, the existing v2 snapshot was copied to `/opt/daibilet/var/cache/public-catalog-dto.pre-p0-20261202.v2.json`; size and SHA-256 matched. Production checkout drift was also archived outside `/opt/daibilet` at `/root/daibilet-production-drift-20261202T112732Z`, root-owned mode 0700 with mode-0600 archive and diff files. No `git reset`, `git clean`, tracked-file edit, or deletion was performed. The checkout still contains 8 modified tracked files and 4 untracked files; these require reconciliation before any future deployment because the deploy script resets tracked files to the requested SHA.

The last backup archive is `daibilet-20261130T055703Z.dump` (249,387,876 bytes). Its stored size and SHA-256 match the sidecar marker; the restore marker records a successful drill for this dump. It is now older than 24 hours. Cron logs show `/etc/cron.d/daibilet-postgres-backup` was rejected on 2026-11-30 because it has no final LF, so cron ignored the whole file. No production backup or restore was run during this release attempt. Backup hardening and runbook updates are isolated in [PR #77](https://github.com/Twisterrrrr/daibilet/pull/77), still awaiting CI/review.

The 2026-12-02 TicketsCloud sync failed with gRPC DNS error for `simple.ticketscloud.com`; Teplohod failed to connect to `api.teplohod.info:443`. Read-only checks also found DNS queries and direct HTTPS connections from MSK to GitHub and both providers timing out, while local OUTPUT rules allow traffic and the route points to the default gateway. No DNS configuration or firewall rule was changed. The syncs were not retried because the host currently cannot reach the upstreams.

**P0 status: not released.** Resume after reconciling production drift and restoring MSK outbound DNS/HTTPS. Then rerun the штатный deployment workflow, verify v2→v3 readiness and route/purchase smoke checks, observe multiple rebuild cycles, and retry provider syncs only after upstream connectivity succeeds. Issue [#76](https://github.com/Twisterrrrr/daibilet/issues/76) tracks the separate empty-cache cold-start timeout.
