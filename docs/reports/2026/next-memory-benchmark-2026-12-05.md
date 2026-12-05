# Бенчмарк памяти Next.js 15.5.20 и 16.4.6

Дата: 05.12.2026  
Решение владельца: **оставить Next.js 16.4.6, rollback не выполнять**.

## Краткий результат

| Показатель | Next 15.5.20 | Next 16.4.6 |
|---|---:|---:|
| Production build | 133,0 с | 132,9 с |
| Сгенерировано страниц | 217 | 216 |
| Next server ready | 666 мс | 150 мс |
| Пик RSS основного build-процесса Node | 2 486 MiB | 2 407 MiB |
| Пик heap used основного Node | 1 685 MiB | 1 571 MiB |
| Пик external основного Node | 445 MiB | 461 MiB |
| GC основного Node | 2 021 / 11,04 с | 2 140 / 11,03 с |
| Пик совокупного Node RSS / PSS | 6 447 / 4 763 MiB | 3 856 / 2 803 MiB |
| Максимум процессов Node по sampler | 35 | 19 |
| Пик cgroup memory.current | 5 650 MiB | 6 246 MiB |
| Пик cgroup anon / file | 4 652 / 837 MiB | 3 787 / 2 206 MiB |

Лимит контейнера был 8 GiB и 4 CPU. У обеих сборок `memory.events`: `high=0`, `max=0`, `oom=0`, `oom_kill=0`; cgroup PSI `some` и `full` равны нулю. У Next 16 общий cgroup peak примерно на 11% выше, но anonymous memory примерно на 19% ниже, а file cache выше на 1,37 GiB. Cgroup total нельзя трактовать как эквивалент роста heap Node.

В короткой runtime-серии после старта измерены:

| Показатель | Next 15.5.20 | Next 16.4.6 |
|---|---:|---:|
| Пик Node RSS | 422 MiB | 348 MiB |
| Пик Node heap used | 193 MiB | 117 MiB |
| Пик Node external | 12,0 MiB | 11,7 MiB |
| GC observations | 115 / 394 мс | 92 / 268 мс |
| Пик runtime PSS / cgroup current | 384 / 344 MiB | 309 / 269 MiB |

Runtime-профиль короткий и синтетический; он не является прогнозом production capacity.

## Runtime: HTML, Flight, Route Handler, sitemap

Проверены холодный и повторный City HTML, Flight-запрос с валидным router-state, `/api/public/destinations`, неизвестная venue slug, холодный и прогретый sitemap. Группы конкурентных запросов содержали 12 запросов; sitemap отдельно запускался первым после очистки только runtime Data Cache, затем выполнялись 3 тёплых запроса.

| Сценарий | Next 15.5.20 | Next 16.4.6 |
|---|---:|---:|
| Первый City HTML после очистки runtime cache | 203 мс, 56 672 B | 787 мс, 54 635 B |
| Среднее группы из 12 City HTML в двух повторах | 442–448 мс | 267–689 мс |
| Среднее группы из 12 Flight в двух повторах | 68–89 мс; 188 B | 191–220 мс; 372 B |
| `/api/public/destinations`, 12 запросов | 60–88 мс; 198 B | 104–119 мс; 198 B |
| Холодная Venue SSR, 12 параллельных запросов | 172 мс; MISS | 326 мс; MISS |
| Venue SSR после прогрева | 46 мс; HIT | 90 мс; HIT |
| Холодный sitemap, группа из 12 | 163 мс | 198 мс |
| Тёплый sitemap, группа из 3 | 13 мс | 23 мс |

Все проверенные ответы имели ожидаемые статусы и типы: HTML `text/html`, Flight `text/x-component`, JSON `application/json`, sitemap `application/xml`. City HTML и Flight возвращали `Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate`. Flight включал `Vary: rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch, Accept-Encoding`.

Новая venue slug, отсутствовавшая среди prerendered params, возвращала HTML 200, `x-nextjs-cache: MISS`, `s-maxage=300, stale-while-revalidate=31535700`; повторная группа получила HIT. 12 параллельных холодных запросов к одной venue дали один запрос `/api/public/venues/bench-venue-cold`.

Холодный sitemap в обеих версиях вернул 200 и 246 B, `Cache-Control: public, s-maxage=300`. Для 12 конкурентных холодных запросов каждая версия выполнила один upstream-вызов `/api/public/venues`; последующие тёплые запросы не создавали новый вызов.

Время HTTP заметно колебалось между повторами, особенно у Next 16 City HTML. Тестовая машина разделялась с другими локальными Docker workloads, fixture небольшой. Эти latency значения - наблюдения конкретных запусков, а не статистически строгий рейтинг.

## Ограничения сопоставления версий

- Одинаковый исходный snapshot: синтетический локальный HEAD `d1e3f57606eaa4026a70ac387a8b17f19954cc8d`, tree `0a072c7e951f40ca559f737163b8826a33d5dd21`. Он собран из актуального `origin/feat/next-monorepo` и локальных голов PR #90/#95; в GitHub не публиковался.
- Одинаковые Node 22.23.1 Linux, pnpm 11.7.0, webpack, детерминированный mock API, пустая локальная PostgreSQL после миграций, 4 CPU и 8 GiB RAM.
- Для Next 15.5.20 понадобился одноразовый compatibility overlay: версия пакета закреплена на 15.5.20, `--webpack` принят общей командой сборки, lint при build пропущен для выравнивания с пайплайном Next 16, добавлен типовой/runtime shim для `updateTag` и второго аргумента `revalidateTag`. Тестируемые SSR маршруты не вызывают эти tag invalidation APIs; overlay не является production-реализацией.
- Next 15 не исполняет Next 16 `proxy.ts` как middleware. Поэтому request path не полностью эквивалентен, а 217 против 216 страниц - заметное различие build output.
- У Next 16 общий cgroup peak выше преимущественно из-за file cache при меньшем `anon`; у Next 15 sampler увидел больше Node-процессов. Учет worker/processes и кеша между версиями различается.
- Runtime concurrency fixture отвечает быстро и не моделирует медленный API. `maxActive=1` у fixture не доказывает поведение при upstream latency/насыщении.

## Вывод

Решение - оставить Next.js 16.4.6. Сборки почти одинаковы по времени; в данном запуске Next 16 быстрее достиг ready и показал меньший Node RSS/PSS/heap на измеренных runtime профилях. Суммарный cgroup peak Next 16 был выше, но остался ниже 8 GiB и не сопровождался memory pressure или OOM.

Сравнение не даёт оснований менять версию и не подтверждает универсальную регрессию SSR latency. Повторные сравнения версий не нужны без нового конкретного признака проблемы. См. также [единый staging/deployment checklist](../../checklists/next-ssr-staging-acceptance.md) и sanitized raw measurements `next-memory-benchmark-2026-12-05.json`.
