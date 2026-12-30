# CityFirst F2/F3: поколения, lease и готовность (2026-12-22)

Статус: реализация изолированного модуля и сценарные тесты. Production не меняется: флаги,
таймеры, wiring в `server.ts`/хендлеры и конфиги не тронуты. Продолжение PR #195 (Foundation,
шаг 1: `byId` и `scopeProjection` не зависят от флага, TTL scope-проекции продлён до `staleUntil`).

## 1. Зачем это

После #195 городской путь умеет читать подготовленный индекс независимо от флага, но у него
нет ответа на три вопроса, без которых флаг включать нельзя:

1. Кто и когда публикует новое поколение индекса. Сейчас `destinationIndex` живёт только внутри
   v3-снапшота, который пересобирает таймер DTO, а API подхватывает его по mtime.
2. Какой срок жизни (lease) у поколения и что происходит, когда срок истёк.
3. Что видит процесс на холодном старте и при повреждённом или отсутствующем индексе.

Модуль `apps/backend/src/city-first-generation.ts` отвечает на эти вопросы на уровне файловой
системы и не зависит от HTTP и каталога. Он повторяет контракт публикации подготовленного
Events-sitemap (`apps/web/src/lib/prepared-events-sitemap.ts`): один атомарно подменяемый
`pointer.json`, монотонный sequence, sha256-адресуемые неизменяемые payload-файлы и окно lease
`[validFrom, validUntil)`. Второй, несовместимый механизм не вводится.

## 2. Контракт хранения

```
<dir>/pointer.json                        { version: 1, watermark, current, previous }
<dir>/generations/gen-<seq>-<sha16>.json  immutable payload (sha256 в имени и в pointer)
<dir>/publisher.lock/                     эксклюзивная блокировка публикатора (mkdir)
```

`pointer.json`:

```json
{
  "version": 1,
  "watermark": 42,
  "current":  { "sequence": 42, "sha256": "…64 hex…", "builtAt": 1797892349030,
                "validFrom": 1797892349030, "validUntil": 1797892649030,
                "file": "gen-42-<16 hex>.json" },
  "previous": { "sequence": 41, "…": "…" }
}
```

Инварианты pointer, которые проверяет ридер (любое нарушение = `status: corrupt`):

- `version === 1`, `watermark` - конечное число, `current.sequence <= watermark`;
- `previous` либо `null`, либо валидная ссылка с `sequence <= watermark`, отличная от `current`
  по sequence и файлу;
- `validUntil > validFrom`; `file` соответствует `gen-<digits>-<16 hex>.json`;
- размер `pointer.json` ограничен 16 КБ, размер поколения - 64 МБ (чтение через `fstat`).

Payload - единственная обязательная форма: объект с `builtAt > 0` и
`indexes.destinationIndex` (непустой словарь `key -> string[]`, минимум одна непустая запись).
`indexes.venueIndex`, если присутствует, проверяется так же. Остальные поля разрешены и
переносятся без изменений (задел под городские проекции F4).

## 3. F2: последовательность публикации

`publishCityFirstGeneration(dir, { sequence, payload, leaseMs, validFrom?, now?, recover? })`

| Шаг | Что делает | Что гарантирует |
|---|---|---|
| prepare | валидирует payload, пишет `generations/gen-<seq>-<sha16>.json.tmp-*` через `open` + `write` + `fsync` | никакие частичные байты не попадают под финальное имя |
| validate | читает временный файл обратно с диска, сверяет sha256, JSON и форму payload | на диск легло именно то, что собрали; иначе `validation_failed` и tmp удаляется |
| publish | `rename(tmp -> gen-<seq>-<sha16>.json)` | атомарная публикация неизменяемого файла в том же каталоге |
| adopt | выбирает `previous` (последнее поколение, у которого lease ещё покрывает `now` и payload цел) и подменяет `pointer.json` через tmp + `fsync` + `rename` | читатель видит либо старый pointer, либо новый; промежуточного состояния нет |
| verify | читает активное поколение через публичный ридер и требует `source: current` и совпадение sha256 | если verify не прошёл, старый pointer восстанавливается и бросается `adopt_verify_failed` |

