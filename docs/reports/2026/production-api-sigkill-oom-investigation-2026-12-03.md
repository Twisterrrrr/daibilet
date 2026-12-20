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

## Phase 2 - read-only срез 03.12.2026, 05:10 UTC

### Контрольная точка 05:18 UTC

- API active, `ExecMainStartTimestamp=04:52:32`, health `200` (TTFB 26.6 ms),
  `MemoryCurrent=1,034,604,544` bytes (~0.96 GiB). С момента контрольного
  запроса в 05:10 cgroup memory вырос ещё примерно на 54 MB; причина роста всё
  ещё не установлена. Host memory PSI оставался высоким: `some avg10=87.41%`,
  `full avg10=83.79%`.
- Kernel journal с 22:12:27 UTC не содержит `oom-kill`/`Killed process`; в API
  journal видны четыре последующих healthcheck SIGKILL из предыдущего раздела.
  Так как cgroup counters сбрасываются при перезапуске, вывод о числе OOM основан
  на kernel journal и проверенных API `memory.events`, не на одном текущем cgroup.
- В 05:18 оба проверенных staging systemd unit (`daibilet-api-staging.service` и
  `daibilet-web-staging.service`) были `inactive`, MainPID=0. Это текущее состояние
  отличается от среза 05:10, когда оба были активны. Операция остановки не
  выполнялась в рамках расследования; источник изменения состояния не установлен.
- Счётчики `/proc/vmstat` накопительные, сами по себе не доказывают активный
  swapping в момент чтения. Текущая активность должна оцениваться разностью
  счётчиков за интервал, вместе с `vmstat` и PSI; поэтому занятый swap остаётся
  отдельным показателем от swap-in/out rate.

### Контрольная точка 05:37 UTC

API оставался active с тем же MainPID `553149`, `ExecMainStartTimestamp=04:52:32`
(uptime около 45 минут), `NRestarts=1`; `/api/health` вернул 200 (TTFB 25.9 ms).
`MemoryCurrent` составил 1,072,128,000 bytes (~1.00 GiB), ещё примерно на 36 MiB
выше точки 05:18 и более чем вдвое выше 440-476 MB около 05:02. Host memory PSI
сохранялся высоким: `some avg10=83.53%`, `full avg10=80.11%`. В сочетании с
четырьмя новыми healthcheck kills это не позволяет считать восстановление
устойчивым и усиливает вывод о продолжающемся анонимном memory growth, но не
устанавливает, какой код/запрос/внешнее выделение его вызывает.

### Сверка staging units и production entrypoint (05:43 UTC)

Read-only запросы к MSK подтвердили staging unit names
`daibilet-api-staging.service` и `daibilet-web-staging.service`; systemd `Names=`
для обоих содержит только canonical name, aliases не обнаружены. Оба были active
в 05:43 UTC; прежнее состояние inactive в 05:18 уже изменилось без действий этого
расследования. Staging PostgreSQL отдельный и этой проверкой не останавливался.

В 05:43 оба staging unit были active (`MainPID=113683` и `105915`). В 05:18 они
были inactive. Между точками состояние изменилось без действий Phase 2; режим
on-demand остаётся рекомендацией, а не уже действующей политикой.

Production API unit `/etc/systemd/system/daibilet-api.service` запускает
`/usr/bin/env npm --prefix apps/backend run start:ts` из `/opt/daibilet`, то есть
`tsx src/server-entry.ts`. Этот entrypoint импортирует `startServer` из
`apps/backend/src/server.js` и вызывает его. `startServer` создаёт HTTP server и
подключает `startRuntimeDiagnostics`, поэтому диагностический код включён в
фактически используемую API цепочку. Переменная
`DAIBILET_API_DIAGNOSTICS=0` добавлена как явное отключение измерений; по
умолчанию они включены с минутным интервалом.

В API runtime route groups используются фиксированные значения: `api_catalog`,
`api_event_pdp`, `api_cities`, `api_venues`, `api_search`, `api_other`, плюс
отдельные ранее существовавшие группы health/admin/provider/db/auth. Для событий
используется только форма пути без query; маршрут, параметры и содержимое запроса
не сохраняются. Например `/api/public/events/{slug}` даёт только группу
`api_event_pdp`, а неизвестные публичные endpoints попадают в `api_other`.

### Состояние с момента предыдущего среза

- После SIGKILL в 22:12:27 UTC появились ещё четыре healthcheck SIGKILL:
  00:05:27, 02:08:20, 02:46:27 и 04:52:27. Все четыре имеют соответствующую
  строку `API hung ... curl=28` в установленном `api-health.log`; kernel journal
  новых OOM не показывает. Cgroup API после последнего запуска имеет `oom=0`,
  `oom_kill=0`, `max=0`. `NRestarts=1` не отражает количество kill: healthcheck
  выполняет `systemctl reset-failed`, поэтому для истории использован journal.
