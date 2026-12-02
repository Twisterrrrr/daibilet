# Production API SIGKILL и OOM - расследование 03.12.2026

## Резюме и решение

- **SIGKILL root cause: CONFIRMED.** Пять сигналов 02.12 (20:51:27, 20:56:28,
  21:02:28, 21:37:27 и 22:12:27 UTC) совпадают по секундам с логом
  установленного `api-healthcheck.sh`: `API hung`, `curl=28`, TTFB 0,
  `Executing SIGKILL+start`. Systemd подтвердил `status=9/KILL` и последующий
  автоматический запуск. Healthcheck - прямой инициатор этих сигналов.
- **OOM root cause: UNKNOWN.** Сам cgroup OOM 20:04:31 подтверждён. Непосредственно
  перед ним API был около лимита RAM cgroup; systemd зафиксировал peak 1.9 GiB RAM
  и 512 MiB swap. Какой запрос, объекты, кэш или фоновый фактор поднял память до
  лимита, определить по имеющимся данным нельзя.
- **Production API stability: FAIL.** Между 20:51 и 22:12 повторялись healthcheck
  recovery; в 22:13 API снова был active и один health probe вернул 200 за 2.5 мс.
  Это короткий smoke после рестарта, не доказательство устойчивости.
- **Production release readiness: NO GO.** Root cause роста памяти не найден,
  восстановление повторяется, live systemd limits расходятся с репозиторием.
- **Prompt 1 staging acceptance: NO GO.** Staging API ранее отвечал медленно и
  использовал около 1 GiB из 1.2 GiB лимита; полноценный acceptance не пройден.
  Это не блокирует изолированную локальную разработку Prompt 1.

Рассмотрены отдельно OOM и health-triggered SIGKILL. Настройки production,
данные, БД и сервисы в ходе расследования не менялись. Deploy, rebuild, sync,
нагрузочный тест и heap snapshot не запускались.

## Метод и границы

Проверены приложенный запрос, `docs/current-state.md`, `docs/Tasktracker.md`,
`docs/decision-log.md`, `docs/Project.md`, runbooks health/deploy/incident,
локальная заметка инцидента от 03.12 и отчёт Preflight от 02.12. В GitHub прочитаны
PR #81 и #82. Read-only SSH-проверка на MSK охватила systemd/kernel/cron журналы,
healthcheck и OOM watch logs, установленные cron/systemd файлы, cgroup-счётчики,
память host и Docker stats. В конце снят один localhost `GET /api/health`.

Для указанных времён применён UTC. Инциденты произошли на MSK 02.12.2026. На
сервере проверка дошла до 22:13 UTC. Наблюдение в течение двух часов не
продолжалось. Серверные журналы подтверждают время и процесс, но auditd был
inactive, поэтому автора cron job нельзя установить задним числом.

## Хронология

