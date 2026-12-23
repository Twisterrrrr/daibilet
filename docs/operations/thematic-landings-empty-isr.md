# Thematic landings: пустой ISR-снапшот («0 программ» + noindex) — восстановление

Инцидент 2026-12-21/22: сборка 17:52 запечена с `EMPTY_CATALOG_SNAPSHOT` для первой geo-страницы
каждой темы: `/novyj-god/moscow`, `/kontserty/moscow`, `/detyam-i-semyam/moscow`
(`total: 0`, `generatedAt: null`, `robots: noindex, follow`). Национальные и остальные города — с данными.

Причина: `fetchCatalogSnapshot` молча превращал `null`/`{}`-ответ API в пустой снапшот, он кешировался
(`unstable_cache` 300 c + Next fetch data cache), а страница отдавалась как ISR `STALE`
(`initialRevalidateSeconds=300`, `initialExpireSeconds=31536000`, `s-maxage=300, stale-while-revalidate≈1 год`).

Фикс — PR #192 (`fix/web: thematic landings must not bake an empty catalog snapshot into ISR`):
- `apps/web/src/lib/thematic-catalog-snapshot.ts`: `isUsableCatalogPage`, `buildThematicCatalogSnapshot`,
  `loadThematicCatalogSnapshot`.
- `fetchCatalogPage` бросает `ThematicCatalogSnapshotError` на `null`/`{}`/битой странице (не кешируется).
- Ретрай идёт через `loadThematicCatalogSnapshot` → `readFreshPage` с **`bypassCache: true`**:
  запрос получает дополнительный ключ `_fresh`, поэтому выходит и из `unstable_cache`, и из Next fetch data cache
  (повтор не перечитывает тот же отравленный ответ).
- CI-сборка без API (`DAIBILET_CI_ALLOW_EMPTY_NEW_YEAR=1` + build phase) работает как раньше.
- В журнале web при ретрае печатается `[thematic-preview] fresh retry for <landing> offsets ...`.

## 1. Проверка артефакта после деплоя (MSK, read-only)

```bash
cd /opt/daibilet/apps/web/.next/server/app
for d in novyj-god kontserty detyam-i-semyam; do
  for f in $d/*.html; do
    echo "$f $(grep -o 'total[^,]*' $f | head -n1) $(grep -o 'sourceTotal[^,]*' $f | head -n1)"
  done
done
```

Ожидание: ни одной строки с `sourceTotal...:0`/`total...:0`. Если есть — новый артефакт снова запечён с пустой страницей, деплой не принимать.

## 2. Проверка живых страниц

```bash
node scripts/check-thematic-landings.mjs --base https://daibilet.ru
```

Проверяет: HTTP 200, `Найдено N` > 0, `robots` не `noindex` на непустых страницах, печатает `x-nextjs-cache`
и `ETag` (для обнаружения зависшей `STALE`), и что в списке городов `/novyj-god` есть «Санкт-Петербург».

Дополнительно (read-only):
- `/novyj-god` — H1 «Новый год 2027 в России…», `Найдено 671` (актуальное значение зависит от каталога),
  в списке городов и строках событий присутствует «Санкт-Петербург»;
- `/novyj-god/saint-petersburg` — H1 «…в Санкт-Петербурге…», `Найдено 251`, `robots: index, follow`;
- другие мультилендинги (`/rechnye-progulki/*`, `/avtobusnye-ekskursii/*`, `/vecherinki-na-teplohode/*`,
  `/stendap-i-yumor/*`) — HTML 260–780 КБ, списки на месте (нулевых страниц нет).

## 3. Адресная ревалидация уже испорченных страниц

Код-фикс **не пересоздаёт** уже запечённые ISR-страницы сам: пока страницу не ревалидировать (или пока деплой
не заменит артефакт с перерендером), `/novyj-god/moscow` и `/detyam-i-semyam/moscow` могут продолжать отдавать 0.
Используем существующий внутренний endpoint (`apps/web/app/api/internal/revalidate/route.ts`):

```bash
curl -sS -X POST https://daibilet.ru/api/internal/revalidate \
  -H "Authorization: Bearer $DAIBILET_NEXT_REVALIDATE_SECRET" \
  -H 'content-type: application/json' \
  -d '{"paths":["/novyj-god/moscow","/detyam-i-semyam/moscow"],"tags":["thematic-preview-catalog"],"skipIndexNow":true}'
```