- На срезе 05:10 API был active, последний `ExecMainStartTimestamp` - 04:52:32,
  uptime около 18 минут. `/api/health` в 05:10 ответил 200 за 2.2 ms. Тот же API
  cgroup вырос с 440-476 MB current / 945 MB peak около 05:02 до 981 MB current /
  1.12 GB peak; Node PID 553177 имел RSS 965 MB, anon 952 MB, file 16 MB. Это
  быстрый post-recovery рост, но без Node heap counters нельзя разделить JS heap
  и external/native allocations. Новая короткая точка не закрывает acceptance.
- В 04:51:27-04:51:54 независимо шла web deployment операция: был запущен
  временный `daibilet-web-deploy-shadow`, production web стартовал в 04:51:32,
  shadow к 05:02 уже inactive. API healthcheck SIGKILL пришёл в 04:52:27. Это
  временное совпадение, а не доказательство, что deploy вызвал зависание.
- Staging API и web оставались active без systemd restart: с 02.12 20:40:46 и
  20:33:17 соответственно. Не найдено staging build/restart в проверенном окне.
  DTO one-shot runs стартовали около 04:40, 04:48 и 04:56 UTC, каждый завершился
  примерно за 20 секунд. Их cgroup отдельный от API.

### Память и конкурирующие ресурсы

Снимки отличаются по времени и не складываются в один одновременный максимум.
Значения systemd - bytes, переведённые в GiB/MiB для читаемости.

| Объект | Наблюдение | Live systemd budget |
|---|---:|---:|
| Host | RAM 7.8 GiB; swap занят 2047 из 2048 MiB. `MemAvailable` колебался от 3.3 GiB в 05:10 до 4.1 GiB в 05:02 | swap 2 GiB |
| Production API | До restart в 04:43: current 1.38 GB (1.29 GiB), anon 1.37 GB, file 0.17 MB, swap 0; API cgroup PSI был 0. Новый cgroup в 05:10: current 0.91 GiB, peak 1.04 GiB; process RSS 965 MiB, anon 0.89 GiB, file 16 MiB, swap 0, `memory.events` oom/max 0, PSI 0 | High 1800 MiB, Max 2048 MiB, SwapMax 512 MiB |
| Production web | После внешнего web deployment в 05:02: current 1.11 GiB, peak 1.14 GiB | High 2200 MiB, Max 3072 MiB, SwapMax infinity |
| Staging API | В 05:10: current 1.03 GiB RAM, process RSS 971 MiB, anon 0.88 GiB, swap 1.63 GiB; cgroup PSI `some/full avg10=71.25%`, `avg60=88.70%`, `avg300=92.14%`. `memory.events`: high 632223, max/oom/oom_kill 0 | High 900 MiB, Max 1200 MiB, SwapMax infinity |
| Staging web | Около 0.36 GiB RAM; process RSS 333 MiB, swap 0; peak около 0.60 GiB | High 900 MiB, Max 1200 MiB, SwapMax infinity |
| DTO rebuild | Последние старты видны в 04:40/04:48/04:56, примерно по 20 секунд; длительность намного меньше 8-минутной периодичности | High 2500 MiB, Max 3500 MiB, SwapMax 1024 MiB |
| PostgreSQL | Последний раз Docker stats сняты в 04:35: prod около 290 MiB, staging около 66 MiB | Docker cgroups; не systemd units |

Host memory PSI заметно менялся между срезами: `full avg10` был около 79-90% в
04:42-04:43, около 18% в 04:51, 72% в 05:02 и 88% в 05:10; `some avg10` в 05:10
был около 89%. Это серьёзный, но переменный memory pressure. Заполненный swap не
означает непрерывный swap I/O: в 04:43 `vmstat` показал короткий burst около
841/1622 KiB/s swap-in/out, в 04:51 счётчик за 12 секунд вырос только на 14
страниц swap-in и не вырос по swap-out, а в 05:02 первый секундный ряд снова
показал около 840/1619 KiB/s и следующие ряды почти нулевые. В этих же коротких
`vmstat` рядах CPU idle был 82-100%, iowait 0%; host CPU PSI был низким/умеренным,
I/O PSI около нуля или ниже 1%. Следовательно, текущий evidence больше указывает
на memory reclaim/throttling и bursts swapping, чем на постоянный CPU или disk
I/O saturation.

В 04:57 nginx access logs содержали 11600 запросов после cutoff, 9 ответов 5xx
(0.078%): нормализованные группы - venue pages 5, other pages 2, `/api/health` 2.
Оба `/api/health` 502 пришлись на восстановления API (22:12:33 и 04:52:33); четыре
из пяти venue 500 пришлись на 02:08:20, ещё один - на 04:52:27. User-Agent
выборка Googlebot/Bingbot/YandexBot не дала 5xx в этом окне. Выделенный
`crawler-alerts.jsonl` устарел: последняя запись 02.12 21:45 UTC; текущий
`crawler-monitor.log` также не содержит свежего завершённого среза. Поэтому
отсутствие crawler errors по dedicated monitor подтвердить нельзя.

### Причины и оставшиеся гипотезы

