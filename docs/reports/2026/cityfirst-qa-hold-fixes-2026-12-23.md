# CityFirst: HOLD по 66af993d - retention, read memo, publisher lock и watermark (2026-12-23)

Статус: независимый QA (`DOT-CityFirst-66af993d-independent-repro.zip`, Linux, Node 24) выдал HOLD
интеграционной ветке `integrate/cityfirst-20261223` (`66af993d6`). Три регрессии внесены
hardening-коммитом `344eafe45`, остальные сценарии относятся к базовой линии
`city-first-generation.ts` (`160bc07a8`). Исправление - отдельный коммит в той же ветке;
production wiring, флаги, web-исходники, миграции и деплой не включались, контракт
`pointer.json` + `generations/` не менялся.

## 1. Что показал QA-репро (base 160bc07a8 -> head 66af993d -> исправление)

| Сценарий воспроизведения | base | head 66af993d | после исправления |
|---|---|---|---|
| `pinned_reader_retention` | pinnedSeq 1, файл жив | pinnedSeq null, файл удалён | pinnedSeq 1, файл жив |
| `same_size_mtime_substitution` | warm null | warm "A" (старое содержимое) | warm null, cold null |
| `live_pid_stale_lock` | publisher_busy | публикация прошла, lock украден | publisher_busy, pointer не создан |
| `stale_owner_overlap_regresses_sequence` | publisher_busy | nested SUCCESS, watermark откатился | nested publisher_busy, final 1 / watermark 1 |
| `old_owner_release_deletes_successor` | ошибка ENOTEMPTY | lock преемника удалён | publisher_busy, lock преемника жив |
| `rollback_steals_live_stale_owner` | publisher_busy | rollback прошёл, lock удалён | publisher_busy, current 2, lock жив |
| `corrupt_pointer_recovery_resets_sequence` | сброс на 1 | сброс на 1 | `sequence_not_newer` |
| `future_builtAt` | served | served | `invalid_payload` |
| `fractional_watermark` | readiness true | readiness true | readiness false, reason `corrupt` |
| `ref_payload_builtAt_mismatch` | served | served | не отдаётся (null) |

## 2. Причины и исправления

### 2.1 Retention удалял поколение, которое ещё читает запрос

Причина: `publishCityFirstGeneration` после adopt удалял все поколения, не попавшие в новый
`current`/`previous`, без окна. Читатель, который уже прочитал старый `pointer.json` и шёл за
поколением, получал ENOENT и fail-closed `null` вместо данных.

Исправление:
- `CITY_FIRST_RETENTION_GRACE_MS = 15 минут` и опция `retentionGraceMs` (publish и
  `pruneCityFirstGenerations`); опция `keepYoungerMs` переименована в `retentionGraceMs`;
- публикация при подмене pointer ставит `mtime` каждому выведенному из pointer поколению
  (`fs.utimesSync`, реальное время), поэтому окно считается от момента вывода, а не от создания;
- `pruneCityFirstGenerations` не удаляет поколение, пока `now - mtime < retentionGraceMs`;
  без читаемого pointer поколения не удаляются вовсе; `now` по умолчанию - реальные часы;
- окно ограничивает время жизни «пин-нутых» читателей: после его истечения файл удаляется.

### 2.2 Read memo отдавал старое содержимое при замене файла того же размера и mtime

Причина: ключ memo был `size:mtimeMs`. Замена payload через rename с восстановленным `mtime`
давала тот же ключ, и читатель получал закешированный payload без проверки sha256.

Исправление: идентичность файла теперь `dev:ino:size:mtimeMs:ctimeMs` (dev+inode ловят
подмену файла, ctime - перезапись на месте; проверено на Linux и Windows); если ФС не отдаёт
inode (`stat.ino` = 0), memo полностью обходится и каждое чтение перепроверяется по sha256.
Ключ memo - полный путь файла.

### 2.3 Stale-lock позволял отобрать блокировку у живого процесса

Причина: возраст lock считался от `acquiredAt` без проверки владельца, поэтому `lockStaleMs`
(и тем более инъектированный `now`) позволял второму издателю снести живой lock. Плюс release
удалял каталог lock безусловно, а перед подменой pointer не проверялись ни владение, ни
актуальный watermark.

