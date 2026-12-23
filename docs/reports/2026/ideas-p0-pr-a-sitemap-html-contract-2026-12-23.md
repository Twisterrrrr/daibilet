# Ideas P0 — PR-A: landing HTML gate — remediation report (23.12.2026)

**Branch:** `fix/ideas-p0-sitemap-html-contract-20261222`
**Previous SHA:** `877f84dd35fc8e973f3d5e50a0a014163899bfea`
**New SHA:** `d86c044f6150bfb84f4822e6d9c21a3cefad5a12`
**Base for merge:** `origin/feat/next-monorepo` @ `abe0eed6f5b47b5588d47bdebc70a0c8bafa04d4`
**Production / Web deploy / SEO flags:** не менялись. EventPage/Lite не затрагивались.

**Вердикт:** **PASS (remediation)** по блокерам A.
**Release/deploy:** **HOLD** до отдельной независимой приёмки и owner GO.

## 1. Что было закрыто (follow-up на `877f84dd3`)

| Замечание | Исправление |
|---|---|
| Googlebot-specific robots не учитывался | `readRobotsMetas` читает `robots` и `googlebot*` (`googlebot`, `googlebot-news`, …); `X-Robots-Tag: googlebot: noindex`, `googlebot:noindex`, `noindex`, `none` трактуются как запрет индексации на 200 (fail closed). |
| Конфликтующие canonical | несколько различных `rel="canonical"` → `noindex` (`multiple-canonical`). |
| 304 от stale/no-cache representation принимался за proof indexable | 304 переиспользует кэш только если сам 304 не stale/no-cache (`x-nextjs-cache: STALE`, `cache-control: no-cache/no-store/max-age=0`, `age>0`, `cache-status`, `warning`, `x-vercel-cache`, `cf-cache-status`). Иначе выполняется unconditional GET без условных заголовков; повторный 304 → `unavailable` (`unproven-304`). 304 без кэша → `unavailable` (`http-304`), не redirect/noindex. |
| Fallback к старому indexable после 503/таймаута | любая `unavailable`-проверка (503, timeout, truncated, 304-unproven, fetch error) удаляет сохранённое состояние; следующий 304 не может «воскресить» старый `indexable`. 503 + `X-Robots-Tag` остаётся `unavailable`. |
| Искусственное продление/floor deadline | убраны `Math.max(1_000, deadlineMs)` и `Math.max(500, timeout)`. Бюджет запроса = `min(timeoutMs, remaining)`, без floor; ответ/чтение после общего deadline → `unavailable(deadline)`; очередь слотов тоже ограничена дедлайном. |
| Sitemap мог включать неподтверждённый URL | `/podborki/c/{pilot}` city hubs теперь проходят тот же HTML-gate, что и intent-лендинги; при `unavailable` любой кандидат валит чанк closed (`LandingSitemapUnavailableError`, 503 в route), частичный sitemap не отдаётся. |

## 2. Восстановленный DOT repro

Добавлен `apps/web/src/lib/landing-html-dot-repro.test.ts` (в `scripts/ci-test-files.txt`):
- точные 6 URL аудита (`/aktivnyj-otdyh`, `/vypusknye`, `/improv-i-tribyut/ekaterinburg`, `/novyj-god/moscow`, `/kontserty/moscow`, `/detyam-i-semyam/moscow`) не попадают ни в один из трёх чанков;
- три чанка (`static`, `landings`, `landings-v2`) согласованы с HTML одного generation cut; indexable контрпример `/rechnye-progulki` остаётся;
- переход `index → noindex → index` по общему fake-origin; `200/304/503`;
- stale/no-cache 304 (4 варианта заголовков), 304 без кэша/повторный 304, 503 без fallback на старый indexable;
- Googlebot meta/header, конфликтующие canonical;
- deadline: `deadlineMs=150` при ответе 300ms → `unavailable(deadline)` (старый floor 1000ms принимал), abort запроса около 120ms (старый floor 500ms);
- чанк с `503` на одном URL → `LandingSitemapUnavailableError`, без частичной выдачи.

## 3. Проверки (23.12.2026)

- Targeted (`landing-html-*`, `landing-sitemap-*`, `sitemap-landing-html-contract`): **55/55 pass**.
- Full web CI (`node scripts/run-unit-tests.mjs --ci`): **87 файлов / 510 тестов, 0 fail**.
- Web typecheck (`tsc --noEmit`): **exit 0** (ключ `d86c044f6`).
- `git merge-tree --write-tree origin/feat/next-monorepo d86c044f6`: **clean** (`e45819c9…`).

## 4. Ограничения

- Live production HTTP/SSR не выполнялся (production не трогали); проверки — unit + fake-origin/mock generation cut.
- При merge с B/PR-4 ожидается только конфликт в `apps/web/scripts/ci-test-files.txt` (добавлены строки в конец файла) — сохранить все тестовые файлы.
