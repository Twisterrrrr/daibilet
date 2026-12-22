# Prepared Events sitemap: lease-инцидент и аудит PR #199 (22.12.2026)

Статус: **P0 не закрыт**. Код PR #199 (`5e7d43439`) с точки зрения аудита готов к merge, но
эксплуатационная автоматизация на MSK не развёрнута, алерты не подключены, 24-часовое
наблюдение не начато. Любой успешный ручной renew не закрывает инцидент.

## 1. Хронология (МСК)

- 21.12 22:10:57 — истёк lease поколения `1797876657900`; последний 200 на `/sitemaps/events.xml`
  был в 22:09:36, далее 503 (nginx намеренно без stale).
- 22.12 08:38:02 — ручное восстановление #1: `sequence=1797917882767`, lease до 09:38:02,
  `previous=null`.
- 22.12 09:05:22 — восстановление #2: `sequence=1797919522825`, lease до 10:05:22,
  `previous` = поколение 08:38.
- 22.12 09:38:02 — lease previous истёк: резервного валидного поколения сейчас нет.
- На MSK нет автоматики: `/opt/daibilet-sitemap` отсутствует, sitemap-юнитов и таймеров нет
  (`systemctl list-timers`, `list-unit-files`).

## 2. Текущее поколение `1797919522825` — проверено 22.12 09:36–09:37 МСК

| Параметр | Значение |
|---|---|
| validFrom / validUntil | 09:05:22.825 / 10:05:22.825 МСК (3600 с) |
| manifest SHA-256 | `079986af336e7d2373721817c460cac783603df71d0c2120ab347781acb957cb` |
| XML SHA-256 / bytes | `03d375324a6e9bc173ed44b4830496d4c2092c95a27cc9e57cc4a1d10105817a` / 979796 |
| counts | catalogItems 4108, freshness 189022, eventPages 1952 |
| revisions | r2 `32c4c671…`, freshness `00cde72b…`, eventPage `f1a4e29f…`, calendar `80e4f8b7…` |
| loc / lastmod | 4273 / 4273, уникальных 4273, все `https://daibilet.ru/events/…` |
| lastmod диапазон | 2026-11-10T06:33:40.409Z … 2026-12-22T05:44:58.405Z |
| Low Signal | обе ссылки на месте |
| delta к previous | +8 / −0 |

Независимые проверки:

- `sha256sum` файлов на MSK совпадает с `pointer.manifestSha256` и с телом, которое отдаёт
  `https://daibilet.ru/sitemaps/events.xml` (Googlebot и Bingbot UA, HTTP 200).
- `counts.freshness` 189022 = число записей живого `/api/public/events/freshness`; максимум
  `updatedAt` источника совпадает с максимумом lastmod в XML.
- `counts.eventPages` 1952 = read-only SQL по `EventPage` (READY, publishedAt, isIndexable, есть связь).
- `counts.catalogItems` 4108 независимо не проверялось.
- `revisions.r2` постфактум не пересчитывается: `catalog_pointer.active_snapshot` уже на epoch 580
  (`f414d28f…`). Остальные revisions — непрозрачные аттестации authority; сверены только counts.
- canonical/robots: отдаются роутом/nginx как раньше, политика не менялась; в самом XML только loc/lastmod.

## 3. Аудит PR #199: HEAD `5e7d4343985b150bff51d2a8c8fd1ece32bedace`

CI: run `50986055535` — **3/3 SUCCESS** на этом SHA. Коммиты: `477f4feaa`, `02c613cf4`,
`4f402f21e`, `5e7d43439`.

| Пункт P2 | Статус | Доказательство |
|---|---|---|
| TS2741 `NODE_ENV` | закрыт | `capture-prepared-events-source.ts:26` задаёт `NODE_ENV:\"production\"` |
| CI 3/3 на точном SHA | закрыт | `5e7d43439`, run `50986055535` |
| FAIL-2 systemd | закрыт | юниты работают из `/opt/daibilet-sitemap/release` с `ExecStartPre` проверкой скрипта и tsx; на MSK этого каталога ещё нет |
| monitor в среде, близкой к MSK | проверено | запуск CLI на копии реального бандла: `ok`, `remainingSeconds`; пустой каталог → `critical`, exit 1 |
| lock в мониторинге | закрыт | в JSON `lockPresent`/`lockAgeSeconds`; stale lock 600 с → `warning`, exit 1; свежий lock (<300 с) → `lockPresent:true`, `ok` (publisher может держать блокировку штатно) |
| тесты конкурентности/рестарта/lock | закрыты | 22 теста: `prepared-events-sitemap.test.ts` 12 (в т.ч. concurrent build/renew, restart-equivalent reader, lock warning, expired rollback), `source-cut` 4, `renderer-artifact` 3, `transfer-auth` 3 |
| сквозной producer/transport | описан и частично реализован | worker-скрипты capture/render/attest/transfer/receiver + unit-шаблоны + Ed25519-аттестация; prerequisites (release-checkout, authority pins, SFTP/права) вынесены в installation gates |