- Прямой инициатор последних четырёх SIGKILL подтверждён: healthcheck после двух
  `curl=28` liveness timeouts. OOM не происходил в этих четырёх событиях.
- Сильная гипотеза конкуренции ресурсов: staging API постоянно занимает более
  1 GiB RAM, держит примерно 1.6 GiB swap и имеет высокий собственный memory PSI;
  host memory PSI также высок. Вдобавок в 04:52 API kill совпал с production web
  deploy. Но API cgroup не показывал OOM, API memory pressure в 04:43 был 0, и
  логи не связывают конкретный API запрос или worker с ростом RSS. Ни staging,
  ни DTO, ни deploy не объявляются установленной причиной.
- API live `NODE_OPTIONS` включает `--report-on-signal` с исключением env/network,
  но SIGKILL не даёт Node обработать сигнал и выпустить report. В report directory
  есть старые Node reports; у последующих stall нет пригодного периодического
  ряда JS heap. Production heap snapshot не снимался.
- Исторические backend request logs не сохраняют групповые request counters;
  nginx данные выше - публичные HTTP маршруты и не заменяют per-request backend
  API telemetry. PR добавляет агрегирование только по фиксированным безопасным
  route groups без URL/query/body.

### Ресурсный план MSK 8 GiB RAM / 2 GiB swap

| Вариант | Ожидаемый запас и ограничения | Оценка |
|---|---|---|
| A - production и staging постоянно активны | При обоих активных окружениях `MemAvailable` колебался от 3.3 до 4.1 GiB, но host swap оставался почти полным, а memory PSI достигал avg10 88-90%. Сумма live MemoryHigh production/staging/DTO около 8.1 GiB, а MemoryMax около 10.8 GiB без PostgreSQL и OS; limits - caps, не зарезервированная RAM, но одновременно допустимые пики явно переобязаны для хоста 8 GiB. | Не считать безопасным режимом в период тяжелых production операций; текущие stalls показывают недостаток наблюдаемого запаса. |
| B - staging остановлен по умолчанию и включается по необходимости | Ожидаемый эффект по текущему срезу: вернуть около 1.38 GiB resident RAM и освободить до 1.63 GiB swap после остановки staging API/web; staging PostgreSQL потребляет ещё десятки MiB. При тех же условиях это дало бы примерно 4.7-5.5 GiB apparent `MemAvailable`, но reclaim и последующая нагрузка не дают считать это гарантией. Сериализовать staging QA с DTO rebuild и production deploy/shadow window. | Рекомендация до лета 2027. Использовать существующие systemd units и отдельные каталоги/БД; не переводить проект на Compose ради этой меры. |
| C - 16 GiB | Исключён владельцем до лета 2027. | Не рассматривается для текущего решения. |

Не объединять production и staging PostgreSQL: текущая экономия от остановки
staging DB измеряется десятками MiB, а смешивание баз повышает риск записи/чтения
не того окружения. Один Nginx уже обслуживает сайт; новый reverse proxy не нужен.
Перенос staging на finance host `.159` не рассматривается: этот хост находится
в отдельном finance-контуре и не входит в разрешённую зону изменения этой задачи.

On-demand запуск потребует lifecycle шага: `deploy-staging-next.sh` сейчас
выполняет на MSK `pnpm install`, `db:generate`, `db:deploy`, backend/admin builds,
`web:build`, затем перезапускает уже active staging API/web; если units остановлены,
скрипт только печатает warning и не запускает их. Этот staging build не запускался
в ходе расследования. Одного выключения сервисов недостаточно, чтобы защитить
хост от build peak: до переработки пайплайна staging deploy надо проводить в
согласованное окно, запускать после DTO job, не совмещать с production shadow
deploy и после QA выключать staging снова. Поскольку DTO timer повторяется каждые
8 минут, устойчивое решение - добавить проверяемую сериализацию/отложенный DTO
run на время staging build либо собирать staging artifacts в CI; изменение timer,
pipeline или units требует отдельного review и здесь не применялось.

### Согласованный live systemd manifest - черновик для review

Этот список фиксирует текущее live состояние, а не согласованные новые значения.
Перед установкой production unit/drop-in надо сверить именно с утверждённой
версией manifest; не копировать defaults из Git поверх live drift автоматически.

| Unit | Live MemoryHigh / MemoryMax / MemorySwapMax | Repo baseline |
|---|---|---|
| `daibilet-api` | 1800M / 2048M / 512M | 1200M / 1536M / 512M |
| `daibilet-web` | 2200M / 3072M / infinity | 1100M / 1400M / infinity |
| `daibilet-api-staging` | 900M / 1200M / infinity | 900M / 1200M / infinity |
| `daibilet-web-staging` | 900M / 1200M / infinity | 900M / 1200M / infinity |
| `daibilet-catalog-dto-rebuild` | 2500M / 3500M / 1024M | 900M / 1200M / infinity |