Дополнительные правила:

- **Монотонность.** `sequence` строго больше `watermark` из существующего pointer, иначе
  `sequence_not_newer`. Откат указателя вниз невозможен, повторная публикация того же номера
  отклоняется.
- **Один публикатор.** `publisher.lock` создаётся через `mkdir` (атомарно на POSIX и Windows);
  занятый lock = `publisher_busy`. Освобождается в `finally`, в том числе при исключении.
- **Lease.** `leaseMs > 0`, окно задаётся `validFrom` (по умолчанию `now`) и должно покрывать
  момент публикации: `validFrom <= now < validUntil`. Продление = публикация следующего
  sequence (тот же payload с новым `builtAt`/`leaseMs`), а не тихая правка pointer.
- **Ошибка нового поколения.** Любая ошибка до `rename` pointer (валидация payload, round-trip,
  lock, sequence) оставляет активным предыдущее поколение. Ошибка после подмены pointer
  (verify) восстанавливает старый pointer.
- **Восстановление после битого pointer.** Если `pointer.json` нечитаем, публикация по умолчанию
  отказывает (`pointer_corrupt`). Явный флаг `recover: true` разрешает заменить битый pointer
  новым поколением; `previous` в этом случае `null`, потому что доверять старому состоянию
  нельзя.
- **Rollback.** `rollbackCityFirstGeneration(dir, now)` под тем же lock проверяет, что
  `previous` ещё usable (lease + sha256 + форма), и меняет `current` и `previous` местами.
  Нет usable `previous` - `no_previous_generation` или `validation_failed`.

## 4. F3: готовность на старте и восстановление

`checkCityFirstReadiness(dir, now)` возвращает `{ ready, reason, source, generation, watermark,
leaseRemainingMs }`, `readCityFirstGeneration(dir, now)` - активное поколение или `null`.

| Ситуация | `readCityFirstGeneration` | `checkCityFirstReadiness` | Что делает вызывающий код |
|---|---|---|---|
| `pointer.json` отсутствует | `null` | `ready: false`, `reason: missing` | не поднимает CityFirst-путь (503 no-store на маршруте), полный DTO не грузит |
| `pointer.json` нечитаем / нарушены инварианты | `null` | `ready: false`, `reason: corrupt` | то же + алерт публикатору |
| `current` в пределах lease и payload цел | поколение, `source: current` | `ready: true`, `source: current` | нормальная выдача |
| `current` истёк, `previous` ещё в lease и цел | поколение, `source: previous` | `ready: true`, `source: previous` | деградация: выдача идёт по резерву, публикатор отстал, нужен алерт |
| `current` повреждён (sha256/JSON/форма), `previous` цел | поколение, `source: previous` | `ready: true`, `source: previous` | деградация + алерт, затем `rollbackCityFirstGeneration` закрепляет рабочее поколение |
| все кандидаты истекли по lease | `null` | `ready: false`, `reason: expired` | fail-closed 503 no-store, публикатор должен опубликовать новое поколение |
| все кандидаты нечитаемы/отсутствуют | `null` | `ready: false`, `reason: corrupt` | fail-closed 503 no-store, разбор вручную или `recover: true` |

Правила F3:

- Ридер не бросает исключений: любая ошибка чтения трактуется как непригодный кандидат.
- Порядок кандидатов всегда `current -> previous`; `previous` используется только когда `current`
  не прошёл хотя бы одну проверку (lease, файл, sha256, форма).
- `leaseRemainingMs` считается от выбранного поколения; по нему строятся алерты
  (`leaseRemainingMs < 5 минут` = публикатор отстал).
- Ни `readCityFirstGeneration`, ни `checkCityFirstReadiness` не обращаются к
  `getPublicCatalogSessions*`: возврат `null` означает "CityFirst не готов", а не "грузи
  полный каталог". Решение 503/ретрай принимает вызывающий слой.

## 5. Границы текущего PR

В PR только модуль и тесты:

