# Доставка DTO каталога со SPB на MSK

`catalog-delivery.py` передаёт нативный V3, Places, медиа и манифест одного среза. SPB готовит пакет, MSK получает его через OpenSSH и проверяет по независимо утверждённому манифесту. Приёмник хранит последнюю проверенную поставку. Активный срез, его предыдущая версия и epoch принадлежат штатному `catalog_pointer`.

## Подготовка и получение

1. На SPB передать `produce` абсолютный путь к завершённому неизменяемому каталожному срезу с файлами `native.json`, `places.json`, `manifest.json` и `media/<sha256>`. `daibilet-catalog-delivery-produce.service.example` вызывает эту команду для `/var/lib/daibilet-public-cut/current`. Запускайте модуль после того, как построитель атомарно указал `current` на завершённый срез. Каталог `--state` принадлежит выделенному пользователю и имеет режим `0700`.
2. Привязать отдельный SSH-ключ MSK к выделенному пользователю SPB. В `authorized_keys` для этого ключа использовать `restrict,command="/usr/bin/python3 /opt/daibilet/deploy/scripts/catalog-delivery.py --state /var/lib/daibilet-catalog-delivery serve"`. На MSK имя `daibilet-dto-spb` в выделенном SSH-конфиге должно ссылаться на этот ключ и на файл `UserKnownHostsFile` с проверенным ключом хоста. Для этого профиля задать `IdentitiesOnly yes`, `GlobalKnownHostsFile /dev/null` и `UpdateHostKeys no`. Конфиг и независимое утверждение выдаёт владелец окружения. [OpenSSH](https://man.openbsd.org/sshd.8#AUTHORIZED_KEYS_FILE_FORMAT)
3. Утвердить исходный `manifest.json` независимо от канала доставки. На MSK поместить точные байты утверждённого манифеста в `/etc/daibilet/catalog-delivery/approved-manifest.json` атомарной заменой. Файл и его каталог должны быть доступны для записи только владельцу окружения. Не копировать манифест из входящего SSH-пакета в файл утверждения.
4. `pull --approval /path/to/approved-manifest.json --ssh-config /path/to/ssh_config` сверяет байты манифеста и SHA-256 всех файлов. Пакет становится `READY` после `fsync` и атомарного переименования; `DUPLICATE` означает повтор той же поставки. Одновременно хранятся текущий пакет и максимум одна незавершённая запись, каждая до 256 МиБ. При повреждении локального пакета остановить приём и передать на разбор текущее состояние. Ручное удаление `latest.tar` сбросит границу возраста поставок.

Пара `daibilet-catalog-delivery.{service,timer}.example` запускает только приём. На согласованном стенде установите её под именами без `.example`. Таймер наблюдения `daibilet-catalog-delivery-health` проверяет локальную целостность и срок действия даже при недоступности SPB. [systemd.timer](https://www.freedesktop.org/software/systemd/man/latest/systemd.timer.html)

## После синхронизации провайдера

На выделенном producer задаётся `DAIBILET_CATALOG_DELIVERY_ROLE=producer`. Успех
провайдерского импорта означает, что можно готовить новый срез. Post-sync
возвращает `awaiting_completed_cut`. После завершения общего среза построитель
передаёт его штатной команде `produce`, описанной выше.

На consumer задаются `DAIBILET_CATALOG_DELIVERY_ROLE=consumer` и
`DAIBILET_PG_TRANSACTIONAL_CATALOG=1`. Post-sync возвращает
`awaiting_catalog_admission`, а локальный rebuild на этой роли отклоняется
даже при отключённом флаге публикации. API с ролью consumer требует режима
PG-указателя. Обновление Web выполняется по подтверждённому admission после
принятия API нужных epoch и SHA. Событие `catalog_post_sync` со
`skipped: true` означает отложенную обработку. Для состояния поставки
используются журнал приёмника, epoch и ACK.

## Наблюдение и откат

- Для мониторинга приёма использовать результат `daibilet-catalog-delivery.service` и событие журнала `catalog_delivery` с кодом ошибки. `daibilet-catalog-delivery-health.service` пишет `catalog_delivery_health` с `ALERT` или `RECOVERY` при изменении состояния входного файла. Подключите сборщик журнала к согласованному каналу дежурных и отдельно подтвердите доставку обоих событий. Публикацию подтверждают epoch и SHA штатного указателя, API и ACK ревалидации Web.
- `admit-staging --approval … --app …` проверяет синтетическую БД `dot_spb_msk_lab` и отдельный локальный publisher DSN. Для каталожной поставки используется `admit --approval … --app …` под выделенным непривилегированным пользователем приёмника. Обе команды вызывают один `publish-local-catalog-pointer.mjs` и штатный `catalog_pointer.publish_local`. Таймер приёма сам admission не запускает.
- Режим `admit` требует `NODE_ENV=production`, роль consumer, транзакционный каталог и одобренный список канонических городов `DAIBILET_PG_DELIVERY_PLACES_SCOPE`. Задайте одинаковый список у API и publisher. Для admission набор городов в срезе должен точно совпасть с этим списком. `DAIBILET_PG_REVIEW_PLACES_SCOPE` остаётся параметром изолированной проверки. Consumer в production без delivery scope завершает запуск с ошибкой.
- Файл утверждения и родительские каталоги принадлежат root. Группе и остальным доступ на запись закрыт. Приёмник сверяет файл с манифестом архива, publisher проверяет те же байты повторно перед транзакцией. Смена утверждённого файла во время обработки останавливает admission.
- Publisher использует отдельный ограниченный логин на той же каталожной БД. Он проверяет фактический логин и БД, отсутствие прямой записи в таблицы указателя и права отката. `DAIBILET_PG_CATALOG_ADMISSION_SHA256` привязывает проверенные владельцем определения трёх действующих функций. Несовпадение блокирует запись. Фиксируйте определения на отдельно принятой ревизии БД. Хеш неизвестной версии из текущей БД сам по себе допуск не даёт.
- API стенда использует `DAIBILET_PG_TRANSACTIONAL_CATALOG=1`, `DAIBILET_CATALOG_REBUILD_MODE=off`, `DAIBILET_PG_IDLE_POLL=1` и `DAIBILET_PG_REVIEW_PLACES_SCOPE` со списком утверждённых канонических городов. `DAIBILET_PG_CATALOG_READER_URL` задаёт отдельный read-only логин в той же каталожной БД. `DAIBILET_PG_COMMITTED_LKG` указывает на выделенный `pg-committed-lkg.json`. Для вызова `admit-staging` нужен отдельный `DAIBILET_PG_CATALOG_PUBLISHER_URL` и `NODE_ENV=test`. Оператор отката использует отдельную роль. На приёмнике `DAIBILET_CATALOG_DELIVERY_ROLE=consumer` блокирует локальную публикацию из rebuild.
- При откате остановить автоматическую подачу новых срезов и использовать согласованный вызов `catalog_pointer.rollback_local` с ожидаемым текущим epoch. Подтвердить новый epoch, прежний SHA и обновление API, HTML и Flight. Проверить связи Ticketscloud и Teplohod на тех же событиях и слотах. Перезапуск API и повторная доставка старого файла для отката не требуются.

### Контрольная сумма SQL-контракта

Получить список определений в фиксированном порядке read-only запросом на
проверяемой каталожной БД. SHA-256 считается от UTF-8
`JSON.stringify(JSON.parse(result))`, где result — JSON-массив из запроса.

```sql
SELECT json_build_array(
  pg_get_functiondef('catalog_pointer.assert_review_admission(text)'::regprocedure),
  pg_get_functiondef('catalog_pointer.publish_local(text,text,bigint,text,text)'::regprocedure),
  pg_get_functiondef('catalog_pointer.rollback_local(bigint,text)'::regprocedure)
);
```

Сопоставить определения с принятым артефактом БД, проверить раздельные права
reader, publisher и rollback. Одна и та же роль не должна публиковать и
откатывать. В активный DTO входят подтверждённые коммерческие сведения.
Внешние картинки и неподтверждённые покупочные действия из среза не
публикуются. EventPage разрешает виджеты по действующим связям предложения и
слота. Проверка production-режима в одноразовой БД подтверждает код команды.

## Один физический canary

Запуск возможен после отдельного допуска владельца на точный SHA, согласованный срез, роли и адресат мониторинга. Два хоста используют выделенные процессы, каталожную БД стенда, изолированные порты и отдельные SSH/PG роли. До запуска фиксируются список файлов и их SHA-256, маршрут, исходный epoch, SHA активного и предыдущего среза, состояния API/Web и лимиты CPU, памяти, диска. На MSK корневой раздел должен быть заполнен не более чем на 70% и иметь резерв не менее 12 ГиБ после размещения артефактов. Публикация на стороне штатного MSK rebuild и подача в канареечный указатель не должны работать на одну БД одновременно.

1. Выполнить фактическую доставку A и B через утверждённый маршрут и отдельный ключ. Сверить SHA входных артефактов с независимым манифестом. На B проверить API, Places, SSR, Flight, canonical и JSON-LD одного среза, контрольный город вне среза, точные текущие EventOffer и SESSION для обоих виджетов. Проверить объявленные условия `no-store` и ACK ревалидации с ожидаемым перечнем путей.
2. На том же API PID отключить подачу новых входов, вызвать штатный откат с ожидаемым epoch B и проверить, что возвращается SHA A с увеличенным epoch. Бюджет для локального API после коммита отката — до 3 секунд. Проверить отказ повторного B с обновлённым сроком, отсутствие ложного 404 при недоступном указателе и доставку `ALERT`/`RECOVERY` дежурному. Сверить результаты для тех же путей, событий и слотов.
3. Остановить только контейнеры и процессы этого запуска. Сохранить SHA, PID, epoch, тайминги, 5xx, p95 и ресурсы до и после. Появление 5xx, расхождение данных, превышение бюджета или отсутствие ACK дают NO-GO. Независимая приёмка включает сравнение cold/warm CPU, PSS и p95 с исходным стендом по одинаковым запросам.

## Проверка места в режиме чтения

Последний снимок RC1 показал 77% для корня MSK. В архиве предыдущей приёмки зафиксирован `msk-runtime-prebuilt.tar.gz` с SHA-256 `fe7fa5c52595ee523aa652f6077b697aa07b48eefcc9b5ed72e70db08324359a`. Размер архива был 810 277 167 байт, распакованные файлы занимали 3 002 420 444 байта по сумме размеров. Эти цифры относятся к прошлому запуску. Занятое место сейчас измеряется на хосте отдельно.

Порядок инвентаризации для согласованного окна:

1. Снять `df -hT /`, `du -xhd1 /opt /var /home /root`, `docker system df -v`, `docker ps -a --size` и `lsof -nP +L1`. Зафиксировать deployment marker, `stat` для `.next` и `.next.prev`, активные PID и пути их рабочих каталогов. Для защиты данных сверить Docker mount sources и активность контейнеров. Не выводить окружение и DSN.
2. Найти каталог именно предыдущего синтетического запуска по журналу и метке `daibilet.task=dot-p010-stage-20261228`. В архиве наблюдались `dot-p010-physical-msk-consumer-20261229`, `dot-p010-physical-msk-db-20261229` и `dot-p010-physical-msk-nginx-20261229`. Для `msk-runtime-prebuilt.tar.gz`, распакованного runtime и этих контейнеров записать разрешённый абсолютный путь, ссылки, владельца, inode, число hard links, фактические блоки, SHA и наличие подтверждённой копии. Учитывать `lsof` и ссылки из mounts. Архив и дерево учитываются отдельно, логический размер не гарантирует освобождения того же числа блоков.
3. Отдельно инвентаризировать `.next.bak*` через `find` без действий записи. Объём и возможное освобождение блоков route/fetch/image cache проверить прямым вызовом `prune-next-runtime-cache.py` без `--apply` с утверждёнными путями и лимитами. Обёртка `maintain-web-disk.sh` открывает файл блокировки даже в режиме просмотра. Решение по кэшу требует бюджета прогрева. Текущий `.next`, `.next.prev`, Git packs, изображения, резервные копии и Docker volumes в список кандидатов не входят.
4. Передать владельцу таблицу «путь, происхождение, фактические блоки, доказательство отсутствия ссылок, SHA сохранённой копии, ожидаемая экономия». Для кандидатов с неподтверждённой идентификацией или активными ссылками указывать HOLD. После отдельно согласованного обслуживания сверить `df`, deployment marker и health. [Диагностика диска](./production-network-and-disk-diagnostics.md)

## Сверка MSK и редакционный выпуск

Архив RC1 хранит 52 файла рабочего дерева MSK на `d42ceb398`: 39 отслеживаемых относительно этого коммита и 13 неотслеживаемых. Сбор охватывал отслеживаемые пути за исключением `scripts/tc-import-catalog.js`. Неотслеживаемые пути собирались только внутри `apps/backend/src`, `packages/contracts/src` и для `scripts/publish-local-catalog-pointer.mjs`. Из этих 52 файлов 15 имели трёхсторонние конфликты с `cc5ccc2a2`. Решения и контрольные суммы каждого из 15 файлов сохранены в `conflicts-15.json` пакета RC2.

Владелец сообщил отдельный замер из 60 незакоммиченных позиций на том же detached HEAD. По доступным артефактам нет полного списка и идентичной команды второго замера. Разность 60 − 52 равна 8, но принадлежность этих позиций архиву не установлена. Известный непокрытый отслеживаемый путь — `scripts/tc-import-catalog.js`. Неотслеживаемые пути за пределами списка сбора, изменения после фиксации снимка и отдельные состояния index/working tree требуют новой сверки. Точный список всех непокрытых путей остаётся выпускным блокером.

В сохранённом MSK `apps/backend/src/event-pages.js` функции `importAdminEventPageEditorialBatch` нет. В RC2 она есть из `e8251c37f` через `cc5ccc2a2`. Штатный вход — CLI `scripts/apply-eventpage-editorial-batch.mjs`, по умолчанию dry-run, запись по `--apply`. Это вход из исходного дерева. Web-артефакт `.next` сам по себе CLI не подменяет. Для редакционного набора 970 требуется собственный завершённый native dry-run receipt на согласованной версии и входном SHA. Проверка синтетической БД подтверждает код импортёра и не даёт допуска к записям этого набора.

При переносе выпуска на новую базу или откате:

1. В отдельном разрешённом окне зафиксировать SHA и режим каждого действующего сервиса, `git status --porcelain=v2 -z --untracked-files=all`, хеши относящихся к выпуску файлов, индекс и рабочую копию отдельно. Сопоставить полный список с 52 позициями архива и получить результат по каждому отсутствующему пути. Секреты остаются в утверждённом хранилище. Проверить, что сохранённую рабочую копию можно восстановить отдельно, включая относительные ссылки, режимы запуска и точный предыдущий Web-артефакт.
2. Интегрировать или перебазировать кандидат в новом рабочем дереве. Проверить 15 решений, вновь выявленную дельту и CLI импортёра на полученном SHA. Текущие шаги `swap-web-next-artifact.sh`, `msk-content-rewrite.yml` и fallback используют `git reset --hard`. Такой запуск на старом дереве может затереть отслеживаемые правки и неотслеживаемые файлы, мешающие записи. До конца сверки эти пути выпуска закрыты. [Семантика git reset](https://git-scm.com/docs/git-reset)
3. При откате кода и указателя возвращать подтверждённые предыдущие артефакты и единый epoch. Остановить редакционные задания на время переключения. Возврат к `d42ceb398` не содержит штатного импортёра из RC2. Данные `EventPageRevision` и receipts отделены от Git и указателя каталога. Если независимо разрешённая партия уже записана, её восстановление требует отдельной сверки revision receipts и решения владельца. Откат кода или каталога редакционные изменения БД не отменяет.

### SPB: сборка неизменяемого completed-cut (не runtime-публикатор)

`build-spb-completed-cut.mts` принимает подготовленные `native.json` (Events V3), `places.json` (R4) и `media/<sha256>` в одном входном срезе. Требуется независимый, root-owned, не доступный на запись сервисному пользователю manifest (`/etc/daibilet/completed-cut/manifest.json`) с прежними same-cut/source bindings и дополнительным `sourceProofs` ровно для `ticketscloud` и `teplohod`. В каждой записи обязательны `source`, уникальный `runId`, `mode: FULL`, `status: SUCCESS`, `complete: true`, `rejected: 0`, `startedAt`, `finishedAt` (UTC epoch ms), `acquisitionSha256`, положительные совпадающие `sourceCount`/`importedCount`. Digest — привязка к отдельно проверенному acquisition receipt; сборщик не доказывает его происхождение. `DAIBILET_DELIVERY_PLACES_SCOPE` определяет весь утверждённый scope городов, `DAIBILET_COMPLETED_CUT_MAX_SOURCE_AGE_MS` — явный срок свежести (не более 48 часов). Эти две настройки передаются в `/etc/daibilet/catalog-cut-producer.env`.

Сервис `daibilet-catalog-delivery-produce.service.example` под одним `flock` вызывает проверенный assembler и лишь после его успеха упаковывает `current`. Неизменяемый каталог имеет имя `cut-<sha256 манфиеста>`; запись через временный каталог и атомарное переименование, затем атомарная смена producer-only symlink `current`. Повтор с теми же байтами допускается; старый cut и изменённые файлы отвергаются. Локальный `current` — только ссылка на пакет SPB, не ещё одно runtime-поколение. Публикатор MSK остаётся единственным.

**HOLD реального capture/approval:** подтверждение независимым оператором полноты fetch обоих поставщиков и привязки к одному DB/capture cut обязательно. Текущая запись `SourceSyncRun.SUCCESS` этого не доказывает (Teplohod может импортировать fixtures). `rebuild-public-catalog-dto-cache.mjs` умеет выпускать native Events V3, но самостоятельный запуск не доказывает same-cut. В tracked tree нет штатного полного R4 capture, подтверждения всех городов и актуального authoritative Media approval. Эти входы не синтезируются; `post-catalog-sync-warm.mjs` остаётся на `awaiting_completed_cut` до внедрения их реального источника, не запускает передачу после одного provider sync. Нельзя называть unit fixtures реальным каталогом. Тесты assembler: `node --experimental-strip-types --test scripts/build-spb-completed-cut.test.mts`.
`commercialOffers` обязательно покрывает все физические ID из native Events V3 по контракту P0.4. Вход без этой привязки остаётся HOLD; структура producer проверяется, а сравнение с реальными актуальными офферами остаётся на MSK. Недостающие идентификаторы и коммерческие атрибуты не генерируются.

### Source acquisition witness

TC full sync writes the summary last and binds both exact snapshot byte hashes,
snapshot ID and completed PUBLIC/STAND_BY stream counts. The importer retains
that witness in SourceSyncRun.stats; it refuses a missing or mismatched witness
on the dedicated producer. Teplohod preserves whether the snapshot came from
live arrays or fixtures, hashes the exact parsed roster and rejects empty,
malformed or duplicate identities before beginning the destructive import.
The transaction rejects a roster count mismatch. Producer mode refuses fixtures.
Both witnesses are acquisition observations requiring independent completeness
confirmation; neither can self-issue the protected completed-cut approval.
A full consistent R4 capture and current Media/commercial authority remain
separate admission dependencies; no production publication is enabled by this change.

### Separately bound Media inventory (v1)

For full catalogs, the independently approved manifest may contain `media: { cutDigest, inventory: { version: 1, sha256, bytes, count } }` instead of `media.bindings`. The exact UTF-8 `media-inventory.json` carries `{ cutDigest, bindings }`. Its hash, byte count, binding count and cut must agree with the descriptor; no path supplied by a manifest is used. The manifest remains at most 256 KiB and the inventory at most 64 MiB. `produce` and `verify` require the fixed-name inventory as the first archive member after the manifest; it determines the exact allowed digest-named assets. Legacy inline bindings remain compatible. Ambiguous shapes, changed/missing/extra bytes and oversized packages fail closed, leaving the last READY artifact intact. The total archive cap remains 256 MiB; a large actual Media collection needs its own measured capacity gate. Exact-byte validation is not a grant of Media rights and does not modify the native database authority or the publication/rollback policy.
The approved consumer now performs a separate read-only current Media preflight for nonempty bindings. It requires an independently pinned, root-owned versioned authority and the actual protected serving directory, not the inbound transport directory. It checks the active rights, generation, lease, object/role/URL and exact serving file digest; symlinks and mutable/unprotected path components are rejected. The local preflight has no authority to enable publication by itself: the existing native admission and parity checks stay intact, and the real authority plus transactional publish/rollback integration must be independently reviewed. No production settings are enabled by default.
### SPB: согласованный capture Events V3 + Places R4 (observation only)

`scripts/capture-spb-same-snapshot.mts` через backend `tsx` использует одни и те же существующие native SQL, mapper, ratings, EventPage links и полную национальную Places lean/enrich/merge pipeline без runtime-кеша. Единственная транзакция PostgreSQL `REPEATABLE READ, READ ONLY`; проверяются `txid_current_snapshot()` и `transaction_timestamp()` до и после обеих выборок, общий `builtAt` и cutoff фильтров, полный roster в пределах лимитов. `--scope` обязан содержать все утверждённые канонические города; неоднозначность, срез на лимите или отсутствие scope останавливают capture. В normal producer mode `--source-proof` указывает на защищённое независимое подтверждение двух полных запусков, с `startedAt`/`finishedAt`, совпадающими с SourceSyncRun UTC epoch ms; сверяются последние видимые в той же транзакции catalog runs, фактические acquisition witness/digest/count/status/freshness. Неизвестная или неподтверждённая полнота не превращается в approval.

На выходе отдельный неизменяемый каталог `native.json`, `places.json`, `media-references.json`, `observation.json`; SHA и размер roster привязаны к observed cut. Media references — точные `{role, objectId, url}` из этих же DTO, не права и не принятые ассеты. Source hashes основных адаптеров сравниваются до и после capture; независимый аудит всей зависимости и лицензий всё равно необходим. Ни `manifest.json` независимого допуска, ни runtime generation, ни `current` pointer capture не выпускает. Синтетический тестовый режим `--test-observation=1` допускается только при `NODE_ENV=test` и локальной disposable БД; вывод маркируется `SYNTHETIC_OR_TEST_OBSERVATION_ONLY`.

**Остающийся реальный dependency:** полномочия и ресурсы независимой проверки полноты fetch/cut/membership, актуальных файлов-зависимостей и Media; запуск capture после обоих свежих подтверждённых импортов не подменяет их проверку. Captured source receipts и наблюдаемые hashes ещё не штатный допуск к packager. Локальные contract tests: `node --experimental-strip-types --test scripts/capture-spb-same-snapshot.test.mts`.

### Native admission V2 (local staging candidate)

The preview SQL in `deploy/preview/catalog-delivery/native-admission-v2.local.sql` is a local candidate, not an installed production migration. V2 is explicit opt-in; the legacy admission remains unchanged. The publisher preview computes the exact candidate body digest without mutating PostgreSQL. The independent authority must verify the entire body (including top-level commercial targets and actual current Media) before approving it; the native transaction additionally validates the current commercial witness and current Media generation, and rejects missing, expired or revoked approval. The restricted publisher cannot issue its own approvals. The active snapshot view stops exposing revoked or expired V2 data; the V2 API reader fails closed rather than serving last-known-good content on a pointer failure. The contract pin includes the view definition.

Evidence: disposable local PostgreSQL, synthetic Media and commerce; A→B→A published through the actual publisher, 15 events, 16 image references, 29 slots/CTAs retained, revoked Media rollback rejected. The active-snapshot view separately verified visible/current versus revoked (zero rows). Not a production admission: actual provider completeness, current protected Media, independent real-body approval, physical delivery and WEB acknowledgement still require real staging evidence.
### Local staging: identity quarantine on historical catalog

The capture-only CLI supports `--test-observation=1 --quarantine-identity-conflicts=1` only for the established isolated test database. It computes slug/canonical collisions across the national mapped Places roster before city slicing, excludes every implicated ID from the observed list (no chosen winner), derives facets from the retained roster, and binds original/retained ID digests and exact reason groups to `observation.json`. Source records, events, detail URLs, relations and commercial bindings are untouched. For a normal read-only producer capture, the same flag additionally requires `placesIdentityPolicy: EXCLUDE_ALL_COLLIDING_PLACES` in the existing protected independent source-proof JSON. The flag does not relax acquisition or permit publication. The independently approved combined cut must reconcile the exact eligible roster and excluded IDs and bind the exact Places bytes. Production admission still requires current provider/Media witness and normal publication authorization.

Historical MSK DB dump 2026-12-29 04:35 UTC verified against its existing SHA receipt; isolated catalogue-only restore. Read-only capture on 2026-12-30: 4,048 Events, national Places pre-quarantine 4,827 / retained 4,386 / excluded 441 (312 slug/path groups), Moscow 834, St Petersburg 624, media references 5,506. Of 511 unique local file paths, 64 readable matching image formats and 447 absent from the backup (446 generated Venue images, 1 generated Event image); 4,993 external references remain unverified. This is observation, not production authorization or a fresh provider cut.