Owner must decide targets for API, web and DTO rows whose live values differ.
After approval the deployment workflow should compare effective `systemctl show`
values with this manifest and stop with a diff on drift; it should not silently
rewrite production limits. No limits or unit files were changed during this work.

## Phase 2 diagnostic patch

- `oom-watch.sh` retains the existing cron/one-shot model, adds cgroup current/peak,
  events, anon/file, swap, PSI, API PID/RSS, key service states and Docker stats,
  plus host load, iowait, PSI and cumulative swap counters. The counters can be
  differenced to identify active swapping. Optional `--watch 30|60 DURATION` is
  capped at one hour; each existing log rotates at 4 MiB and retains one `.1` copy.
  The regular cron cadence remains unchanged.
- One complete `oom-watch.sh` sample now runs in a child process under a single
  15-second `timeout` (TERM, then 2-second kill grace). Per-unit systemd queries
  are capped at one second. A sample-wide timeout logs `SAMPLE_FAILED`; individual
  command failures are listed in `diagnostic_errors`. Neither fails cron or
  recovery. Files that disappear or are unreadable are emitted as `n/a`; the
  sample continues. Unit names are the verified
  `daibilet-api-staging` and `daibilet-web-staging`.
- `api-healthcheck.sh` logs both failed probes; diagnostic collection runs under
  a 3-second timeout plus 1-second kill grace and failure does not block recovery.
  MainPID is read under a 2-second timeout and compared immediately before kill;
  if it changed, the replacement process is left alone. Existing recovery
  thresholds and cooldown are unchanged.
- API runtime diagnostics emit one aggregate line per minute by default, and can
  be disabled with `DAIBILET_API_DIAGNOSTICS=0`: RSS, JS heap used /
  total, external, arrayBuffers, event-loop delay and utilization, CPU deltas,
  active request count, fixed route-group counts and numeric DTO cache sizes.
  No URL/query, body, user value or secrets are logged; no heap snapshot is taken.
  The new diagnostics module is not installed on production yet: the baseline
  capture found `/opt/daibilet/apps/backend/src/runtime-diagnostics.js` absent.

`api-healthcheck.test.mjs` covers diagnostic timeout failure, continuation of
recovery, both probe values and PID change. `oom-watch.test.mjs` covers cgroup/host
fields, disappearing files, the shared sample timeout, rotation and watch interval
bounds. `runtime-diagnostics.test.ts` covers the disable switch, six public route
groups, metric fields, aggregation and collection-failure containment.

### Staging on-demand operation (proposal, not executed)

Use only `daibilet-api-staging.service` and `daibilet-web-staging.service`; no
aliases exist. Leave the staging PostgreSQL container/database separate and
available. Start the two application units only for an approved staging session:

```sh
sudo systemctl start daibilet-api-staging.service daibilet-web-staging.service
sudo systemctl is-active daibilet-api-staging.service daibilet-web-staging.service
```

After QA, stop them to release their resident memory and swap:

```sh
sudo systemctl stop daibilet-web-staging.service daibilet-api-staging.service
```

This does not change enablement, unit files, limits, DB state, or cron. Staging
deployment currently builds on MSK; before running it, reserve an owner-approved
window and confirm no production deployment/shadow operation or DTO rebuild is
active. Wait until the current DTO job completes, finish the staging build/QA,
then stop the two app units. DTO runs every eight minutes; if it cannot safely be
serialized against the build, defer the staging build rather than changing the
timer or unit limits. Production user traffic continues, so watch API health,
RSS/cgroup and host PSI during any staging work and stop the staging session if
pressure/recovery warnings recur. Finance host `.159` is excluded.

### Rollout preservation, installation and rollback (owner approval required)

Before any installation, create a root-only timestamped backup directory and save
the exact current API unit plus drop-ins, the existing API healthcheck/oom-watch
scripts, and the live backend `server.js`, `dto.js`, and `server-entry.ts`; record
SHA-256, owner, mode, systemd `ExecStart`/`WorkingDirectory`, `systemctl cat`
output, current MainPID, cgroup counters and active cron rows. Never copy or print
`.env` contents. Confirm the approved PR SHA and check the existing deploy lock,
DTO activity and staging-build activity. Keep these backups outside the release
checkout with mode `0700` directory and `0600` files.

An initial read-only rollback baseline was captured at
`D:\coding\_scratch\2026-12-03\production-api-stability-rollout-baseline`;
it includes the listed scripts/source/unit files, relevant cron row, unit output,
remote and local SHA-256 manifests, and confirms copied-file hashes match MSK.
`runtime-diagnostics.js` was absent at capture. This local baseline is not part of
the PR; take a fresh backup immediately before any later approved installation.

Install only the changed diagnostic files from the approved PR SHA: the two shell
scripts plus backend `server.js`, `dto.js`, and `runtime-diagnostics.js`. Use
temporary files on the same filesystem and atomic rename; preserve existing cron
cadence, unit files/drop-ins, all memory limits, and recovery thresholds. Do not
run the general web deployment, PR #84, RSC/SSR artifacts, PostgreSQL restart,
DTO rebuild or catalog sync. Verify installed hashes/mode, shell syntax, one
bounded watcher sample, `n/a` behavior, healthy API response and Node aggregate
line. The only planned restart is a controlled restart of `daibilet-api` after
the backend source files are installed; staging and PostgreSQL are not restarted.