| UTC, 02.12 | Событие и evidence | Интерпретация |
|---|---|---|
| 20:00:01 | OOM watch: API `MemoryCurrent=2041 MiB`, `MemoryHigh=1800 MiB`; host swap 1087 MiB | Cgroup API уже выше MemoryHigh, близко к MemoryMax 2048 MiB |
| 20:04:31 | Kernel OOM: `oom_memcg=/system.slice/daibilet-api.service`; Node PID 4174547, anon RSS около 2,040,804 kB, file RSS 58,752 kB. Systemd: 1.9 GiB memory peak, 512 MiB swap peak | Подтверждённый cgroup OOM, отдельный от будущих healthcheck kill |
| 20:04:36-38 | systemd запустил API; приложение слушает `127.0.0.1:4000` | Автовосстановление прошло |
| 20:05:01 | OOM watch: API 362 MiB; host swap 575 MiB | Новый cgroup после restart сбросил peak и events |
| 20:25:01 | API достиг 1723 MiB при MemoryHigh 1800 MiB | Память снова росла, источник не определён |
| 20:51:27 | API health log: `curl=28`, TTFB 0; systemd отправил SIGKILL PID 75221. Пик сервиса 1.8 GiB RAM / 512 MiB swap | Healthcheck инициировал kill после двух probes с таймаутом до первого байта |
| 20:51:32-34 | systemd restart, API снова слушает порт 4000 | Автовосстановление |
| 20:53-55 | Health log: cooldown 300 секунд ещё активен | Cooldown снижает частоту, но не устраняет повторный цикл |
| 20:55:01 | OOM watch: API 1932 MiB / MemoryHigh 1800 MiB; host swap 2047 MiB | API снова почти достиг MemoryMax за несколько минут после старта; общий swap заполнен |
| 20:55:44-20:56:08 | DTO rebuild timer завершился успешно в отдельном systemd unit/cgroup | Временное пересечение рядом с событием 20:56 не доказывает причинность |
| 20:56:28 | Health log и systemd подтверждают SIGKILL PID 125478; peak 1.8 GiB RAM, 3.2 MiB swap | Источник - healthcheck, не OOM |
| 20:56:33-34 | API перезапущен и слушает порт | Автовосстановление |
| 21:02:28 | Health log и systemd подтверждают SIGKILL PID 129902 | Источник - healthcheck, не OOM |
| 21:02:33-34 | API перезапущен и слушает порт | Автовосстановление |
| 21:03:44-21:04:09 | DTO rebuild завершился успешно в отдельном cgroup | Нет доказательства влияния на API |
| 21:06 | В прежней заметке: staging API около 1.02 GiB из 1.2 GiB; health probe с timeout 2 секунды | Staging проблема подтверждена; причинная связь с production API не установлена |
| 21:37:27 | Health log и systemd подтверждают SIGKILL PID 135245; peak 1.8 GiB RAM, 84 KiB swap | Повтор health-triggered recovery |
| 21:37:32-34 | API перезапущен и слушает порт | Автовосстановление |
| 21:39:30 | Отдельный чистый stop/start API виден в systemd, без SIGKILL | Не связывать с healthcheck; инициатор не установлен |
| 22:10:28-30 | Sudo journal зафиксировал `systemctl restart daibilet-api` от Unix account `deploy`; параллельно менялся web service | Внешняя concurrent операция, не инициирована этим расследованием; человек/задача не установлены |
| 22:12:27 | API health log снова зафиксировал `curl=28`, TTFB 0 и SIGKILL; systemd начал API | Повтор после отдельного restart подтверждает продолжающуюся деградацию |
| 22:12:32-33 | API снова слушает порт | Автовосстановление |
| 22:13:06 | API active, cgroup current около 272 MiB после короткого времени работы; один `GET /api/health` - HTTP 200, TTFB 2.5 ms | Короткий smoke; 2-часовое/24-часовое наблюдение не проведено |

## Healthcheck и PR #81/#82

PR #81 (`14e8f1d`) добавил подтверждающий второй probe через 2 секунды,
startup grace 90 секунд, общий deploy lock и cooldown 300 секунд. Он не менял
порог probe и не добавлял DB readiness. Его тесты включают transient failure,
устойчивые отказы, startup grace, deploy marker/lock и cooldown.

На сервере cron вызывает `/opt/daibilet/deploy/cron/api-healthcheck.sh` каждую
минуту. Установленный скрипт использует internal lock, два probe и restart
cooldown. `GET /api/health` в коде - liveness: он не проверяет PostgreSQL, а
формирует ответ; это не readiness-контракт. Два `curl=28` с нулевым TTFB означают,
что за оба `--max-time=12` ответ не пришёл до первого байта. Healthcheck завершил
живой systemd process tree. По имеющимся данным нельзя различить длительный
event-loop stall, насыщение процесса/памяти и иной временный отказ обработки
запроса. Утверждать ложное срабатывание или конкретный кодовый hang нельзя.

Установленный cron вызывает скрипт без внешнего flock на тот же lock-файл.
В 20:07 UTC cron-файл отдельно установили; до обновления healthcheck логи
многократно сообщали `SKIP: another API healthcheck instance is running`, что
согласуется с описанным ранее PR #81 nested-lock drift. После установки cron
начал выполнять recovery. При проверке найден один cron entry API healthcheck.

Двойной lock объясняет пропуски до установки, но не kill после неё. Частота
повторов около 5-6 минут согласуется с cooldown 300 секунд, минутной сеткой cron
и временем двух таймаутов. Дополнительные events в 21:37 и 22:12 показывают,
что это не единичный transient recovery.

Auditd был inactive. Для пяти SIGKILL прямой источник установлен по совпадающей
записи healthcheck, timestamp и результату systemd. Другие systemd механизмы не
доказаны как инициаторы этих пяти kill. Чистый restart 21:39 и команда restart
22:10 учитываются отдельно.