Проверка CLI (Windows, копия реального бандла, код HEAD):

- чистый бандл → `severity: ok`, `lockPresent: false`, exit 0;
- `publisher.lock` возрастом 10 мин → `severity: warning`, `lockAgeSeconds: 600`, exit 1;
- пустой каталог → `severity: critical`, exit 1;
- `renew` без `DAIBILET_SITEMAP_OFFLINE_PRODUCER=1` → exit 1.

## 4. Остаточные FAIL/RISK (почему P0 остаётся HOLD)

1. **Автоматика не установлена на MSK.** Нет `/opt/daibilet-sitemap/release`, нет unit-файлов и
   таймеров. Без ручного renew в 10:05:22 МСК снова будет 503.
2. **Доставка алертов не настроена.** Есть шаблон `daibilet-events-sitemap-alert@.service.example`;
   внешний pager/инцидент-канал не подключён и не проверялся.
3. **Резерв отсутствует.** `previous` (поколение 08:38) истёк в 09:38:02. До следующей публикации
   любой сбой current ведёт к fail-closed 503 (rollback недоступен).
4. **Revisions не переверифицируемы постфактум** (r2 проверяется только на момент cut; freshness/eventPage/calendar —
   аттестация authority). Нужен сохранённый authority-артефакт cut для будущих проверок.
5. **Транспорт между хостами не проверен в реальном окружении** (SFTP, права, cgroup, release checkout).
6. **24-часовое наблюдение не начато** — оно стартует после включения регулярного pipeline.

## 5. Параметры следующей операции (для отдельного GO владельца)

Цель: восстановить резерв и дотянуть до включения автоматики.

- Окно: публикация **не позднее ~09:50 МСК**, чтобы у нового поколения было >15 мин запаса;
  текущий lease истекает 10:05:22 МСК.
- Требования к новому поколению: `sequence` = время cut в мс, **строго больше** watermark
  `1797919522825`; `validUntil = sequence + 3600000`; scope `msk-events-176`; cut из актуальных
  R2/Freshness/EventPage (read-only, repeatable read); новый каталог `events-<uuid>` и атомарный
  `pointer.json`; `previous` = текущее поколение `1797919522825` (пока оно валидно).
- Нельзя: продлевать старый manifest, менять `validUntil`/`sequence` руками, публиковать второй
  publisher, трогать nginx/флаги/CityFirst.
- Чек-лист после публикации:
  1. `sha256sum manifest.json` = `pointer.current.manifestSha256`;
  2. `sha256sum events.xml` = `manifest.xml.events.sha256`, размер = `bytes`, loc/lastmod = 1:1,
     все URL `https://daibilet.ru/events/…`, lastmod валидные ISO, max lastmod не старше cut;
  3. HTTP 200 на `/sitemaps/events.xml` и `/sitemaps/events` (Bingbot/Googlebot UA), тело по SHA
     совпадает с manifest;
  4. `monitor` → `severity: ok`, `lockPresent: false`, `role: current`;
  5. `previous` указывает на `1797919522825` — резерв снова есть.
- Rollback: `rollback <dir> <scope>` работает только пока `previous` валиден по своему исходному
  lease; после истечения — fail-closed и новый verified cut.

## 6. Метод и ограничения проверки

Проверялось: SSH read-only к MSK (файлы бандла, pointer, процессы, юниты, таймеры), read-only
`psql`-агрегаты, внешние GET (Googlebot/Bingbot UA), локальный запуск CLI на копии реального
бандла. Не выполнялось: cut, публикация, установка юнитов/таймеров, правка nginx, флагов и CityFirst.
Отчёт лежит отдельным файлом; индекс `docs/reports/README.md` не менялся, чтобы не конфликтовать
с открытым PR #197.