For rollback, restore the backed-up scripts and backend source by hash using
atomic rename. If backend files were restored, restart only `daibilet-api` in a
controlled window and verify health. Restore any explicitly changed diagnostic
environment value, but do not alter limits, recovery thresholds, staging unit
state or PostgreSQL. This procedure is a prepared plan; no production files,
configuration, services or installation state were changed during Phase 2.

### Post-install observation and acceptance

Use existing journald, the existing five-minute `oom-watch` cron/logs and the new
minute-level API aggregate logs. For the initial two-hour window, sample cgroup
and host metrics at 30-second intervals in two consecutive one-hour watcher runs;
this spans about 15 routine DTO cycles (observed cadence eight minutes, runs about
20 seconds) and ordinary production traffic. Keep the existing Node metrics at
60 seconds. At 2 hours, export only the bounded diagnostic lines and relevant
5xx/crawler/restart counters to the existing restricted incident record. At 24
hours, repeat the same extraction from the retained journals and watcher logs;
verify retention covers the full interval before interpreting absence of events.

At both checkpoints compare timestamped API RSS/heapUsed/heapTotal/external/
arrayBuffers, event-loop delay/utilization, active request counts and fixed route
groups, numeric DTO cache sizes, API cgroup memory.current/peak/events/PSI, host
PSI and swap-in/out deltas, staging/DTO/PostgreSQL state, HTTP 5xx, crawler errors
and restart history. A 2-hour acceptance must include ordinary user traffic and
at least one full DTO cycle; the 24-hour control must include the normal daily
traffic range and additional DTO cycles. Passing requires zero unplanned SIGKILL
and OOM, no sustained unexplained RSS rise, no repeated liveness timeouts, no
prolonged critical memory PSI, and no HTTP/crawler degradation. If an incident
recurs, preserve the matching time window and correlate all series before
assigning a cause; do not raise memory limits or redesign DTO architecture on
incomplete evidence.

### Точечная установка после независимого review и согласования окна

1. Снять live hashes/copies текущих `/opt/daibilet/deploy/cron/api-healthcheck.sh`,
   `/opt/daibilet/deploy/scripts/oom-watch.sh` и backend `server.js`/`dto.js`;
   создать root-only backup с timestamp. Сверить выбранный PR SHA и отсутствие
   активного deploy marker/lock, DTO rebuild и другого staging build.
2. Атомарно заменить только два диагностических скрипта; не менять cron entry,
   её 5-минутную cadence, systemd unit/drop-ins, limits или сервисы. Проверить
   sha256, owner/mode, `bash -n`, одну запись в существующем `oom-watch.log`,
   bounded rotation и что обычный recovery запускается при ошибке диагностики.
3. Backend runtime metrics установить отдельным API-only кодовым шагом из того же
   reviewed SHA и сделать один контролируемый `systemctl restart daibilet-api`;
   web artifact deployment для этого шага не нужен. Проверить health 200,
   агрегатную строку без URL/body/env, route-group counters, Node RSS/heap/external,
   event-loop/CPU и cgroup values. Убедиться, что API MainPID guard не породил
   kill при смене процесса.
4. После установки наблюдать 2 часа, затем повторить контроль через 24 часа:
   отсутствие новых SIGKILL/OOM; непрерывная API liveness; нерастущие без объяснения
   cgroup current/RSS; swap-in/out и memory PSI в динамике; HTTP/crawler 5xx;
   DTO/staging/deploy совпадения. Только после выполнения критериев пересмотреть
   production release readiness; сейчас она остаётся NO GO.

Rollback: восстановить сохранённые версии обоих скриптов и backend файлов по
hash; если backend код уже установлен, контролируемо перезапустить `daibilet-api`
на восстановленном коде и проверить health. Cron, systemd units, limits, staging
и PostgreSQL не затрагивать. При сбое только watcher вернуть его предыдущую
версию; мониторинг host journal и действующий healthcheck оставить включёнными.

Этот план не запускался: production остаётся read-only в рамках Phase 2.

### Регрессионные проверки

- Успешно локально на финальных review fixes: backend typecheck; runtime
  diagnostics tests (4/4); `node --check` обоих shell integration test files;
  Bash syntax и `git diff --check`.
- Полный локальный `pnpm backend:test:ts` ранее показал 314/318; четыре
  PostgreSQL-зависимых теста не подключились к отсутствующей локальной DB
  (`ECONNREFUSED`). Финальный GitHub CI запускал backend suite с PostgreSQL job.
- GitHub Actions run `47046181966` на code head
  `2334ca829bff2ebb0d9febc5caf06170f6720e66` завершился успешно: backend
  typecheck/tests, web tests/typecheck/build, admin build, deploy/script checks и
  PostgreSQL integration job зелёные. Проверены общий sample timeout,
  disappearing/unreadable files, diagnostic command failures, route groups и
  env-disable switch.