## Memory budget и production drift

Снимки ниже - фактические `systemctl show`/cgroup и Docker stats во время
проверки, а не утверждение о нормальном ежедневном потреблении. Peak-счётчики
сбрасываются при пересоздании cgroup. Перед kill журнал хранит high-water mark:
API доходил до 1.8 GiB RAM и 512 MiB swap.

| Сервис | Наблюдение | Фактический лимит на MSK | Запас / замечание |
|---|---:|---:|---|
| Production API | 22:05: current 865 MiB, peak 1205 MiB; перед kill 1.8 GiB RAM + 512 MiB swap | High 1800 MiB, max 2048 MiB, swap max 512 MiB | Перед kill RAM был около cap; OOM подтвердил достижение предела. После reset счётчики начинаются заново |
| Production Next | 22:05: current 1588 MiB, peak 1841 MiB | High 2200 MiB, max 3072 MiB | Около 359 MiB до high на этом срезе |
| Production PostgreSQL | Docker stats: 370 MiB | Docker stats показал host capacity 7.755 GiB; отдельный hard container limit в этой проверке не установлен | Не systemd unit; не смешивать с API cgroup |
| Production DTO worker | One-shot service inactive после запусков; точный cgroup peak данного интервала не извлечён | Отдельный cgroup: high 2500 MiB, max 3500 MiB, swap max 1024 MiB | Не входит в API cgroup; возможная host-конкуренция не доказана |
| Staging API | 22:05: current 986 MiB, peak 1012 MiB | High 900 MiB, max 1200 MiB, swap max infinity | Был выше MemoryHigh и примерно 188 MiB ниже MemoryMax; ранее health probe timeout 2 с |
| Staging Next | 22:05: current 367 MiB, peak 611 MiB | High 900 MiB, max 1200 MiB | Запас до high около 289 MiB |
| Host MSK | 7.8 GiB RAM; около 3.5 GiB MemAvailable; swap занят 2047/2048 MiB; PSI `some avg10` около 60%, `full avg10` около 56%; `/` 68% | Host RAM 8 GiB, swap 2 GiB | Host swap/PSI указывает на конкуренцию ресурсов; сам по себе не объясняет OOM API cgroup |

Срез API в 22:13 вскоре после нового restart был около 272 MiB и не является
нормальным steady-state бюджетом. Продолжать 2-часовое и 24-часовое измерение
следует после согласованного изменения и без неучтённых параллельных операций.

В live systemd production API установлены `MemoryHigh=1800M`,
`MemoryMax=2048M`, `MemorySwapMax=512M` и Node diagnostics options. В Git unit и
drop-in задают `MemoryHigh=1200M`, `MemoryMax=1536M`, `MemorySwapMax=512M` и
`--max-old-space-size=1024` без live report options. Для production web live
показал High 2200M / Max 3072M; tracked unit задаёт 1100M / 1400M. Это
подтверждённый runtime/config drift. Лимиты не синхронизировались и не
увеличивались вслепую. Staging units совпадали с repo defaults.

Установленный root crontab вызывает `oom-watch.sh` каждые 5 минут. Он пишет
только prod web/API MemoryCurrent/MemoryHigh и host swap, а также ищет OOM в
systemd journal; он не сохраняет cgroup `memory.peak`, `memory.events` и
`memory.stat` для каждой точки. Swap alert `2047 MiB > 350 MiB` повторялся
каждые 5 минут. DTO worker имеет отдельный systemd cgroup, PostgreSQL - Docker
container. Высокая PSI показывает host pressure, но не даёт основания объявить
DTO worker, staging или PostgreSQL причиной API OOM.

Источник роста памяти неизвестен. Гипотезы включают конкурентные запросы,
кэширование/загрузку snapshot и другие runtime allocations. В логах есть
сообщения adoption DTO cache, но совпадение по времени не доказывает утечку или
причинность. Не менялись группировка, mapper, SQL каталога, snapshot publication
и backend cache.

## Минимальные предложения

