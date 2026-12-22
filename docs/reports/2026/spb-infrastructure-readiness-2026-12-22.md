# SPB Infrastructure Readiness - 22.12.2026

- **Репозиторий:** `Twisterrrrr/daibilet`
- **Ветка отчёта:** `docs/spb-infrastructure-readiness-20261222` (от `origin/feat/next-monorepo` @ `abe0eed6f`)
- **Дата проверки:** 22.12.2026, 19:20-19:40 UTC
- **Режим:** read-only аудит. Production не изменялся: миграции, рестарты сервисов, DNS, nginx, firewall и systemd не трогались. Секреты, приватные ключи и пароли в отчёт не выводились.
- **Вердикт:** **HOLD** - см. §10.
- **Уточнение владельца (22.12.2026):** до мая 2027 - не более 100 городов; далее переход на VDS 32 GB RAM + 2×480 GB NVMe. Оценка ресурсов и этапы обновлены в §5-§7.

Связанные документы: [AGENTS.md](../../../AGENTS.md), [current-state.md](../../current-state.md), [decision-log.md](../../decision-log.md), [spb-finance-host.md](../../spb-finance-host.md), [migration-spb-to-msk.md](../../migration-spb-to-msk.md), [production-network-and-disk-diagnostics.md](../../operations/production-network-and-disk-diagnostics.md), [prepared-events-sitemap.md](../../prepared-events-sitemap.md), [prepared-events-sitemap-alert-observer.md](../../prepared-events-sitemap-alert-observer.md), [catalog-dto-rebuild-stability-2026-11-29.md](./catalog-dto-rebuild-stability-2026-11-29.md), ветка `feat/lite-events-readpath-20261222` @ `816648c85`.

---

## 1. Отчёт о состоянии SPB

### 1.1 История SPB/MSK (проверено по документам и Git)