- Два предыдущих прогона обнаружили и помогли исправить тестовые ожидания
  `oom-watch.test.mjs` (fake Docker output и swap fixture). Итоговый полный
  прогон после исправлений зелёный.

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

## Диагностическая установка и первое двухчасовое наблюдение

### Установка 03.12.2026

PR #86 принят и влит merge-коммитом `76cff3ef49c7532bfcdc866a741a018044899893` после успешного CI и проверки mergeability. Точечная установка завершена 03.12.2026; подготовленный rollback backup `/root/daibilet-api-stability-backup/20261203T094432Z` проверен по SHA-256 до применения. Live `server.js` и `dto.js` изменены только проверенными diff из merge-коммита, без замены production-only изменений. После установки контрольные суммы совпали с Git:

| Файл | SHA-256 |
|---|---|
| `apps/backend/src/server.js` | `e6cd6dca56a2a838197064f749fe649f3e3f594b96739fb05b2b192889fa96da` |
| `apps/backend/src/dto.js` | `d19508d1ac9752b258b32117c8d56030fc846447ede91eafdbd4cbd7b689d27c` |
| `apps/backend/src/runtime-diagnostics.js` | `3c87118327691618b78176bb4129de7622c4c6448cb9bcef6cd33eeb1c99d20c` |
| `deploy/cron/api-healthcheck.sh` | `90d635b5d794f2aec2305aaeb3654d4bf39ac285ac43d7f457ff152901b8ef2f` |
| `deploy/scripts/oom-watch.sh` | `8910c582de167f2fdbd77be12414ea49d1a5923402b2934e6458a9e1d00d6dc1` |

Staging QA shell `142353` и его дочерний `curl` `142372` были повторно подтверждены по PPID, времени старта и команде; SIGTERM отправлен только дочернему `curl`, shell завершился сам. Staging API/web остановлены. API unit завершился только после своего штатного `TimeoutStopSec=90s`, когда systemd автоматически эскалировал остановку зависших процессов в SIGKILL; вручную SIGKILL к этим процессам не применялся. Сейчас `daibilet-api-staging.service` failed/inactive, `daibilet-web-staging.service` inactive, оба отключены от автозапуска. Staging PostgreSQL оставлен работающим и healthy. Таймер staging web disk maintenance временно остановлен и отключён на время 24-часового окна, чтобы исключить cache maintenance из наблюдения; после контрольного среза его следует вернуть.

До остановки staging (09:49:55 UTC) host `MemAvailable` был около 2.95 GiB, swap занят примерно 2.00 GiB, memory PSI some/full avg10 около 58%/44%. После остановки staging API/web (около 09:52:40 UTC) `MemAvailable` вырос до 4.45 GiB, swap снизился примерно до 0.37 GiB, PSI some/full avg10 был около 11%/10%, а позднее упал до 0%. Поздние срезы за окно показывали 4.2-5.0 GiB доступной памяти, занятый swap около 0.39 GiB и нулевые memory PSI avg10. Страница swap-in/out не менялась большую часть окна; небольшие краткие изменения page-in были на уровне нескольких MiB, без устойчивого swap-out. Это отличает остаточно занятый swap от прежнего активного swapping.

### Контролируемый рестарт и smoke

В 10:02:27 UTC production API был один раз контролируемо перезапущен: systemd MainPID сменился с `707606` на `822006`; последующих неплановых рестартов не было (`NRestarts=0`). Production web и PostgreSQL не перезапускались. Проверены `/api/health` (200), публичный каталог `/api/public/events?limit=1` (200) и одна публичная event PDP (200). Node runtime diagnostics появились в журнале фактически используемого `server-entry.ts`; в логах только агрегированные безопасные route groups и числовые метрики.

Не запускались общий web deploy, миграции, PR #84/#90 rollout, каталогный sync, принудительный DTO rebuild, cache purge, swapoff или изменение лимитов. DTO worker отработал штатные расписания; все проверенные циклы завершились успешно, без swap, с наблюдавшимися peak около 34-393 MiB. Production API/web и оба PostgreSQL продолжали штатно работать.

### Наблюдение 10:05:12-12:05:12 UTC