- `paths` — сбрасывает Full Route Cache (ISR) для конкретных страниц;
- `tags: ["thematic-preview-catalog"]` — сбрасывает `unstable_cache` страниц каталога темы;
- `skipIndexNow: true` — не пинговать поисковики, пока страница не проверена (после проверки можно повторить вызов без него).
- Секрет: `DAIBILET_NEXT_REVALIDATE_SECRET` (тот же, что для остальных internal-вызовов; в ответе придёт
  `{"ok":true,"revalidatedPaths":[...]}`).

После ревалидации проверить:
1. `curl -sS -D - -o body.html https://daibilet.ru/novyj-god/moscow` — `HTTP 200`, `ETag` изменился,
   `Найдено N` > 0, `robots: index, follow`;
2. то же для `/detyam-i-semyam/moscow`;
3. `node scripts/check-thematic-landings.mjs --base https://daibilet.ru` → `RESULT: OK`;
4. журнал web: `journalctl -u daibilet-web --since "-10min" | grep -E "thematic-preview|Public API"` —
   при ретраях будут строки `[thematic-preview] fresh retry ...`; ошибок `ThematicCatalogSnapshotError` быть не должно.

Если после ревалидации страница всё ещё 0: проверить API `http://127.0.0.1:4000/api/public/events?landing=new-year&limit=1&offset=0`
и историю (`total`, `generatedAt`); при живом API и повторяющемся 0 — смотреть `[thematic-preview] fresh retry` в журнале
и повторить ревалидацию (fetch data cache истекает за 300 c; ретрай обходит его по `_fresh`-ключу).

## Строгая валидация снимка (DOT P0 QA, 2026-12-22)

`thematic-catalog-snapshot.ts` проверяет каждую страницу каталога до сборки снимка:

- `items` — массив объектов с непустым `id` (`items: null`, `items: [null]` отклоняются);
- `generatedAt` — ISO-время, которое реально парсится (`'garbage'` отклоняется);
- `total` — целое `>= 0`, `limit` — целое `> 0`, `offset` страницы совпадает с запрошенным;
- форма страницы: `items.length === min(limit, max(0, total - offset))`
  (поэтому `{items: [], total: 5}` — неполный ответ, а не валидный пустой каталог);
- поколение: все страницы несут одинаковый `catalogRevision` — id среза каталога из API (`${snapshotVersion}:${builtAt}`); страница другого среза отклоняется даже при разнице в 1 секунду;
- дубли `id` между страницами и дрейф `total`/`limit` между страницами отклоняются;
- `total`/`limit`/`offset` должны быть настоящими числами: `null`, `false`, `""` больше не читаются как 0; `offset` обязателен;
- карточка — реальная строка каталога: `id`, непустой `title` и корректный `startsAt` (только `{id}` отклоняется);
- `generatedAt` не может быть далеко в будущем (допуск 60 c на расхождение часов).

Валидный пустой каталог (`items: []`, `total: 0`, реальный `generatedAt`) принимается.
Неполный/битый ответ и ошибка транспорта (HTTP 503, malformed JSON) дают
`ThematicCatalogSnapshotError` после одного fresh-ретрая: страница не запекается
пустой, а ISR сохраняет последнюю валидную версию HTML. `allowEmpty` остаётся
только для CI-сборки без API.

Проверено на production API 2026-12-23: `new-year` 549 событий / 3 страницы,
`concerts-genre` 1747 / 9, `family-kids` 250 / 2 — строгий контракт принимает
живые ответы. `generatedAt` в публичном API ставится на каждый ответ отдельно
(разница между страницами — миллисекунды), а `catalogRevision` один на весь срез
каталога — именно он и проверяется. Если кэш-проходка неполная, весь снимок
перечитывается заново через fresh-ключ: смешение кэшированных и свежих страниц
исключено.

**Порядок деплоя:** поле `catalogRevision` добавляет backend
(`apps/backend/src/public-catalog.dto.ts`), поэтому API выкатывается раньше web.
Пока API не отдаёт `catalogRevision`, строгий контракт отклоняет снимок
(`catalog-revision-missing`) и страница сохраняет последнюю валидную версию.