Исправление:
- запись lock: `{ pid, host, acquiredAt, nonce }`;
- владелец на этом же хосте с отвечающим pid (`process.kill(pid, 0)`, `pid === process.pid`)
  не отбирается никогда, независимо от возраста; освобождение - только если владелец не
  подтверждён живым (`host` чужой/неизвестен или pid мёртв) и возраст больше `lockStaleMs`;
- возраст lock считается от реальных часов, а не от `now` вызывающего;
- `releasePublisherLock` удаляет lock только при совпадении `nonce` (старый владелец не может
  удалить lock преемника);
- перед `writePointerAtomic` в publish и rollback: проверка `assertPublisherLockHeld`
  (nonce) и повторное чтение pointer - при `sequence <= watermark` на диске, исчезнувшем или
  битом pointer публикация прекращается без записи; при провале verify старый pointer
  восстанавливается только пока lock ещё наш.

### 2.4 Устойчивый watermark и целостность метаданных (базовая линия)

- `deriveWatermarkFloor`: порог = максимум из watermark читаемого pointer, максимального
  `gen-<seq>-*` в `generations/` и `watermark`, вытащенного из байтов нечитаемого pointer;
  `sequence <= порога` -> `sequence_not_newer`. Это закрывает откат при `recover: true`,
  при отсутствующем pointer с живыми файлами и при гонке двух издателей.
- `readPointer` требует целочисленный `watermark` (`isSequence`), дробный = `corrupt`.
- publish отклоняет `payload.builtAt > now` (`invalid_payload`); `parseGenerationBytes` требует
  `payload.builtAt === pointer.builtAt`, иначе поколение считается повреждённым.

## 3. Проверки после исправления

Окружение: Node 22.20.0, pnpm 11.7.0, Windows 11; QA-репро запущен тем же `repro.mjs` из архива
(скрипт `convert.mjs` заменён на прямую конвертацию patched `.ts` через
`stripTypeScriptTypes(strip)`; логика сценариев не менялась).

| Проверка | Результат |
|---|---|
| `city-first-generation.test.ts` | 27 тестов (было 17), 27 pass |
| QA `repro.mjs head` на исправленном модуле | все 11 сценариев: значения из колонки «после исправления» таблицы §1 |
| `pnpm backend:typecheck` | exit 0, 0 ошибок |
| `pnpm backend:test:ts` (локальная PostgreSQL, временный контейнер, удалён) | 448 тестов: 446 pass, 0 fail, 2 skipped |
| `catalog-full-read-guard.test.ts` (#186 ledger) и `cityfirst-foundation-guard.test.ts` (#195) | зелёные в общем прогоне, ledger 28 (17/3/4/4) не изменился |
| `apps/web` | код не менялся; `narrow-routes-no-full-catalog` и `web:test:ci` (457) остались зелёными с прошлого прогона ветки |

Новые тесты в `city-first-generation.test.ts` повторяют сценарии QA: пин-нутый читатель и
окно retention, подмена payload с тем же размером/mtime, живой pid в lock, перекрывающиеся
издатели, lock преемника, живой владелец при rollback, восстановление watermark, будущий
`builtAt`, дробный watermark, расхождение `builtAt` pointer и payload.

## 4. Что осталось и чего нет

- Контракт публикации и формат `pointer.json` не менялись; третьих схем поколений и
  параллельных pointer нет.
- Модуль по-прежнему изолирован: никто, кроме теста, его не импортирует; флагов, таймеров,
  server wiring, web-изменений, миграций и деплоя нет.
- Ограничения модели: окно retention 15 минут рассчитано на длительность запроса, а не на
  «вечно пин-нутый» pointer; межхостовый lock (чужой `host`) всё ещё освобождается по возрасту
  `lockStaleMs`, потому что liveness удалённого pid не проверить; ФС без inode не используют memo.
- Следующие этапы (продюсер, startup-гейт, reader wiring, метрики, HTTP parity, нагрузочные
  тесты, `dto/shared/`) остаются отдельными PR и в это исправление не входят.