- В kernel journal и `oom-watch` за окно нет OOM или SIGKILL. Production API оставался на PID `822006`, `NRestarts=0`; systemd start time 10:02:27 UTC даёт uptime примерно 2 ч 3 мин к концу окна. Liveness heartbeat в 11:05 и 12:05 UTC успешны; recovery не запускался.
- За окно Nginx access log содержит 4,543 запроса и 0 ответов 5xx; среди запросов с распознанным crawler User-Agent также 0 ответов 5xx. `crawler-monitor.log` за 10:06-11:06 и 11:06-12:06 UTC показывает `bot5xx=0`, `referenceErrors=0`; его периодический ряд покрывает окно со сдвигом в одну минуту.
- API `memory.events` оставался `oom=0`, `oom_kill=0`, `max=0`; API cgroup PSI some/full avg10 был 0. Текущий RSS/cgroup API обычно возвращался к ~0.8-1.0 GiB, но повторялись короткие пики: process RSS до ~1.30 GB, heapUsed до ~0.61 GB, external около 9-10 MiB. Максимальный cgroup `memory.peak` за окно около 1.38 GiB. Во время отдельных пиков CPU API накапливал примерно 10-23 CPU-секунды за минутный интервал, event-loop p99 кратко достигал ~111 ms; после этого RSS снижался, без устойчивого монотонного роста.
- Некоторые пики совпадали с обычными пачками публичных PDP/catalog запросов; диагностические route groups не содержат URL. Например, около 11:43 UTC было 59 PDP запросов за минуту, RSS около 1.30 GB, heap около 606 MiB и CPU ~14 секунд; позднее RSS быстро вернулся ниже 1 GB. Это временная корреляция, не доказательство конкретной причины.
- Host memory PSI avg10 оставался 0, `MemAvailable` обычно 4.3-5.0 GiB. Swap оставался занят примерно на 0.39 GiB, устойчивых page-in/page-out потоков не было. API health в выборочных проверках возвращал 200, обычно за 2-8 ms; отдельные проверки во время коротких пиков достигали ~0.5-0.8 s и следующие сразу возвращались к миллисекундам.
- Production web cgroup держался около `MemoryHigh=2200M` (текущий usage в некоторых срезах ~2.1-2.2 GiB). Его исторический счётчик `memory.events high` увеличился примерно с 126 до 667 между срезами, хотя текущий host PSI был 0; это требует отдельного наблюдения и не указывает на OOM.
- Диагностическое поле `rss_kb` в `oom-watch` считывает RSS systemd `MainPID` (~60 MiB, launcher), а не дочерний Node PID; реальный Node RSS корректно присутствует в runtime diagnostics. Поэтому `rss_kb` из watch нельзя интерпретировать как RSS Node до исправления поля в отдельном follow-up. Cgroup current/peak остаются корректными.

### Вывод по первой приёмке и следующие шаги

Остановка staging дала значительное улучшение доступного host запаса и снижение занятости swap; это подтверждает, что постоянная совместная работа staging является существенным ресурсным конкурентом. Но поскольку staging и API не тестировались в прежнем пиковом инциденте под контролируемым A/B, это не доказывает, что staging вызвал прежние API OOM/SIGKILL. Непосредственная причина исторических API OOM остаётся неизвестной. Повторяющиеся API RSS/heap bursts коррелируют с обычным трафиком, но устойчивой утечки или конкретной операции пока не доказано.

Двухчасовое окно не выявило OOM, SIGKILL, рестартов, memory pressure или HTTP 5xx, однако краткие повторные RSS/heap/CPU пики и частичные логи dedicated crawler monitor не дают закрыть все критерии длительной стабильности. **Production stability и release readiness остаются NO GO до 24-часового контроля и дальнейшего объяснения повторных пиков.** Следующий контрольный срез назначен на 04.12.2026 около 10:05 UTC; сверить kernel/systemd/API journals, Node diagnostics, cgroup/host PSI и swap counters, crawler monitor и штатные DTO циклы. После сбора контрольных данных снова включить `daibilet-web-staging-disk-maintenance.timer`; staging API/web оставить выключенными до явного QA-запроса.

Rollback выполняется по сохранённому и SHA-256 проверенному backup в `/root/daibilet-api-stability-backup/20261203T094432Z`: восстановить только затронутые диагностические файлы через отдельные проверенные атомарные замены, затем сверить hashes и выполнить лишь согласованный restart API, если менялись runtime-файлы. Production web, БД, лимиты и staging PostgreSQL при rollback не менять.

## Инцидент 04.12.2026 06:53 UTC: `/places/c/moskva`

### Цепочка страницы и временная корреляция

Исходник страницы `apps/web/app/places/c/[city]/page.tsx` разрешает город через
`getCachedDestinations()`, затем получает список через
`getCachedVenuesCatalog('all', { city, page, limit: 24, counts: false,
retries: 1 })`. Поэтому возможны два API endpoint:

| Endpoint | Роль | Настроенный предел / кэш | Наблюдение инцидента |
|---|---|---|---|
| `GET /api/public/destinations` | Сопоставить slug города из URL с destination | 3 s; Next `unstable_cache` TTL 24 h | В Next-журнале за две неудачные генерации нет записи о retry этого endpoint. Из-за кэша и отсутствия request-level trace нельзя доказать, что он вызывался именно при этих генерациях |
| `GET /api/public/venues` с фиксированными параметрами страницы: `limit=24`, город, `counts=0` | Данные мест для страницы города | 3 s на попытку, один retry, 150 ms delay; Next cache TTL 600 s, API response cache 5 min | Next пишет retry в `06:54:18` и `06:54:28 UTC`; timeout ошибки и HTTP 500 страницы следуют в `06:54:21` и `06:54:31`. Две генерации страницы совпадают по времени с неуспешными попытками каталога |

