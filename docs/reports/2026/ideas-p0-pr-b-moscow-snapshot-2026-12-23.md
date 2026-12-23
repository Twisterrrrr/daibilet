# Ideas P0 — PR-B: Moscow snapshot validation — remediation report (23.12.2026)

**Branch:** `fix/ideas-p0-moscow-snapshot-validation-20261222`
**Previous SHA:** `fa76e9e7d6a588821447a29e34142aa8b4110665`
**New SHA:** `f3e40c4e2214772c27e9ab09ecc5623054cba93a`
**Commits:** `f8406f418` (backend revision/legacy date rebuild), `f3e40c4e2` (web strict ISO timestamps)
**Base:** `origin/feat/next-monorepo` @ `abe0eed6f`; `#192` (`a5c9f0e87`) уже в ancestry ветки — отдельный PR/решение не дублируется.
**Production / Web deploy:** не менялись. EventPage/Lite не затрагивались.

**Вердикт:** **PASS (remediation)** по блокерам B.
**Release/deploy:** **HOLD** до отдельной независимой приёмки и owner GO. Deploy — **API first → Web**.

## 1. Что исправлено

### 1.1 Legacy snapshot rebuild при смене даты + `catalogRevision`
Было (`fa76e9e7d`): датовый запрос на legacy v1/v2 форсил rebuild внутри фильтра, затем:
- новый срез фильтровался по `candidateIds` **старого** среза → частичная выдача/расхождение при смене даты;
- `revision` перепривязывался через `currentCatalogRevision()` после await → строки одного среза могли получить id другого среза;
- inline-rebuild возвращал `sessionsWithEventPages`, тогда как `adoptCatalogCache` сохраняет новый массив (editorial image / public slug) → identity-check терял revision, global snapshot получал `catalogRevision: null`.

Стало:
- `CatalogSnapshotRead` несёт `snapshotVersion`; `readCatalogSnapshotOfSessions` экспортирован и связывает revision по identity (нет identity → `revision: null`, `snapshotVersion: null`, fail closed).
- `resolveCatalogSelection` определяет legacy по **захваченному снимку**, а не по живому `catalogCache`; для legacy date-range сначала делает rebuild, затем строит все строки и revision из этого пересобранного снимка; старые id не режут новый срез; `currentCatalogRevision()` после await не вызывается.
- `filterSessionsByDateSlots` выделен отдельно; публичная обёртка `filterPublicCatalogSessionsByDateRange` сохраняет поведение для `dto.js`-вызовов.
- `scheduleInlineCatalogRebuild` возвращает **фактически усыновлённый** массив (`adoptedSessions`) — rows+revision остаются identity-bound.

### 1.2 OPEN_DATE / strict ISO
- `isIsoGeneratedAt`: полный ISO `YYYY-MM-DDTHH:mm[:ss[.frac]]` с обязательной зоной (`Z`/`±HH:MM`), реальные календарные границы (високосные, дни месяца, часы/минуты/секунды/смещение), отказ на `2026-02-30`, `2026-12-26T12:00:00.000Zjunk`, timestamp без зоны.
- `OPEN_DATE` строки без `startsAt` (missing/null/пустая строка) остаются легальными; **непустой** `startsAt` обязан быть строгим ISO (числа/булевы/объекты/мусор отклоняются).

## 2. Проверки (23.12.2026)

- Backend `public-catalog-revision.test.ts`: **5/5 pass**; backend typecheck **exit 0**.
- Web `thematic-catalog-snapshot.test.ts` + `thematic-preview.test.ts`: **38/38 pass**; web full CI **82 файла / 489 тестов, 0 fail**; web typecheck **exit 0**.
- Повторены предыдущие контрпримеры: `{items:[],total:5}`, `generatedAt:'garbage'`, 1/20, 200/201, mixed generation, duplicates, `[null]`, `null/{}/503/malformed JSON`, valid empty — отклоняются/проходят как положено.
- Независимый loopback-fixture (SSR data path `buildThematicPreviewData`, API-First shape):
  - `new-year`: sourceTotal **549**, rendered **549**, Москва facet **275** = scoped **275**;
  - `concerts-genre`: **1748 / 1748**, Москва **583** = **583**;
  - `family-kids`: **250** source / **249** rendered (open-date hop-on-hop-off исключён из блоков, но принят контрактом), Москва **63** = **63**;
  - API-first без `catalogRevision` → `ThematicCatalogSnapshotError: catalog-revision-missing`;
  - mixed revision на offset 200 → `generation-mismatch`;
  - partial/stale page (пустая страница при `total=549`) → `page-shape-mismatch`;
  - восстановление после возврата поля → sourceTotal **549**.

## 3. Deploy / merge notes

- **API first**: backend `f8406f418` (и ранее `2ffa0d305`, отдающий `catalogRevision`) выкатывается до web `f3e40c4e2`. Пока API не отдаёт поле, strict-контракт отклоняет снимок, ISR сохраняет последнюю валидную HTML-версию.
- Merge с A: единственный конфликт — `apps/web/scripts/ci-test-files.txt` (строки добавлены в конец); сохранить оба набора тестов.
- Live production API/SSR не менялись; production-запись не выполнялась.