| Область | Подтверждённое | Предложение | Риск и rollback |
|---|---|---|---|
| Client-requested SIGKILL | Все пять SIGKILL совпали с API healthcheck recovery. Два probes были timeout, а не одиночный slow response | Сохранить liveness protection, double probe, startup grace, deploy lock и cooldown. Не менять recovery threshold без доказанного false positive. Перед recovery логировать ограниченный cgroup/process snapshot; это готовится в PR | SIGKILL может оборвать текущие запросы и дать 502. При проблеме откатить healthcheck script, сохранив canonical cron без внешнего дублирующего flock |
| API OOM / memory growth | API cgroup упёрся в MemoryMax и swap cap; источник объектов/операций неизвестен | Не менять лимиты или каталожные алгоритмы. Сопоставить cgroup/RSS snapshots со следующего recovery с route/HTTP, DTO worker и PG метриками. Heap snapshot на prod не снимать без отдельной оценки риска | Диагностика малой нагрузки; rollback commit healthcheck. Любое изменение memory limit - отдельное owner-approved production change |
| Production config drift | Live API/web limits расходятся с repo; PR #82 уже отметил server worktree/cron drift | Подготовить sanitized effective-vs-repo systemd/cron manifest, согласовать intended limits, затем точечно reconciled install. Не синхронизировать весь production worktree | Возврат к низким лимитам может ускорить OOM; высокий cap может отнять запас у других. Хранить текущие unit/drop-in copies и откатывать адресно по согласованному плану |
| Недостаточная наблюдаемость | OOM watch фиксирует host swap и текущие prod web/API значения; не хранит полный cgroup high-water/events/stat | Новый healthcheck snapshot ограничен одной строкой на recovery: PID/RSS, cgroup current/peak/high/max/swap/events/anon, MemAvailable и PSI. Отдельно рассмотреть ротацию/retention alert logs | Snapshot не содержит env, argv, network или heap. При нежелательном объёме/формате откатить диагностическую функцию; crawler monitoring не отключать |

## Кодовая подготовка и проверки

Изолированный worktree подготовлен на свежем `origin/feat/next-monorepo`
`9bd0fd7e1` в ветке `codex/production-api-stability-20261203`. Исходная
рабочая ветка и её untracked SEO файлы не менялись.

В PR подготовлено:

- `api-healthcheck.sh` пишет до kill одну ограниченную строку с process RSS,
  cgroup memory/swap/events/anon и host MemAvailable/PSI. Условия kill не меняются.
- `api-healthcheck.test.mjs` проверяет диагностический срез до kill и отсутствие
  внешнего cron flock на внутреннем lock. Остальные regression cases проверяют
  transient error, 500/503, cooldown, startup grace, deploy lock и concurrency.

Проверки в локальном изолированном Linux контейнере `node:22-slim`:

- `node --test scripts/api-healthcheck.test.mjs` - 10/10 passed.
- `bash -n deploy/cron/api-healthcheck.sh` - passed.
- `git diff --check` - passed.

Typecheck, backend suite, build, staging/production smoke и deploy не запускались.
Production systemd/cron не устанавливались и не менялись.

## Порядок применения и rollback

PR review должен проверить bounded log fields, отсутствие env/argv, cgroup path и
fixture coverage. После merge владелец отдельно выбирает окно для точечной
установки скрипта на MSK; unit и limits остаются без изменений. Затем сверить
единственную cron entry без внешнего flock, диагностическую строку на recovery,
API/catalog/PDP smoke, crawler health и рестарты.

Если после установки логи слишком шумные или диагностика ошибочна, восстановить
предыдущий `api-healthcheck.sh` по сохранённой копии/hash и не менять single-flight
модель. Полный web deploy для этой правки не требуется. После согласованного
исправления владелец должен провести 2 часа наблюдения и контроль через 24 часа;
эти критерии ещё не пройдены.

## Оставшиеся риски и блокеры

- Root cause роста API RSS, OOM и repeated liveness stalls не найден.
- Последний подтверждённый healthcheck kill был в 22:12:27 UTC. Один health 200
  менее чем через минуту после restart недостаточен.
- Срезы staging, DTO и PostgreSQL не совпадают по времени с API OOM; причинность
  для них не установлена.
- API/web live memory limits отличаются от version-controlled defaults.
- Auditd inactive, поэтому нельзя привязать произвольные systemd requests к
  конкретному человеку. Для пяти SIGKILL источник установлен по healthcheck log;
  чистый restart 21:39 и concurrent restart 22:10 остаются отдельными действиями.
- Двухчасовая/24-часовая stability acceptance и полноценный staging acceptance
  не пройдены.

До снятия блокеров production release - **NO GO**. Изолированная локальная
разработка Prompt 1 может продолжаться.