Для данного запроса `counts=false` добавляет `counts=0`, но не гарантирует быстрый
shell: код backend оставляет `sort=events` по умолчанию, а `shellCounts` требует
сортировку `asc`/`desc`. Следовательно, `buildPublicVenuesCatalog` выбирает полный
hub. Фильтр города применяется уже после загрузки/обогащения общего набора мест.
После restart in-memory hub и response caches были холодными; это делает cold hub
rebuild правдоподобным объяснением, почему API не укладывался в web timeout, но
само по себе не доказывает, что именно он вызвал задержки или memory peak.

На холодном пути source выполняет две параллельные `prisma.venue.findMany`:
основной список, упорядоченный по `_count.events`, и дополнительный набор
редакционных content-place строк (до 10 000 каждая, с дедупликацией по id).
Затем выполняются distinct event/future-session count SQL, STOP-event count SQL,
water/bus facet SQL и запрос hero-image fallback. Три count/facet helper разбивают
id на чанки по 400 и идут по чанкам последовательно внутри helper; hero fallback
запускается параллельно с facets. Эти запросы для каталога можно проследить в
`public-venue-lean.ts`. Это перечень запросов из статического пути, а не журнал
фактически исполненных SQL именно для запроса в 06:54:18.

Установленный формат API runtime diagnostics считает только агрегаты по
фиксированным route groups раз в минуту. Он не сохраняет request latency,
SQL-текст/длительность, HTTP response bytes, cache hit/miss или связь запроса со
страницей. В 06:54:34 API sample содержит `api_venues=10`, RSS 363 MiB, heapUsed
160 MiB, external 8.6 MiB, activeRequests 4, event-loop p99 156.6 ms и ELU 0.4282.
Это доказывает активность venue endpoint в том же минутном интервале, но не
позволяет выделить две запросные попытки или их аллокации.

Nginx access log показывает только размер HTML страницы (body bytes), а не
внутренний API JSON: городская страница вернула 500 с 11,405 bytes в `06:54:21`
и `06:54:31`, затем 200 с 30,991 bytes в `06:54:38` (ещё одна 200 в `06:54:48`
имела 31,008 bytes). Эти размеры не равны размеру API payload. У web fetch есть
лимит 3 s на попытку: последовательность retry и timeout согласуется с примерно
6.15 s максимального ожидания endpoint за две попытки, но точная длительность
каждого HTTP/API/SQL этапа не записана.

### Связь с зависанием API и границы вывода

В `06:53:27 UTC` две liveness probes API получили curl timeout (TTFB 0); Node
был в состоянии `D` и имел RSS около 1.83 GiB. Затем API был завершён healthcheck
и поднят в `06:53:32`. Поэтому инцидент зависания и последующие ошибки страницы
совпадают во времени с недоступностью API, но сам запрос `/places/c/moskva` не
может быть установлен как причина предшествовавшего D-state: пользовательские
ошибки этой страницы начались уже после restart.

Перед kill Node samples показывали RSS примерно 1.3-1.8 GiB и heapUsed примерно
440-815 MiB; external обычно был около 9-10 MiB и кратко около 24 MiB. Рост RSS
сопровождался существенным ростом JS heap, но оставшийся RSS не объясняется
external/arrayBuffers. Samples не связывают эти изменения с конкретным
endpoint, SQL, GC или аллокацией. На первом API runtime sample после startup
(06:54:34) память уже была заметно ниже. Следовательно, нет данных доказать
повышенные аллокации именно при формировании `/places/c/moskva`.

API request latency, SQL timings/rows, API JSON response sizes и allocation
profiles исторически не собирались. Major-fault/reclaim counters также не были
записаны в pre-kill snapshot и не восстанавливаются задним числом. Для
следующего инцидента текущих минутных агрегатов недостаточно, чтобы назвать
конкретный endpoint причиной. Следующий минимальный диагностический шаг должен
добавлять ограниченные агрегаты по заранее заданным route names (count,
latency buckets/max и response bytes), без URL/query/body/user data; SQL
наблюдение ограничить duration/count по allowlisted operation names, без SQL
текста/параметров. Сначала проверить стоимость и privacy-тестами локально; не
снимать production heap snapshot и не менять mapper/SQL/DTO architecture без
корреляционных данных.

На последнем read-only срезе (`07:26:32 UTC`) API оставался active на PID
`2003805`, NRestarts=1 (один restart в `06:53:32`), MemoryCurrent около
1.63 GiB, cgroup memory PSI avg10 был 0, `memory.events` показывал
`oom=0`, `oom_kill=0`; host имел около 3.97 GiB MemAvailable и занятый swap
около 1.11 GiB. Это текущий срез, а не доказательство отсутствия кратких
pressure эпизодов между измерениями. Новый OOM/SIGKILL после `06:53:27` и
дополнительный restart в проверенных journal/cgroup записях не обнаружены.