- `apps/backend/src/city-first-generation.ts` - новый файл, никем не импортируется;
- `apps/backend/src/city-first-generation.test.ts` - 12 сценарных тестов, зарегистрированы в
  `apps/backend/package.json` (`test:ts`, `pnpm backend:test:ts`, CI `validate-build-test`);
- этот отчёт.

Не сделано намеренно (следующие отдельные PR после приёмки):

1. **Продюсер.** Вызов `publishCityFirstGeneration` из фонового цикла после пересборки DTO или
   из таймера с периодом заметно меньше TTL (например, 8-минутный цикл DTO при lease 30 минут,
   алерт при остатке < 5 минут). Payload собирается из уже построенных индексов v3-снапшота.
2. **Wiring чтения.** `readCityFirstGeneration` в `public-city.dto.ts` вместо `catalogCache`
   (этап F4/PR-D,PR-F), чтобы city-маршрут работал на поколении, а не на adopt-нутом снапшоте.
3. **Startup-гейт.** В `server-entry.ts`: `checkCityFirstReadiness` до `listen`, лог статуса,
   `source: previous` как `warn`, `ready: false` как `error` (без изменения текущего поведения
   до включения флага).
4. **Наблюдаемость.** Лог-строки `cityfirst_generation_published/readiness` с
   `sequence/sha256/leaseRemainingMs/source/reason`.
5. **Флаг.** Мастер-флаг CityFirst остаётся выключенным; включение - отдельная активация с
   канареечным городом (F5 в плане #193).

## 6. Сценарные тесты

`bash -c "cd apps/backend && node node_modules/tsx/dist/cli.mjs --test src/city-first-generation.test.ts"`
(и `pnpm backend:test:ts`) - 12/12:

| Сценарий | Проверка |
|---|---|
| publish -> read | текущее поколение, sha256, lease, `leaseRemainingMs`, readiness `ok/current` |
| второе поколение + истечение его lease | чтение падает на `previous`, `readiness source=previous`, watermark остаётся новым |
| `sequence <= watermark` | `sequence_not_newer`, активное поколение не меняется |
| ENOENT (пустой каталог) | `reason: missing`, `read` возвращает `null` |
| битый `pointer.json` (invalid JSON) | `reason: corrupt`, `read` = `null`, публикация без `recover` = `pointer_corrupt`, с `recover: true` успешна и `previous = null` |
| повреждённый payload активного поколения | падение на `previous` (readiness `ready: true, source: previous`); после повреждения обоих - `ready: false, reason: corrupt` |
| отсутствует `destinationIndex` / пустой индекс / не-массив | `invalid_payload` до любых записей; активное поколение и watermark не меняются |
| истёк lease | `read` = `null`, readiness `reason: expired` |
| невалидный lease (`leaseMs <= 0`, `validFrom > now`) и `sequence = 0` | `invalid_lease` / `invalid_sequence` |
| занятый `publisher.lock` | `publisher_busy`, после снятия lock публикация проходит, lock снимается |
| rollback | `current` и `previous` меняются местами, чтение даёт старое поколение как `current` |
| `previous` только пока usable | если к моменту публикации нового lease предыдущего истёк, `previous = null`, rollback = `no_previous_generation` |

## 7. Критерии приёмки перед включением (после этого PR)

1. Продюсер публикует поколение не реже, чем раз в `lease/3`; в логах виден `sequence/sha256`.
2. На стенде убийство продюсера (`kill -9`) и рестарт API не дают 503: читается `previous`.
3. Холодный старт API: `checkCityFirstReadiness` до `listen`; первый city-запрос либо 200, либо
   типизированный 503 - без загрузки полного каталога (full-read ledger #186 не растёт).
4. Тесты: истёкший lease, битый payload, отсутствующий `destinationIndex`, битый pointer - все
   дают fail-closed, без 200 с пустой выдачей и без fallback на полный DTO.
5. `leaseRemainingMs` и `source=previous` выведены в лог/метрику с алертом.
6. Parity Москва/СПб/Казань/Смоленск на поколении из publisher (7/7 городских списков из #142).