- 2026-07-30: cutover prod `daibilet.ru`/`www` с СПб `.16` на МСК `.184` (MIG.7/MIG.8). СПб 4 ГБ `213.171.7.16` объявлен трупом 2026-08-07 (MIG.9.7), снят из inventory.
- Канонические роли (lock 2026-07-30, обновлён 2026-08-07): `.184` = battle catalog + единственный web build; `.159` = battle finance (checkout/pay/supplier/finance-api). Hard rules: finance не импортирует TC/TEP, на `.159` нет TC/TEP secrets, catalog не читает/пишет finance PG напрямую, source of truth каталога = МСК.
- 2026-12-03..22: каталог MSK продолжает работать на overlay поверх старого checkout; введён `catalog_pointer` (DTO R2), подготовленный Events sitemap, alert observer. 2026-12-22 появилась ветка `feat/lite-events-readpath-20261222` (Lite Events, default off).
- Ветка `feat/next-monorepo` на 22.12.2026: `abe0eed6f` (PR #202), в ней 138 коммитов, которых нет в локальной базе рабочей копии до начала аудита.

### 1.2 Идентификация и ресурсы SPB (факт 22.12.2026, ~19:25 UTC)

| Параметр | Факт |
|---|---|
| Host / IP | `spb-3-vm-ukly` / `85.193.80.159` (Timeweb, Diligent Polydeuces, 8 ГБ, battle finance) |
| ОС / ядро | Ubuntu 24.04.4 LTS, Linux 6.8.0-149-generic x86_64 |
| CPU | 4 vCPU, load average 0.08 / 0.03 / 0.00 |
| RAM | 7941 MiB total, 1029 MiB used, 6911 MiB available; buff/cache 5138 MiB |
| Swap | **0** (нет swap-файла/раздела) |
| Диск `/` | `/dev/sda1` ext4 77G, used 11G (14%), avail 66G |
| Uptime | 26 days 15:48 |
| Часовой пояс / NTP | `Etc/UTC`; `NTPSynchronized=no` (systemd-timesyncd видит `ntp.ubuntu.com`, stratum 2) |

### 1.3 Службы, порты, Docker, БД

| Компонент | Факт |
|---|---|
| systemd | `nginx`, `docker`, `certbot.timer`, `daibilet-finance-api` - active |
| Слушающие порты | публично: `22`, `80`, `443`; только loopback: `127.0.0.1:4100` (finance API), `127.0.0.1:5437` (finance Postgres); `10050` (node exporter / zabbix agent) |
| Таймеры | `daibilet-finance-yookassa-reconcile.timer` (~каждые 5 мин), `certbot.timer`, системные. Каталожных/TC/TEP/DTO/sitemap таймеров нет |
| Docker | один контейнер `daibilet-finance-postgres` (`postgres:17-alpine`), healthy, Up 3 weeks |
| Docker volumes | `daibilet-finance-pg-data`; образы 2.064 GB (1.641 GB reclaimable); volume слой 126.2 MB |
| Finance PostgreSQL | БД `daibilet_finance`, 14 MB, 74 таблицы. Каталожной БД/таблиц нет |
| Finance API | `daibilet-finance-api`, RSS `MemoryCurrent=419840000` (~400 MiB), 43 task, CPU 4046 s |
| Файловая система проекта | `/opt/daibilet-finance/app` 1.3 GB, git HEAD `bf1de5e` (2026-10-17, "admin: expose provider-scoped order summary metrics") |
| Прочие пути | `/opt/daibilet` - пустой каталог (root:root 755), `/opt/daibilet-staging` - пустой, `/root/backups` - пустой (4 KB) |
| Инструменты | Node `v22.23.2`, git `2.43.0`, Python `3.12.3`, `rsync`; `convert`/`magick`/`ffmpeg`/`psql` в PATH отсутствуют. `sharp` объявлен в `apps/web`, но в finance-приложении не установлен |
| pnpm | `pnpm -v` через corepack скачал `pnpm 12.30.1` в кэш пользователя `deploy` (репозиторий требует `pnpm@11.7.0` через `packageManager`). Побочный эффект проверки, сервисы/конфиги не менялись |

### 1.4 Сеть и внешняя связность

| Проверка | Результат |
|---|---|
| SPB -> MSK TCP | `201.24.125.184`: 22 open, 443 open, **5437 open**, 4000 closed |
| RTT SPB -> MSK | 443: min 11.0 / avg 11.8 ms; 22: 10.8 ms; 5437: 10.5 ms |
| SPB -> `https://daibilet.ru/` | HTTP 200, 0.168 s |
| MSK -> SPB TCP | 22 open, 443 open; 5437/4100 снаружи закрыты |
| SPB -> интернет (DNS + TCP/443) | `simple.ticketscloud.com` OK, `api.teplohod.info` OK, `github.com` OK |
| `finance-api.daibilet.ru` / `pay.daibilet.ru` / `supplier.daibilet.ru` (с MSK) | HTTP 200 / 200 / 200, 0.087 / 0.174 / 0.210 s |

MSK PostgreSQL (`daibilet-tours-postgres`, `:5437`) слушает `0.0.0.0:5437`; UFW на MSK **inactive** (fail2ban active). Из SPB порт 5437 доступен по сети. Это существующая фактическая связность; она не менялась, но отмечена как риск в §7 и требование §4.

### 1.5 Состояние каталога на MSK (для контекста переноса)

| Параметр | Факт 22.12.2026 |
|---|---|
| MSK host | `msk-1-vm-5a5i`, 4 vCPU, 7941 MiB RAM (2757 used, 5184 available), swap 2047 MiB (515 used) |
| Диск MSK `/` | 77G, used 60G (78%), avail 18G - **выше порога 70% из AGENTS.md** |
| `/opt` | 35G: `/opt/daibilet` 28G, `/opt/daibilet-staging` 6.3G, `/opt/daibilet-releases` 871M |
| Git `/opt/daibilet` | detached HEAD `d42ceb398` (2026-12-03), **72 грязных файла**: 40 modified + 32 untracked; overlay не в Git |
| DTO R2 активный | `catalog_pointer.pointer`: epoch `674`, checksum `9cbb4e11...`, source_highwater/builtAt, `digest` + `prior_digest`; LKG `pg-committed-lkg.json` 27.7 MB |
| DTO snapshot v3 (диск) | `var/cache/public-catalog-dto.json` 26,291,496 bytes (25.07 MiB), 4096 sessions, 201 city key, 1115 destinationIndex, 3871 venueIndex, 42768 slugIndex; builtAt 19:22:30Z; sha256 совпал с R2 checksum |
| DTO rebuild timer | `daibilet-catalog-dto-rebuild.timer` каждые 8 мин; последний запуск 19:22:13 -> 19:22:34 (21 s), `Result=success`, `ExecMainStatus=0`; лимиты drop-in `MemoryHigh=2500M`, `MemoryMax=3500M`, `MemorySwapMax=1G`; wrapper timeout 180 s |
| API / Web память | API RSS ~487 MB (peak 1.2 GB), Web RSS ~2.16 GB (peak 2.3 GB) |
| Prepared Events sitemap | `/opt/daibilet/var/sitemap-snapshots/events176-cut-1797874720838/pointer.json`: watermark/current/previous; XML ~973 KB; цикл каждые 10 мин, ~13 s; manifest revisions `r2`, `freshness`, `eventPage`, `calendar` |
| БД `daibilet` | 4076 MB; Event 189 022, EventSession 190 143 (таблица 127 MB), Venue 6 197, City 480, EventPage 10 990, EventPageRevision 74 988, ProviderLink 567 552, ExternalOrder 479 |
| PG параметры | 17.10; shared_buffers 16384 (128 MB), work_mem 4 MB, maintenance_work_mem 64 MB, effective_cache_size 4 GB, max_connections 100 |
| Изображения | `apps/web/public/images` 2.8 GB, 92 подкаталога верхнего уровня |
| Таймеры MSK | dto-rebuild 8 мин, events-sitemap-cycle 10 мин, web-disk-maintenance 15 мин, tc-catalog-sync ежедневно 03:20, buyer-ticket-mail, sitemap alert observer 5 мин; `daibilet-tep-catalog-sync.timer` inactive |

Исторический контекст по DTO: до стабилизации были timeout 180 s, пик до 2.5 GiB RSS и swap ~750 MiB; текущий успешный цикл 21 s. Подробности: [catalog-dto-rebuild-stability-2026-11-29.md](./catalog-dto-rebuild-stability-2026-11-29.md).


---

## 2. Отчёт о доступах и ограничениях

### 2.1 Что проверено

- TCP-доступность MSK, SPB и старого `.16` с рабочей станции; маршруты Windows (`Find-NetRoute`), интерфейсы, VPN.
- SSH-аутентификация: локальные ключи и конфиги (только имена файлов и хосты), SSH через jump-host, `-vvv` только для строк согласования/ошибок ключа.
- На SPB и MSK: пользователь, `sudo -n`, права, UFW/sshd effective config, systemd, docker, PostgreSQL, диск, RAM/CPU/swap, таймеры, файлы состояния.
- Секреты не выводились: `.env` читались только на список имён ключей; `reader.env`/`writer.env` - только имена ключей; приватные ключи не печатались.

### 2.2 Маршрут с рабочей станции

| Направление | Факт |
|---|---|
| MSK `201.24.125.184` | TCP 22/443 open; Windows host-route `/32` через Wi-Fi (`192.168.0.110` -> `192.168.0.1`, metric 1), SSH `daibilet-msk-cline` работает (`deploy@`, `sudo -n`) |
| SPB `85.193.80.159` напрямую | TCP 22 open, но SSH из Windows через `ZoogVPN TUN` (`0.0.0.0/1`) падает `Connection timed out during banner exchange`; MSK-подобного `/32` маршрута для `.159` нет |
| SPB через MSK jump | `ssh -o ProxyCommand="ssh.exe -W %h:%p daibilet-msk-cline" -i ~/.ssh/cline_daibilet_2026_10 deploy@85.193.80.159` -> `uid=1000(deploy)`, `hostname=spb-3-vm-ukly`, `sudo -n true` OK (NOPASSWD ALL) |
| SPB UFW | active, default deny incoming; allow 80/443 anywhere; allow 22 только с `201.24.125.184`, `178.66.156.193`, `178.66.128.192`; deny 5432/5437; fail2ban active |

Вывод: сервер доступен, sshd отвечает, рабочий ключ `cline_daibilet_2026_10` (комментарий `cline@daibilet`) авторизован для `deploy`. Проблема прямого доступа с ноутбука - маршрут/VPN и ограничение UFW по source IP, а не отказ сервера.

### 2.3 Точная причина `Permission denied` для SPB-алиаса `daibilet-spb-stage`

Конфиг `~/.ssh/daibilet-spb-stage.conf` ходит через `daibilet-msk` как `dotspb19` с ключом `daibilet-spb-dot-stage-20261218`. Результат: `dotspb19@85.193.80.159: Permission denied (publickey,password)`.

Установленная причина (подтверждена журналом sshd SPB, 22.12.2026 19:22:33 UTC):

- пользователь `dotspb19` существует: uid 1002, home `/var/lib/daibilet-dotspb19`, shell `/bin/sh`;
- в `/var/lib/daibilet-dotspb19/.ssh/authorized_keys` есть строка с комментарием `dot-daibilet-spb-stage-20261218` (ED25519, SHA256:NZoBqEih...), но с опциями
  `restrict,expiry-time="20261220080845Z",command="/usr/bin/sudo -n -- /usr/local/sbin/daibilet-spb-shadow19"`;
- **срок действия ключа истёк 2026-12-20 08:08:45 UTC** (за двое суток до проверки). sshd пишет: `error: Refused by key options`, затем `Connection closed by authenticating user dotspb19 ... [preauth]`;
- вторая строка `daibilet-msk-dry-pull-20261219` также истекла (`expiry-time="20261219095420Z"`) и ограничена `from="201.24.125.184"` + forced `cat` конкретного `result.gz`;
- host key SPB совпадает с закреплённым `daibilet-spb-stage.known_hosts`; `StrictModes yes`, `AuthorizedKeysFile .ssh/authorized_keys`, `PubkeyAuthentication yes`. Права `root:root 755/644` для home/.ssh/authorized_keys допустимы для StrictModes; отказ именно по `key options`, не по правам.

Итог: это не поломка хоста и не «потерянный ключ», а **истёкший временный staging-ключ** с forced command. Доступ к серверу существует через `deploy` + рабочий ключ + MSK jump; `dotspb19` - отдельный ограниченный staging-доступ.


### 2.4 Ограничения и требования для восстановления доступа

| ID | Требование | Кто | Блокирует |
|---|---|---|---|
| ACC-1 | Если `dotspb19` нужен: выпустить новый ключ или обновить `expiry-time` (в будущем) в `/var/lib/daibilet-dotspb19/.ssh/authorized_keys`, сохранив `restrict` и forced command. Старый ключ не продлевать «молча» | owner/root SPB | staging-доступ DOT |
| ACC-2 | Автоматический транспорт артефактов SPB -> MSK: отдельная пара ключей. Рекомендуется pull с MSK: приватный ключ только на MSK (0600, вне репозитория), публичный - в `authorized_keys` SPB с `restrict,from="201.24.125.184",command="rsync --server --sender ..."`; UFW уже пускает `.184:22`. Для push - зеркальный ограниченный ключ на MSK | owner | фазы 2+ |
| ACC-3 | Отдельный Unix-пользователь/сервис для вычислений SPB (не `deploy`, не finance): свой workspace, свои systemd-юниты, свои секреты, без доступа к `/opt/daibilet-finance/app/.env` | owner | размещение compute |
| ACC-4 | Отдельная роль(и) каталога в MSK PostgreSQL для SPB-задач (least privilege, без DDL/finance DB) либо read-only replica; доступ через шифрованный туннель/allowlist, не через публичный `5437` | owner + Codex (packages/db/contracts) | импорт/TC sync/типизация |
| ACC-5 | Прямой SSH оператора с ноутбука: при необходимости добавить host-route `/32` для `85.193.80.159` и source IP в UFW SPB; VPN целиком не отключать | owner | удобство, не блокирует |
| ACC-6 | Секреты SPB compute: TC/TEP токены только в отдельном root-owned `0600` файле/EnvironmentFile сервиса; не в артефактах, не в логах, не в общих `.env`. На `.159` действует lock «нет TC/TEP secrets» - см. §4 | owner | размещение compute |

Найденные при проверке (не менялись) замечания безопасности: на SPB effective sshd `PasswordAuthentication yes`; у `deploy` на SPB `NOPASSWD: ALL`; на MSK UFW inactive, PostgreSQL `:5437` слушает `0.0.0.0` и доступен из SPB; `NTPSynchronized=no` на обоих хостах.


---

## 3. Схема SPB -> MSK

### 3.1 Целевое разделение ответственности

| Контур | Хост | Отвечает | Не делает |
|---|---|---|---|
| SPB compute | Отдельный узел: временный небольшой SPB compute до мая или VDS 32 GB / 2×480 GB NVMe после мая; `.159` только при отдельном решении owner и изоляции | импорт, TC/TEP sync, типизация, обработка изображений, DTO R2 build, Lite Events generation, подготовка Sitemap | не обслуживает публичный трафик, не публикует в live, не держит publish-ключи/роль, не пишет в finance PG, не смешивается с finance |
| SPB finance | `85.193.80.159` (`.159`) - остаётся как есть | pay/supplier/finance-api, finance PG, checkout, YooKassa webhooks, supplier LK | не импортирует TC/TEP, не участвует в catalog sync, не держит TC/TEP secrets |
| MSK serving | `201.24.125.184` | Web/SSR/RSC, Public API, поиск, checkout bridge, хранение каталога и публикация проверенных поколений | не выполняет тяжёлый build/импорт после cutover (остаётся как standby/rollback) |

```mermaid
flowchart LR
  subgraph SPB["SPB compute (отдельный узел; после мая - VDS 32GB/2x480GB NVMe)"]
    IMP[Import / TC sync / TEP sync / typization]
    IMG[Image processing: sharp derivatives]
    DTO[DTO R2 build: public-catalog-dto v3]
    LITE[Lite Events generation]
    SM[Prepared Events sitemap: capture/render/stage]
    OUT[(outgoing/kind/run-id/<br/>files + manifest.json + .ready)]
    IMP --> OUT
    IMG --> OUT
    DTO --> OUT
    LITE --> OUT
    SM --> OUT
  end

  subgraph FIN["SPB finance .159 (остаётся без изменений)"]
    FAPI[pay / supplier / finance-api]
    FPG[(finance PG port 5437)]
    FAPI --- FPG
  end

  subgraph MSK["MSK: truth + serving + single publisher"]
    PULL[Single publisher: pull + verify SHA-256]
    INBOX[(artifact-inbox: verified temp)]
    R2[(PostgreSQL catalog_pointer<br/>publish_local / rollback_local)]
    LKG[(pg-committed-lkg.json)]
    LITE_DIR[(Lite generations pointer.json)]
    SM_DIR[(prepared sitemap bundle pointer.json)]
    ASSETS[(apps/web/public/images)]
    API[Public API / Web / SSR / RSC]
    R2 --> LKG --> API
    LITE_DIR --> API
    SM_DIR --> API
    ASSETS --> API
    PULL --> INBOX
    INBOX --> R2
    INBOX --> LITE_DIR
    INBOX --> SM_DIR
    INBOX --> ASSETS
  end

  OUT -. "SSH/SCP pull (existing pattern, restricted key, MSK initiates)" .-> PULL
  API -. "HTTPS API / projection (как сейчас, без shared DB)" .-> FAPI
```

Границы:
- **Финконтур остаётся на `.159`** и не смешивается с compute: pay/supplier/finance-api, finance PG, YooKassa webhooks и supplier LK не мигрируют; TC/TEP secrets на `.159` не появляются.
- **Единственный издатель** - MSK: только он имеет право писать в live-каталоги/MSK PostgreSQL publication-ролями. SPB/VDS compute не имеет publish-учётных данных.
- **Транспорт** - существующий SSH/SCP/rsync-канал (как GHA -> MSK для `.next`), без нового object storage/очереди. Объектное хранилище (S3/Cloudflare R2 bucket) в коде отсутствует и не вводится.
- **Протокол публикации** - существующий: DTO R2 (`catalog_pointer.publish_local/rollback_local`, LKG, epoch/checksum/seen), Lite Events (`pointer.json` + `generations/gen-<seq>-<sha16>/manifest.json` + lease), prepared sitemap (`pointer.json` + immutable manifest + revisions/counts/lease), web artifact swap (`.next.incoming` -> `.next` + `.next.prev` + health restore). Никаких параллельных форматов.

### 3.1.1 Куда девать финконтур (варианты и рекомендация)

Финконтур сейчас - `.159` (`spb-3-vm-ukly`): nginx+TLS `pay`/`supplier`/`finance-api`, finance API `127.0.0.1:4100` (~400 MiB RSS), finance PG `127.0.0.1:5437` (14 MB, 74 таблицы), YooKassa reconcile timer. Он невелик по ресурсам, но критичен по риску и закреплён lock'ом за `.159`.

| Вариант | Что делать | Плюсы | Минусы / риски | Вывод |
|---|---|---|---|---|
| **A. Оставить finance на `.159`, compute - на отдельном узле** | `.159` не трогать; compute: до мая - либо оставить на MSK (при <=100 городах нагрузка ниже), либо временный небольшой SPB compute-узел; после мая - VDS 32 GB / 2×480 GB NVMe только под compute | Сохраняет lock и текущий платёжный контур; нет миграции DNS/TLS/YooKassa/finance PG; нет shared kernel/секретов с compute; минимальный риск для checkout; VDS получает полный ресурс | Нужен отдельный узел/VDS (затраты); до мая либо ждать VDS, либо временный узел | **Рекомендуется** |
| **B. Временно разместить compute на `.159`** | Отдельный Unix-пользователь/каталог/секреты, cgroup CPU/RAM, запрет доступа к finance `.env`/PG; TC/TEP secrets только в отдельном `0600` файле | Не нужен новый узел до мая; 100-городской профиль помещается по RAM/CPU при лимитах | Прямо противоречит текущему lock (TC/TEP secrets на finance-хосте); общий kernel/диск/сеть с платежами; риск деградации checkout при image/DTO batch; требует явного решения owner | Только как исключение по явному GO, не постоянная схема |
| **C. Перенести finance на MSK/VDS/новый узел** | Миграция pay/supplier/finance-api, finance PG, TLS/DNS, YooKassa webhook, секретов, supplier LK | Освобождает `.159` под compute | Дорого и рискованно: DNS/TLS, webhook re-registration, простой платежей, координация с Codex/owner, дублирование ролей; смешивание finance с catalog-host или compute-хостом противоречит разделению | **Не рекомендуется**; если объединять - только отдельный finance-узел/контейнер, не на MSK каталога и не на compute VDS без изоляции |

**Рекомендуемая целевая схема:** три независимых контура - `.159` = battle finance (без изменений), отдельный SPB compute (временный узел или MSK до мая, затем VDS 32 GB / 2×480 GB NVMe), `.184` MSK = каталог, serving и единственный издатель. Связь catalog <-> finance остаётся только через HTTPS API/projection, как сейчас; общих БД и секретов между контурами нет. Вопрос placement остаётся DEC-1 у owner; до его решения compute не переносится.


### 3.2 Существующие механизмы, которые переиспользуются (проверено на production)

**DTO R2 (основной протокол публикации каталога)**

- PostgreSQL schema `catalog_pointer`: `artifact(digest PK, dto text, source_ms, run_id UNIQUE)`, `seen(digest, run_id, content)`, `pointer(one=true, epoch, source_highwater, digest, prior_digest, rejected_content)`, view `active_snapshot(epoch, dto, checksum)`.
- Функции (SECURITY DEFINER, гранты только отдельным ролям):
  - `publish_local(body text, sha text, source bigint, run text, semantic text)` - проверяет `sha256(utf8(body)) = sha`, `source > source_highwater`, идемпотентность по `digest` через `seen`, семантический reject, увеличивает `epoch`, сохраняет `prior_digest`, чистит старые artifact, возвращает `(epoch, active)`;
  - `rollback_local(expected bigint, target text)` - атомарный откат на `target` при совпадении `epoch`, увеличивает `epoch`, переносит текущий digest в `prior_digest`.
- Текущее состояние production: `epoch=674`, `digest=9cbb4e11...`, checksum совпал с sha256 файла `var/cache/public-catalog-dto.json`; LKG `var/pointer-r2-prep.6iUNgRZ2/pg-committed-lkg.json` (27.7 MB).
- Единственный publisher-скрипт: `/opt/daibilet/scripts/publish-local-catalog-pointer.mjs` (overlay вне Git): принимает абсолютный путь и `run-id dto-<num>-<num>`, читает файл с `O_NOFOLLOW`, проверяет v3 (version/builtAt/expiresAt/staleUntil/sessions/id/размер <= 64 MB), считает `sha256(bytes)` и `semantic` (без builtAt/expiresAt/staleUntil), требует отдельный `DAIBILET_PG_CATALOG_PUBLISHER_URL` != `DATABASE_URL`, вызывает `publish_local` в транзакции с `lock_timeout=1s`, `statement_timeout=8s`, логирует `catalog_pointer_local_result {epoch, active, sha, runId}`.
- Reader: systemd drop-in `90-catalog-pointer-r2.conf` для `daibilet-api` и `daibilet-catalog-dto-rebuild`: `DAIBILET_PG_TRANSACTIONAL_CATALOG=1`, `DAIBILET_PG_IDLE_POLL=1`, `DAIBILET_PG_COMMITTED_LKG=...`, `EnvironmentFile` с `DAIBILET_PG_CATALOG_READER_URL` (read-only роль; проверяется, что у роли нет publish/rollback прав) и writer.env с publisher URL. Warm path: чтение `active_snapshot`, fallback на LKG/предыдущую память; cold-start без снимка возвращает 503 (`PublicCatalogUnavailableError`), а не строит SQL inline.
- Текущий rebuild wrapper `deploy/cron/rebuild-public-catalog-dto.sh`: flock по `<snapshot>.lock`, timeout 180 s, `DAIBILET_CATALOG_REBUILD_MODE=inline`, после успешной записи вызывает publisher при `DAIBILET_PG_CATALOG_PUBLISH=1`.

**Lite Events generation (ветка `feat/lite-events-readpath-20261222` @ `816648c85`, в production не включён)**

- Формат: `<dir>/pointer.json {version, current, previous}`, `generations/gen-<seq>-<sha16>/manifest.json`, `facets.json`, `cities/c-<n>.json`; в manifest SHA-256/bytes/counts каждого файла, lease `validFrom/validUntil`, sequence; запись temp+fsync, проверка чтением, atomic rename, `publisher.lock`, `previous` для отката; reader fail-closed -> R2.
- Флаг `DAIBILET_LITE_EVENTS` default OFF; `DAIBILET_LITE_EVENTS_DIR` задаёт каталог; есть CLI `lite-events:build` / `lite-events:rollback`. Продюсер по документу задуман «вне MSK».
- Отчёт: `docs/reports/2026/daibilet-lite-events-readpath-2026-12-22.md` (на ветке); полный DTO на Lite read-path не читается; R2 остаётся контролем и путём отката.


**Prepared Events sitemap (уже в production)**

- Каталог `/opt/daibilet/var/sitemap-snapshots/events176-cut-1797874720838/`: `pointer.json {version, watermark, current, previous}`, immutable `events-<uuid>/manifest.json` + `events.xml`, `receipt.json`.
- Manifest: `scope`, `sequence`, `validFrom`, `validUntil`, `revisions {r2, freshness, eventPage, calendar}`, `counts {catalogItems, freshness, eventPages}`, `xml.events {sha256, bytes}`. В production revisions `r2` привязан к DTO R2.
- Цикл: `daibilet-events-sitemap-cycle.timer` каждые 10 минут, `run-cycle.sh` capture -> render -> stage -> accept, accepted=true, lease ~1 час; rollback pointer на previous; alert observer проверяет pointer/manifest/XML SHA/lease/lock/cycle и пишет алерты (Telegram) без чтения публичного HTTP/SQL.
- Документы: [prepared-events-sitemap.md](../../prepared-events-sitemap.md), [prepared-events-sitemap-alert-observer.md](../../prepared-events-sitemap-alert-observer.md).

**Web/artifact перенос**

- GHA `Deploy MSK web`: build `.next` в CI, `tar` -> `/tmp/daibilet-web-next.tgz`, `scp` на MSK, затем `deploy/scripts/swap-web-next-artifact.sh` под `flock` deploy-lock: распаковка в `.next.incoming`, проверка `BUILD_ID`/`prerender-manifest.json`, `.next` -> `.next.prev`, `.next.incoming` -> `.next`, health-check и автоматический restore `.next.prev` при провале. Это существующий шаблон «один артефакт + SHA/маркер + атомарная замена + rollback».

### 3.3 Транспорт и единый издатель (без параллельной архитектуры)

1. **Producer staging (SPB).** Каталог `/opt/daibilet-compute/outgoing/<kind>/<run-id>/` (root/deploy, без секретов). Запись только в temp + fsync, затем atomic rename в `run-id` и отдельный `.ready` через rename. `manifest.json`:
   - `schema`, `kind` (`catalog-dto`, `lite-events`, `prepared-events-sitemap`, `images`, `import-payload`), `run_id`, `producer {host, git_sha, started_at, finished_at}`;
   - `source` - ревизии/watermark входа (`r2`, `freshness`, `eventPage`, `calendar`, `db_source_ms`/`source_highwater`, counts);
   - `files[] {path, sha256, bytes}`; суммарный `manifest_sha256` (или SHA-256 манифеста считается на MSK);
   - `lease/valid_until` там, где поколение имеет TTL; `sequence` для поколений.
2. **Transfer.** MSK инициирует pull по SSH (как существующий GHA -> MSK, но в обратную сторону, read-only ключ с forced `rsync --server --sender`). Артефакт приходит в `/opt/daibilet/var/artifact-inbox/<kind>/<run-id>/` (запись `.part`, затем rename). Push-вариант допустим только с отдельным restricted-ключом на MSK и тем же inbox-контрактом. Никаких прямых записей SPB в live-каталоги, БД publication-роли или nginx/root.
3. **Verify (MSK publisher).** До любого применения:
   - пересчитать SHA-256 каждого файла и сверить `bytes`, `manifest`, schema, отсутствие `..`/symlink/абсолютных путей; лимиты размеров;
   - проверить `producer.git_sha` по allowlist и `source`-ревизии/`source_ms`/`sequence` против текущего указателя/`source_highwater`; отклонить stale, конфликтующий или просроченный (`validUntil`) артефакт;
   - проверить, что `run-id` не применялся с другим digest (idempotency); повторный тот же digest = no-op с записью в журнал.
4. **Apply.** Только MSK:
   - `catalog-dto`: копия/ссылка на проверенный файл в защищённый каталог, запуск существующего `publish-local-catalog-pointer.mjs` (тот же `publish_local`, та же роль, тот же `source=builtAt`, семантический hash; idempotency `seen`; `prior_digest` для rollback; обновление LKG читателем). Никакой второй таблицы/формата DTO не создаётся.
   - `lite-events`: приём immutable generation в каталог поколений; проверка manifest SHA/counts/lease/sequence > current; atomic pointer rename; previous сохраняется. Reader flag остаётся OFF до отдельного GO.
   - `prepared-events-sitemap`: проверка manifest/XML SHA/revisions/counts/lease/sequence > watermark; atomic pointer rename; previous сохраняется; alert observer и rollback продолжают работать без изменений.
   - `images`: аддитивная установка новых/изменённых файлов под `apps/web/public/images` по manifest: temp в том же FS -> fsync -> atomic rename; существующие файлы предварительно сохранить в `.prev/<run-id>/`; автоудаление файлов запрещено; проверка `hub:check-image-quality` и HTTP 200/checksum.
   - `import-payload`: только если принят отдельный DB-контракт (см. §4 DEC-2); применяет MSK-издатель, а не SPB напрямую.
5. **Locking / single publisher.** Deploy-lock/flock по kind; один активный producer на kind (lease/leader в SPB + отказ MSK-издателя при конкурентном `run-id`); один активный `epoch` для DTO (существующий `source_highwater` + `seen` уже защищают от повторного применения).
6. **Журналирование.** JSON-события на SPB (`artifact_built`, `artifact_ready`) и MSK (`artifact_pulled`, `artifact_verified`, `artifact_applied`, `artifact_rejected`, `artifact_rolled_back`) с `run_id`, `kind`, `sha256`, `bytes`, `epoch/sequence`, `git_sha`, длительностями. Отдельный append-only ledger MSK `/var/lib/daibilet-artifacts/applied.jsonl` + receipts в inbox; алерты по freshness/lease/lock/циклу - через существующий паттерн sitemap alert observer (без нового стека мониторинга).
7. **Rollback.**
   - DTO R2: существующий `rollback_local(expected_epoch, target_digest)` (pointer -> target, prior -> текущий, epoch+1, rejected_content), затем проверка `active_snapshot`/API; без ручных UPDATE.
   - Lite/sitemap: существующий rollback pointer на previous.
   - images: восстановление `.prev/<run-id>` по manifest.
   - import DB: PG backup/restore (единственный путь для данных БД); до включения SPB-записи в БД - свежий dump + проверенный restore drill.
8. **Retention.** SPB хранит outgoing последних N поколений до подтверждения MSK (receipt), MSK inbox чистится после apply + 1 предыдущего поколения; старые generations удаляются по политике «current + previous».


### 3.4 Матрица артефактов и владельцев публикации

| Артефакт | SPB производит | MSK проверяет и публикует | Существующий протокол | Rollback |
|---|---|---|---|---|
| DTO R2 v3 | `public-catalog-dto.json` + `sha256` + `semantic` + `source=builtAt` | `publish-local-catalog-pointer.mjs` -> `publish_local` | `catalog_pointer` + LKG + epoch | `rollback_local` (prior digest) |
| Lite Events | `generations/gen-*` + `manifest` + `pointer` | accept generation, atomic pointer | `lite-events-generation` (ветка) | pointer -> previous; `DAIBILET_LITE_EVENTS=0` -> R2 |
| Prepared Events sitemap | `events-<uuid>` + manifest + XML + pointer | accept generation/pointer | prepared sitemap + alert observer | pointer -> previous |
| Images | derivatives + `manifest.json` | additive install + verify + quality check | `.prev` + atomic rename | restore `.prev` |
| Import / TC/TEP sync / typization | payload/diff + logs | применение через существующий DB-контракт (после DEC-2) | текущие sync-скрипты + БД | PG dump/restore; повторный sync |

---

## 4. Список необходимых изменений

Ниже - только план. В рамках этой задачи production, DNS, nginx, firewall, systemd, миграции не менялись.

| ID | Область | Что изменить/решить | Кто | Блокирует |
|---|---|---|---|---|
| DEC-1 | Размещение compute | Решить: отдельная SPB VM/контейнер под compute (рекомендуется) или явное изменение lock для `.159` (изолированный сервис/пользователь, отдельные секреты, cgroup-лимиты, без доступа к finance). Текущий lock запрещает TC/TEP secrets и catalog sync на finance-хосте. Уточнение владельца: до мая 2027 <=100 городов, далее VDS 32 GB / 2×480 GB NVMe | owner | все фазы cutover |
| DEC-2 | Доступ к каталогу БД | Каталог остается на MSK. Определить топологию: (A) выделенная least-privilege роль + SSH-туннель к MSK PG; (B) read-only replica SPB + отдельный write-back контракт; (C) импорт/TC sync пока оставить на MSK, на SPB переносить только stateless-артефакты. Нужны роли/гранты и миграционный план (Codex) | owner + Codex | импорт/TC sync/типизация |
| BASE-1 | Baseline production | Зафиксировать и версионировать фактический production overlay: `/opt/daibilet` detached `d42ceb398` + 72 грязных файла; `catalog-pointer.sql`, `publish-local-catalog-pointer.mjs`, изменения `public-catalog.dto.ts`/`server-entry.ts`, systemd drop-ins `90-catalog-pointer-r2.conf`, `reader.env`/`writer.env` (схема, без секретов). Без этого SPB-сборка не гарантирует совместимость с MSK reader | owner + Cline/Codex | фазы 2+ |
| ACC-1..6 | Доступы | См. §2.4: новый ключ/expiry для `dotspb19` (если нужен), отдельный transport-ключ pull, отдельный compute-пользователь, DB-роль, при необходимости host-route/UFW source IP | owner | фазы 1+ |
| CODE-1 | Транспорт/издатель | Реализовать (отдельным PR, с тестами): artifact manifest/inbox, pull+verify, ledger, idempotency, reject stale/expired, receipts, JSON-логи; переиспользовать существующие publisher-скрипты/протоколы, не создавать второй формат DTO | Cline + Codex review | фазы 2+ |
| CODE-2 | Изображения | Манифест новых/изменённых изображений + аддитивный atomic installer + `.prev` rollback + проверка качества; не удалять существующие файлы автоматически | Cline | фаза 3 |
| CODE-3 | Lite/sitemap | Приём и валидация внешних generations на MSK (manifest SHA/counts/lease/sequence, pointer swap), CLI rollback; ветку Lite Events отревьюить и смержить отдельно, флаг оставить OFF | Cline | фаза 5 |
| CODE-4 | SPB сервисы | Отдельный пользователь/workspace `/opt/daibilet-compute`, systemd-юниты и таймеры для compute, cgroup `MemoryMax/CPUQuota`, `Nice/ionice`, swap, единый compute-lock; секреты отдельным `0600` EnvironmentFile; pnpm зафиксировать `11.7.0` через corepack | owner/ops | фазы 1+ |
| SEC-1 | Безопасность | MSK: включить UFW/ограничить 5437 (bind 127.0.0.1 + туннель либо allowlist), проверить доступность из интернета; SPB: пересмотреть `PasswordAuthentication yes` и `deploy NOPASSWD: ALL`; NTP-синхронизация на обоих хостах (`NTPSynchronized=no`) | owner | до фазы 4 |
| OPS-1 | Ресурсы MSK | Довести `/` до <=70% (сейчас 78%, 18 GB free) по runbook, без удаления активных volumes/`.next`/`.next.prev`/исходников/бэкапов; заложить retention для inbox/artifact и роста каталога (100 городов до мая, 300 после VDS) | owner/ops | до фазы 4 |
| HW-1 | Переход на VDS | К маю подготовить VDS 32 GB RAM / 2×480 GB NVMe (CPU уточнить, рекомендуется >=8 vCPU), повторить Phase 1-2 и перенести compute-юниты; протоколы публикации не менять | owner/ops | после мая |
| MERGE-1 | Ветки | Отдельные review/merge gates: `feat/lite-events-readpath-20261222` @ `816648c85`; prepared sitemap изменения; production drift reconciliation | owner/Cline | фаза 5 |
| VERIFY-1 | Приёмка | Матрица parity/производительности: DTO semantic/sha + HTTP parity; Lite vs R2 JSON; sitemap loc/lastmod; image HTTP/quality; RSS/PSS/CPU/время; 24h наблюдение | Cline/Codex | каждая фаза |


---

## 5. План миграции по этапам

Общее правило: каждый этап начинается только после явного GO владельца, выполняется на отдельном SHA/ветке, production-конфиги меняются только в согласованное окно; MSK-путь остаётся рабочим до подтверждённой приёмки. Ни один этап не выполнен в этой задаче.

### Phase 0 - Freeze baseline и план (без изменений runtime)

- Зафиксировать production overlay (`BASE-1`): SHA-256 файлов, systemd drop-ins, схема `catalog_pointer`, роли/гранты (без секретов), параметры LKG/reader, точные версии `publish-local-catalog-pointer.mjs`/`rebuild-public-catalog-dto.sh`.
- Снять read-only эталон: текущий active DTO (epoch/digest/checksum/sha файла/semantic), ответы ключевых API/URL (home, /events, city hub, EventPage, venue), sitemap pointer/XML sha, Lite baseline (на ветке).
- Проверить/подтвердить схему стенда SPB (где размещать compute) и список секретов, которые допустимы на SPB (owner).
- Выход: `baseline manifest` + подписанный перечень изменений; rollback-точка: текущие поколения MSK остаются нетронутыми.
- Rollback: не требуется (только документы/снимки).

### Phase 1 - Доступы и подготовка SPB (инфраструктура, без публикации)

- ACC-1..6: transport-ключ pull (restricted), compute-пользователь, отдельные секреты, при необходимости новая SPB VM/изоляция; NTP проверка; swap/cgroup.
- Установить Node 22.x + corepack `pnpm@11.7.0` (не 12.x), checkout репозитория в отдельный каталог `/opt/daibilet-compute/release` на согласованном SHA; отдельный `.env` без finance-секретов.
- MSK: `OPS-1` диск <=70%, `SEC-1` закрыть публичный 5437/UFW, создать `artifact-inbox` и ledger-каталог (root/deploy, права 0750/0640).
- Проверить egress SPB к TC/TEP (уже TCP/443 OK 22.12) реальными read-only вызовами без записи.
- Выход: SPB готов запускать read-only/локальные сборки; MSK не изменил поведение.
- Rollback: отключить/удалить новые SPB-юниты и ключи; finance-сервисы не затронуты.

### Phase 2 - Shadow-сборки на SPB (без публикации)

- SPB собирает DTO R2 v3, Lite Events generation, prepared sitemap из согласованного входа (read-only копия/реплика/туннель по DEC-2). Ничего не отправляется в live MSK.
- Сравнение с MSK:
  - DTO: sha256/semantic (без builtAt/expiresAt/staleUntil), counts/cities/слотов; HTTP parity на одинаковом входе (главная, /events, city hub, фильтры/пагинация/фасеты, EventPage).
  - Lite: JSON parity с R2 по билетным данным, сортировкам, фильтрам, пагинации, фасетам (по ветке); память/время.
  - Sitemap: loc/lastmod/counts/XML SHA (при одинаковых revisions), время цикла.
- Замеры RSS/PSS/CPU/время/пиковый размер на SPB при фиксированном входе; проверить отсутствие OOM на целевом срезе до 100 городов (до мая) и отдельно на 300-городском сценарии для VDS после мая (см. §6).
- Выход: parity=0 расхождений (или документированные ожидаемые), ресурсы в пределах; подписанный отчёт.
- Rollback: выключить SPB-таймеры; MSK продолжает штатную работу.

### Phase 3 - Обработка изображений на SPB (аддитивно)

- SPB формирует `images` manifest для новых/изменённых производных (card/thumb/hero/og/inline и т.п.) с SHA-256/bytes; MSK publisher проверяет manifest, сохраняет `.prev/<run-id>`, раскладывает atomic rename, запускает `hub:check-image-quality`.
- Запрещено: автоудаление, перезапись без `.prev`, запись в nginx/root.
- Проверка: live HTTP 200, checksum совпадает, визуальная/техническая проверка (`hub:check-image-quality`), отсутствие регрессий размера/качества; при ошибке - restore `.prev`.
- Выход: новый поток изображений работает; MSK image-скрипты остаются как fallback.
- Rollback: restore `.prev`, отключить приём `images` в publisher; MSK продолжает генерировать локально.

### Phase 4 - DTO R2: первая публикация с SPB

- Включить приём `catalog-dto` в MSK publisher (pull -> verify -> `publish-local-catalog-pointer.mjs`); SPB-сборка остаётся единственным активным builder-ом на период cutover; MSK таймер DTO переводится в standby с явным GO (не удаляется).
- Проверить: `publish_local` вернул `active=true`, epoch увеличился ровно на 1, `source_ms` > prior, checksum совпал; LKG/API видят новый epoch; cold-start не отдаёт 503; API/Web smoke, отсутствие SIGKILL/рестартов, время сборки/памяти.
- Если `active=false` (duplicate/stale) - разобрать причину, не форсировать.
- Выход: 24 часа стабильных циклов с SPB (или согласованное окно), далее - решение о постоянной роли.
- Rollback: `rollback_local(expected_epoch, previous_digest)` через publisher-роль; вернуть MSK-таймер; проверить API/ISR на предыдущем DTO; при необходимости - восстановить LKG из `prior_digest`.


### Phase 5 - Lite Events и prepared sitemap generations

- Сначала отдельный review/merge `MERGE-1` и приёмка ветки Lite; флаг `DAIBILET_LITE_EVENTS` остаётся OFF.
- SPB публикует generations в MSK-совместимом формате (`pointer.json`, `generations/gen-*`, manifest SHA/lease/sequence); MSK publisher принимает generation только при монотонном sequence и валидном lease, atomic pointer, previous сохраняется.
- Sitemap: SPB формирует immutable bundle с `revisions {r2, freshness, eventPage, calendar}` и counts; MSK принимает и переключает pointer; alert observer и rollback продолжают работать.
- Проверка: pointer/lease/manifest/XML SHA; sitemap loc/lastmod parity; Lite JSON parity с R2; отдельным GO - включение Lite flag на канареечное окно и затем полное; отдельным GO - перевод sitemap на внешний producer.
- Rollback: pointer -> previous; `DAIBILET_LITE_EVENTS=0` -> R2; вернуть MSK prepare/cycle.

### Phase 6 - Импорт, TC/TEP sync, типизация (после DEC-2)

- Предусловие: решена топология БД (DEC-2), есть least-privilege роль/реплика/туннель, свежий PG dump и проверенный restore drill; MSK-таймеры `tc-catalog-sync` (03:20) и при необходимости `tep-catalog-sync` остаются рабочими до подтверждения.
- Сначала dry-run/малый батч (`tc:sync --ids=...`) на SPB, сверка counts/invariants (`check:sync-invariants`), затем полный nightly-прогон на SPB в согласованном окне; MSK-таймер на окно выключается только явным GO.
- Изображения/обложки, созданные импортом, идут через `images` manifest (§Phase 3), а не напрямую на MSK-диск.
- Проверка: количество импортированных events/sessions, отсутствие ошибок строк/savepoint, invariants, последующий DTO rebuild (epoch/checksum), отсутствие роста ошибок провайдеров.
- Rollback: вернуть MSK-таймер; при повреждении данных БД - restore из dump (только по процедуре); при частичных данных - остановить sync и разобрать до продолжения.

### Phase 7 - Steady state

- SPB: compute-таймеры/юниты под cgroup-лимитами, монотонные lease, алерты freshness; MSK: web/API/search/checkout + single publisher.
- 24-часовое (и недельное) наблюдение: возраст DTO `< 16 min`, sitemap lease ok, Lite fallback=0 (если включён), диск MSK <=70%, ошибки 5xx/SSR, задержки API, отсутствие OOM/рестартов.
- Документировать runbook эксплуатации (кто/what/rollback для каждого kind), обновить `docs/current-state.md`/`decision-log.md` после фактического решения владельца.
- Поддерживать готовность возврата на MSK (§8) и периодический drill rollback.

### Phase 8 - Переход на VDS 32 GB / 2×480 GB NVMe (к маю / после мая 2027)

- До мая 2027 удерживать не более 100 городов и собирать фактические метрики на этом срезе; это подтверждает sizing и снимает необходимость 300-городского прогона до переезда.
- Provision нового VDS: 32 GB RAM, 2×480 GB NVMe (CPU в уточнении не указан; рекомендуется >=8 vCPU), отдельные каталоги/диски под workspace и artifacts/cache, swap 4 GB, cgroup-лимиты, NTP, те же restricted-ключи и firewall-политику. Compute остаётся без publish-прав и без finance-секретов.
- Повторить Phase 1-2 на VDS (baseline, parity, 300-городской benchmark), затем перенести compute-юниты/таймеры на VDS в согласованное окно; MSK-путь остаётся standby до 24h подтверждения. Протоколы публикации (DTO R2/Lite/sitemap/images) не меняются.
- Rollback: вернуть compute-юниты на прежний SPB-узел; MSK продолжает serving/publication.



---

## 6. Оценка ресурсов: до мая - 100 городов, далее VDS 32 GB / 2×480 GB NVMe

### 6.1 Базовые измерения 22.12.2026 (не прогноз)

- DTO: 4096 sessions, 201 city key, 25.07 MiB, сборка 21 s на 4 vCPU; исторические пики до 2.5 GiB RSS / timeout 180 s; лимиты MSK drop-in 3.5 GiB MemoryMax.
- БД: 4.1 GB; Event 189k, EventSession 190k, Venue 6.2k, City 480, EventPage 11k, EventPageRevision 75k, ProviderLink 567k.
- Sitemap: 4072 catalogItems, 1942 EventPages, XML 973 KB, цикл 13 s / 10 мин.
- Изображения: 2.8 GB, 92 подкаталога.
- SPB свободно: 66 GB диска, 6911 MiB RAM, 4 vCPU, swap 0; finance занимает ~400 MiB + PG.
- RTT SPB <-> MSK ~10-12 ms.

### 6.2 Ближайший период: до мая 2027 - не более 100 городов (оценка, требует benchmark в Phase 2)

Допущения: активный DTO ограничен <=100 city keys (сейчас 201); исторические данные в БД не удаляются, поэтому размер БД MSK не уменьшится автоматически, а оценка отражает активный каталог. Сценарии: low - 100 компактных городов, expected - средний профиль, high - 100 городов с плотным каталогом (как сейчас по числу сессий).

| Метрика | Сейчас (201) | 100 low | 100 expected | 100 high |
|---|---:|---:|---:|---:|
| City keys в DTO | 201 | 100 | 100 | 100 |
| Sessions в DTO | 4 096 | ~1 800 | 2 600-3 200 | 3 600-4 100 |
| Размер DTO v3 | 25.1 MiB | 11-13 MiB | 15-19 MiB | 21-25 MiB |
| DTO build время (4 vCPU) | 21 s | 10-16 s | 15-28 s | 20-35 s |
| DTO пик RAM (оценка) | ~1.5-2.5 GiB (истор. 2.5) | 1.5-2.0 GiB | 2.0-3.0 GiB | 2.5-3.2 GiB |
| Lite generation (все city docs + facets) | 24.8 MiB (на 3852/187) | 12-15 MiB | 17-21 MiB | 23-26 MiB |
| Lite city doc max | ~6.2 MiB (Москва, 3852) | 3-4 MiB | 4-6 MiB | 6-7 MiB |
| Sitemap events.xml | 973 KB (4072/1942) | 450-550 KB | 600-800 KB | 850 KB-1.0 MB |
| Sitemap цикл | 13 s / 10 мин | 8-12 s | 10-18 s | 12-22 s |
| DB размер MSK (история не удаляется) | 4.1 GB | 4.1-4.2 GB | 4.1-4.5 GB | 4.3-4.8 GB |
| Images tree | 2.8 GB | 2.8-2.9 GB | 2.8-3.0 GB | 2.9-3.2 GB |
| Входящий трафик DTO/цикл | 25 MiB | 11-15 MiB | 15-21 MiB | 21-25 MiB |
| Sitemap трафик | ~1 MB / 10 мин (~140 MB/сут) | ~65-80 MB/сут | ~85-115 MB/сут | ~120-145 MB/сут |
| SPB рабочий диск (repo+deps+2 поколения+inbox/логи) | - | 6-8 GB | 7-10 GB | 8-12 GB |
| MSK свободный диск | 18 GB (78% used) | требуется >=6 GB освободить до cutover | то же | то же |

Вывод для ближайшего периода: текущий SPB (4 vCPU / 8 GiB, 66 GB free) выдерживает 100-городской срез при изоляции и добавленном swap/cgroup; без swap остаётся риск OOM на пике 2.5-3.2 GiB. Finance-контур и lock `.159` остаются отдельным blocking-вопросом DEC-1.


### 6.3 После мая: VDS 32 GB RAM + 2×480 GB NVMe, сценарий 300 городов

VDS 32 GB RAM снимает риск OOM: даже high-сценарий 300 городов оценивается в 4-5 GiB пика DTO, остаётся большой запас (cgroup-лимиты и расписание всё равно нужны, чтобы не конкурировать с image batch/TC sync). 2×480 GB NVMe (960 GB raw) дают запас по диску и I/O: рабочий набор 300 городов - 15-28 GB; можно разделить workspace и artifacts/cache, хранить baseline images/generations/локальные копии. CPU в уточнении не указан; для 300 городов рекомендуется >=8 vCPU, если планируется совмещать DTO+Lite+images+sync. SPB/VDS остаётся compute-контуром, не источником истины каталога: БД и публикация остаются на MSK, поэтому очистка диска MSK до <=70% требуется независимо от VDS.

| Метрика | Сейчас (201) | 300 low | 300 expected | 300 high |
|---|---:|---:|---:|---:|
| City keys в DTO | 201 | 300 | 300 | 300 |
| Sessions в DTO | 4 096 | 4 300-4 500 | 4 900-5 300 | 6 100 |
| Размер DTO v3 | 25.1 MiB | 27-29 MiB | 31-35 MiB | 38-40 MiB |
| DTO build время (оценка, >=8 vCPU) | 21 s (4 vCPU) | ~15-25 s | ~20-35 s | ~30-50 s |
| DTO пик RAM (оценка) | ~1.5-2.5 GiB (истор. 2.5) | 2.5-3.2 GiB | 3.2-4.0 GiB | 4.0-5.0 GiB |
| Lite generation (все city docs + facets) | 24.8 MiB (на 3852/187) | 28-31 MiB | 33-38 MiB | 40-44 MiB |
| Lite city doc max | ~6.2 MiB (Москва, 3852) | 7-8 MiB | 8-10 MiB | 10-12 MiB |
| Sitemap events.xml | 973 KB (4072/1942) | 1.0-1.1 MB | 1.15-1.3 MB | 1.3-1.5 MB |
| Sitemap цикл | 13 s / 10 мин | 12-18 s | 15-25 s | 20-35 s |
| DB размер MSK | 4.1 GB | 5.5-6.0 GB | 6.5-7.5 GB | 8.0-9.0 GB |
| Images tree | 2.8 GB | 3.2-3.5 GB | 3.8-4.2 GB | 4.5-5.0 GB |
| Входящий трафик DTO/цикл | 25 MiB | 27-29 MiB | 31-35 MiB | 38-40 MiB |
| VDS рабочий набор (workspace+images+2 поколения+логи) | - | 12-16 GB | 15-22 GB | 20-28 GB (из 960 GB raw) |

Оценки 300 городов - экстраполяция; подтверждаются benchmark на VDS в Phase 8.

### 6.4 Рекомендуемые ресурсы и расписание

- **До мая (<=100 городов):** текущий SPB 4 vCPU / 8 GiB + **4-8 GiB swap** + cgroup-лимиты (DTO: `MemoryHigh 2.2G / MemoryMax 3.5G`, `CPUQuota` ~200-250%, nice/ionice 15/7; image batch: `MemoryMax 1.5G`, concurrency 2-4; sitemap/Lite: 1G) при условии изоляции от finance (DEC-1). Альтернатива - небольшой отдельный узел. Swap и cgroup обязательны: без swap даже 100-городской пик 2.5-3.2 GiB может привести к OOM.
- **После мая (VDS 32 GB, 2×480 GB NVMe):** 32 GB RAM и 2×480 GB NVMe достаточно для 300 городов с запасом; рекомендуется >=8 vCPU, swap 4 GB, раздельные каталоги/диски под workspace и artifacts, cgroup-лимиты и единый compute-lock. VDS не получает publish-прав и finance-секретов.
- **Окна:** не запускать DTO build, image batch, Lite generation и TC/TEP sync одновременно; на VDS при >=8 vCPU допустимо совмещать с контролем CPU/IO, на текущем SPB - строго последовательно. Ночное окно TC sync (03:20) не совмещать с image batch; DTO - каждые 8-15 мин; sitemap - 10-15 мин; Lite - по частоте публикаций.
- **Сеть:** 10-12 ms RTT; 40 MiB по SSH на 100 Mbit ~3-5 s, на 20 Mbit ~16-25 s (замерить фактическую полосу до cutover и заново на VDS). Для DTO допустимо сжатие при передаче (gzip/zstd) с проверкой SHA распакованного канонического тела; формат публикации не менять.
- **MSK:** сохранить 4 vCPU/8 GiB для web/API/checkout; освободить диск до <=70% (>=6 GB) и заложить рост БД до 9 GB + бэкапы; после переноса compute нагрузка на CPU/RAM MSK снизится (сейчас web+API ~2.7 GB, DTO build конкурирует за диск/CPU).
- **Ограничения оценки:** до мая benchmark проводится на 100-городском срезе; 300-городской прогон - на VDS после provision. Нет замера реальной пропускной способности канала и точного прироста сессий; при превышении лимитов - масштабировать по CPU/памяти или оставить тяжёлый build на MSK.

---

## 7. Риски единой точки отказа

| # | Риск | Влияние | Митигация / gate |
|---|---|---|---|
| 1 | SPB - одна VM без HA, 4 vCPU, без swap; делит хост с finance; до мая лимит <=100 городов | остановка импорта/сборок; OOM при пике; деградация checkout при конкуренции | до мая - 100-городской срез, swap 4-8 GiB и cgroup-лимиты/изоляция; после мая VDS 32 GB / 2×480 GB NVMe снимает RAM/disk-риск, но HA по-прежнему нет: MSK standby/fallback, lease/алерты; Phase 2/8 benchmark |
| 2 | Размещение catalog compute на `.159` нарушает lock finance | риск для платежей, TC/TEP secrets на finance, конфликт с Codex | DEC-1: предпочтительно отдельный SPB узел; при исключении - только отдельный пользователь/сервис/секреты и явное решение владельца |
| 3 | Production overlay не в Git: detached `d42ceb398` + 72 грязных файла; R2-протокол и drop-ins вне репозитория | SPB-сборка/публикация может не совпасть с фактическим reader/publisher; невоспроизводимость | BASE-1: заморозить baseline (файлы+hashes+SQL), отревьюить и внести в Git; запрет деплоя с `git reset --hard` до реконсиляции |
| 4 | Диск MSK 78% (18 GB free) при росте каталога (100 городов до мая, 300 после VDS) и бэкапов | заполнение диска -> сбои web/ISR/БД/бэкапов | OPS-1: очистка по runbook до <=70% (не трогая активные volumes/`.next`/`.next.prev`/исходники/бэкапы), retention для inbox/бэкапов, контроль `df -hT` |
| 5 | Безопасность БД: MSK UFW inactive, PG `:5437` слушает `0.0.0.0`, доступен из SPB | утечка/компрометация каталога; SPB-компрометация даёт доступ к БД | SEC-1: bind 127.0.0.1 + туннель/allowlist, UFW/панель; отдельная least-privilege роль; не использовать `DATABASE_URL` владельца для publish |
| 6 | Два активных producer (MSK + SPB) одновременно | конфликт source/epoch, откат поколений, непредсказуемый контент | один активный producer на kind (lease/lock); MSK publisher отклоняет stale/duplicate; на cutover MSK-таймер в standby |
| 7 | Транспорт/ключи: истёкшие или отсутствующие ключи, обрыв SSH | устаревшие поколения, «тихая» остановка публикаций | отдельные restricted-ключи, сроки и мониторинг; freshness-алерты (возраст DTO/lease sitemap); идемпотентные retry и receipts |
| 8 | `NTPSynchronized=no` на обоих хостах | неверная оценка `validUntil`/`expiry-time`/lease | проверить и включить синхронизацию до включения lease-поколений; наблюдать расхождение времени |
| 9 | Изображения: частичная запись/битый файл/удаление | битые карточки/SEO; 404 на обложках | manifest + SHA-256 + atomic rename + `.prev` + additive-only + HTTP/quality проверка; rollback restore |
| 10 | Сетевой доступ провайдеров с SPB | срыв TC/TEP sync | проверено TCP/443 22.12; мониторить DNS/egress, держать MSK-путь как fallback до стабилизации |
| 11 | Повреждение данных при переносе импорта на SPB | потеря/искажение каталога | Phase 6 только после DEC-2 и restore drill; свежий PG dump; малый батч, инварианты, готовность restore |
| 12 | Отсутствие полного parity на целевом срезе (<=100 городов до мая, 300 после VDS) | SEO/пользовательские регрессии | Phase 2 shadow parity (DTO/Lite/sitemap), HTTP parity, 24h наблюдение; не включать Lite/sitemap cutover без отдельного GO |


---

## 8. План возврата вычислений на MSK

Возврат проектируется как обратная миграция без переноса данных: каталог и его PostgreSQL остаются на MSK на всех этапах (кроме случая, когда owner отдельно решит переносить БД - это вне данной схемы и требует отдельного плана). Поэтому возврат = переключение producer-ов обратно на MSK с сохранением всех текущих publish-протоколов.

### 8.1 Триггеры возврата

- SPB недоступен/деградирует дольше согласованного окна (например, > 30-60 мин) или не проходит freshness/lease.
- Инцидент безопасности/компрометация SPB или transport-ключей.
- Решение владельца по стоимости/рискам либо провал parity/perf gate.
- Повторные OOM/деградация finance на общем хосте.

### 8.2 Предусловия (поддерживаются постоянно)

- MSK-код, drop-ins `catalog-pointer-r2`, systemd-юниты/таймеры DTO/TC/TEP/sitemap остаются установленными и проверенными; MSK имеет свободный диск (<=70%) и запас RAM.
- Секреты провайдеров на MSK не удаляются при переносе (до подтверждённой стабилизации); на SPB-копии секретов не являются единственной копией.
- Известен последний active DTO digest/epoch, LKG, sitemap pointer/previous, Lite pointer/previous; проверен rollback drill.
- Известна пропускная способность/лимиты MSK для целевого размера (<=100 городов до мая, 300 после VDS); gate из §6 подтверждён.

### 8.3 Шаги возврата

| Шаг | Действие | Проверка | Rollback шага |
|---|---|---|---|
| 1 | Заморозить SPB producer-ы (stop/disable compute timers/units, кроме finance) и прекратить выдачу новых артефактов | нет новых `outgoing`, нет новых `run-id` | при необходимости включить обратно |
| 2 | Включить MSK producer-ы в порядке: images/import (если переносили) -> DTO rebuild -> Lite/sitemap prepare/cycle. Если БД не переносилась - restore не нужен; если переносилась - restore MSK PG из последнего проверенного dump | `systemctl start` таймеров; лог rebuild/publish; counts/invariants | выключить MSK timers, вернуться к SPB |
| 3 | Дождаться свежего MSK поколения и опубликовать штатным путём (`publish_local`/pointer swap); проверить `epoch+1`, `active=true`, `source_ms`, checksum, LKG; API/Web smoke | age DTO < 16 min, sitemap lease ok, 200 на home/events/city/EventPage | `rollback_local`/pointer previous, вернуть SPB |
| 4 | Отключить transport pull/ключи SPB -> MSK; архивировать inbox/ledger; сохранить SPB outgoing для аудита | ключи отозваны/задизейблены; MSK inbox пуст или archived | восстановить ключи при повторном включении SPB |
| 5 | После 24h стабильной работы MSK: удалить/отключить SPB compute-юниты и временные каталоги по согласованной процедуре; finance-сервисы не трогать | `df -hT`, системные журналы, отсутствие 5xx, freshness | сохранить последние артефакты/документацию |
| 6 | Зафиксировать результат в `docs/current-state.md`, `decision-log.md`, отчёт с датой/SHA | документы обновлены | - |

### 8.4 Критерии успешного возврата

- MSK публикует свежие поколения (DTO/TC/Lite/sitemap по перенесённым kind) без участия SPB; freshness/lease в норме 24 часа.
- Нет регрессий parity/SEO/HTTP; нет роста 5xx/OOM; диск MSK <=70% с учётом роста.
- SPB не держит publish-прав; transport-ключи отозваны; finance-контур не затронут.

---

## 9. Критерии завершения и итог

- Production не изменялся: проверки выполнялись read-only; миграции, рестарты сервисов, DNS, nginx, firewall, systemd не менялись. Единственный побочный эффект проверки - скачивание `pnpm 12.30.1` в кэш `deploy` на SPB при `pnpm -v` (сервисы/конфиги не затронуты).
- Секреты, приватные ключи, пароли в отчёт не выводились.
- Отчёт и ветка созданы только для документации; `main` не менялся.


---

## 10. Вердикт: HOLD

**Итог: `HOLD`.** Схема SPB -> MSK спроектирована на существующих протоколах (DTO R2 `catalog_pointer`/`publish_local`, Lite Events generation, prepared sitemap pointer/manifest, SSH-artifact swap) и не требует параллельной доставки. Однако реализация заблокирована конкретными условиями:

1. **DEC-1 (владелец):** нет решения, где размещать compute. Единственный SPB-хост `.159` - battle finance; действующий lock запрещает TC/TEP secrets и catalog sync на finance-хосте. Нужна отдельная SPB VM/изолированный контур либо явное изменение lock с изоляцией и cgroup-лимитами. Рекомендуемый вариант A: `.159` остаётся finance без изменений, compute - отдельный узел (до мая - MSK/временный узел, после мая - VDS 32 GB / 2×480 GB NVMe); см. §3.1.1. Уточнение владельца: до мая 2027 <=100 городов, далее VDS; это снижает ресурсный риск, но не снимает DEC-1.
2. **DEC-2 (владелец + Codex):** нет топологии доступа SPB к каталогу MSK: на SPB нет каталоговой БД (finance PG 14 MB, 74 таблицы), MSK PG `:5437` сейчас доступен из SPB по сети, но UFW MSK inactive и публичный bind `0.0.0.0`; отсутствуют least-privilege роли/реплика/туннель и write-back контракт для импорта/TC/TEP sync/типизации.
3. **ACC-2..4:** нет автоматического transport-ключа/канала SPB -> MSK (pull/push restricted), нет отдельного compute-пользователя и DB-ролей. `dotspb19` alias не работает по доказанной причине: ключ `dot-daibilet-spb-stage-20261218` истёк 2026-12-20 08:08:45 UTC (`Refused by key options`), при этом доступ через `deploy` + рабочий ключ + MSK jump есть.
4. **BASE-1:** production MSK не воспроизводим из Git: detached HEAD `d42ceb398`, 72 грязных файла; `catalog-pointer.sql`, `publish-local-catalog-pointer.mjs`, изменения reader и systemd drop-ins - overlay вне репозитория. Без заморозки baseline SPB-артефакты нельзя гарантированно применять к текущему reader/publisher.
5. **SEC-1/OPS-1:** диск MSK 78% (>70% порога AGENTS.md, 18 GB free) - до cutover нужно освободить >=6 GB по runbook; MSK UFW inactive/публичный PG 5437; SPB `PasswordAuthentication yes` и `deploy NOPASSWD: ALL`; `NTPSynchronized=no` на обоих хостах; на SPB нет swap.
6. **CODE-1..3:** транспорт/издатель (manifest/inbox/verify/idempotency/ledger/receipts/rollback) и приём generations на MSK ещё не реализованы и не покрыты тестами; это отдельный PR после решения DEC-1/DEC-2/BASE-1.
7. **MERGE-1/VERIFY-1:** ветка Lite Events `816648c85` и prepared sitemap изменения требуют отдельных review/merge gates; parity/perf на целевом срезе не измерялись (<=100 городов до мая, 300 после VDS; §6 - экстраполяция).

Условия для перехода в **READY_FOR_IMPLEMENTATION**:
- приняты DEC-1 и DEC-2 с явными границами (хост, пользователь, секреты, роли БД, транспортные ключи);
- заморожен и согласован baseline production overlay (BASE-1), проверено совпадение с фактическим reader/publisher;
- устранены/приняты SEC-1 и OPS-1 (диск MSK <=70%, ограничение PG, NTP, swap/cgroup);
- согласованы объёмы Phase 2 (shadow parity на реалистичном срезе: <=100 городов до мая и отдельный 300-городов прогон на VDS после provision) и критерии приёмки каждого kind;
- отдельно решены review/merge gates веток Lite/sitemap.

---

## 11. Приложение: метод и ограничения проверки

**Что проверено фактически:** TCP/SSH/маршруты Windows; SPB `deploy` через MSK jump (read-only команды), systemd/docker/порты/таймеры/БД/диск/RAM/CPU/swap; MSK `deploy` (read-only), systemd/drop-ins/таймеры/БД-метаданные `catalog_pointer`, snapshot/pointer/manifest/SHA-256, PostgreSQL counts/размеры, логи циклов, UFW/sshd; HTTP GET статусы публичных хостов; DNS/TCP egress SPB; RTT.

**Что не выполнялось:** изменения production-конфигов/сервисов/БД/миграций; запись в каталоги артефактов; реальные TC/TEP sync; загрузка/обработка изображений на SPB; benchmark целевого среза (<=100 городов до мая, 300 после VDS); тест реальной пропускной способности канала; direct-подключение к PG с правами каталога; проверка содержимого секретов/приватных ключей; стресс-тесты. Числа §6 - оценки на основе текущих измерений, требующие подтверждения в Phase 2/8.

**Источники фактов (production, 22.12.2026):** MSK `d42ceb398` (detached, overlay), `catalog_pointer` epoch 674, `var/cache/public-catalog-dto.json`, `var/pointer-r2-prep.6iUNgRZ2/{catalog-pointer.sql,reader.env keys,writer.env keys,pg-committed-lkg.json}`, `/opt/daibilet/var/sitemap-snapshots/.../pointer.json|manifest.json`, systemd drop-ins `daibilet-api.service.d/90-catalog-pointer-r2.conf`, `daibilet-catalog-dto-rebuild.service.d/90-catalog-pointer-r2.conf|memory.conf`, `/opt/daibilet/scripts/publish-local-catalog-pointer.mjs`, SPB `/opt/daibilet-finance/app` @ `bf1de5e`, `/etc/ssh/sshd_config` + `sshd -T`, UFW, Docker/PostgreSQL, файлы `/var/lib/daibilet-dotspb19/.ssh/authorized_keys` (только fingerprints/опции, без ключей).
