# DAIBILET — локальная приёмка двухконтурной сборки: стек, безопасность, регрессии
Дата: 2026-12-30. Назначение: независимое ревью Astra. Не deployment GO.

## Контракт поставки
Строим чистый двухконтурный продукт (SPB producer / MSK consumer), совместимый с прежней авторитетной БД; не обновляем грязную рабочую копию MSK и не переносим все старые PR механически. Старый runtime остаётся до приёмки staging и проверенного rollback. Production, GitHub merge/push и настоящая БД в этой итерации не изменялись.

База сравнения локального кода: f7ebe36dd24663abc63789c0aff9b393a2a0f067; публичная ревизия для чтения Astra: cc3ccfc4ba4e0e20d7dcd34ce865f94b78173c21. Промежуточные локальные коммиты b453a2b2ad1c4630a1e16c7ee686d2c32e1e101d (CityFirst retry, rewrite watermark, #226 read caching) и 3874b2a9eb3daffba0c34b5357ee0e1bbbdc7ef7 (Next/React/Sharp). Итоговая ревизия включает этот документ, адресный security diff и все предыдущие изменения.

## Изменения
- Next 16.5.3, React/ReactDOM 19.3.1 (WEB и admin), Sharp 0.35.6/libvips 8.18.8; Next 16.5.6 не найден в npm. React Router DOM 7.18.8, Zod 4.6.7 во всех трёх потребителях, Nodemailer 10.6.3, gRPC 1.14.6, Mailparser 3.15.17. Точечный override cross-spawn 7.0.6 → 7.1.1. Версии сверены с реестром и фактической установкой; lockfile сохранён.
- SMTP: во всех трёх отправителях выключено неявное чтение файлов и URL, недопустимые заголовки отклоняются до отправки; действующая форма HTML сохраняется, заказ остаётся в письме, ссылка на событие сохранена. Входные email-валидаторы Zod прерывают проверку при превышении максимальной длины. Два устаревших теста шаблона приведены к уже утверждённому branded-шаблону; не удалены проверки ID, ссылки, экранирования.
- #226: bounded Places PDP cache (single-flight, TTL, byte/entry/concurrency bounds, generation invalidation), успешная request-local memoization WEB. CityFirst: повтор идентичного SHA принимает только строго совпадающую проверенную проекцию, повреждённая не перезаписывается. Rewrite diff обновляется только после полного успешного sync, исключены targeted/partial/standby из watermark.

## Аудит и runtime
pnpm audit --prod: critical 1 → 0, high 27 → 15, moderate 45 → 26, low 7 → 6. Оставшиеся high в путях отчёта относятся к Prisma CLI/config/dev adapter tree и CSS build chain Tailwind/PostCSS (fast-uri, nanoid, postcss, deepmerge-ts, effect, mysql2, source-map-js). Прямых high и moderate в проверенных runtime-путях после обновления не обнаружено; не считать это доказательством отсутствия уязвимостей. Нужны проверка фактического release artifact и патчи сборочных инструментов без принудительных major-upgrade. Не запускали audit fix --force.
Node 26.15.1 Linux (официальный образ): 5/5 тестов cache Places; полный application build/runtime пока не сертифицирован. Фактический host Node 22.20.0; pin/engines текущей сборки оставлены Node22. PostgreSQL 19.0 (официальный образ, пустая одноразовая БД): все 71 миграция применены, Prisma smoke PASS. Это не pg_upgrade существующей базы. Prisma CLI/client/adapter-pg 7.8.0, pg 8.22.0 сохранены. Prisma 8.0.1 имеет отличную пакетную архитектуру, Client/adapter latest 7.10.1; обновление ORM отдельно после compatibility QA. TS WEB/backend 6.0.3, admin 5.9.3; Vite 6.4.3, pnpm 11.7.0. Major смена TypeScript, Vite и pnpm не является блокером текущего кандидата.

## Функциональный стенд
- CityFirst native publisher на отдельной локальной БД принял свежую типизированную генерацию epoch 8. /api/public/places: HTTP 200, точный ID, My Day также прочитан из той же генерации. Старый снимок с истёкшим lease и снимок без Places shards были отклонены, после штатной пересборки прошли.
- WEB build на том же 14-row synthetic fixture: 135.3 → 125.0 s. TypeScript backend, WEB и admin PASS; admin Vite build 8.04 s, JS 577.81 kB (gzip 168.56 kB), отдельная работа по code splitting.
- Повтор AUTH/Places/staff gateway backend PASS. WEB regression: 28 PASS, 1 условный CLI test skipped. Реальный локальный SMTP retry recovery с ровно одной доставкой PASS; 36 Node tests SMTP/template/source sync/rewrite diff PASS. Browser AUTH-14 10/10 на Chrome + локальном TLS SMTP: QR, wrong password, MFA, Secure/HttpOnly cookie, forgot/reset, hash-only и MFA сохранён. 5/5 cache tests на Node26; 12/12 physical idempotency ранее на Windows; 18/18 rewrite sync guard ранее.

## Наиболее сопоставимый замер: f7 → текущий security candidate
Одинаковый harness, те же 7 URL × 3, одинаковая 14-row synthetic A-выборка, свежие поколения отличаются lease. Первый запрос в процессе и среднее двух повторных TTFB, мс; не настоящая холодная ОС и не field RUM. 21 совпадение HTTP status/canonical/robots. Без заявлений о production.

| URL | HTTP | Первый, мс | Повторный, мс |
|---|---:|---:|---:|
| /my-day?city=moskva | 200 → 200 | 67.5 → 78.3 | 10.1 → 10.8 |
| /api/public/places?city=moskva&mode=my-day&limit=500 | 200 → 200 | 46.9 → 52.6 | 11.2 → 9.8 |
| / | 200 → 200 | 42.5 → 34.6 | 10.0 → 9.6 |
| /moscow/places/museums | 200 → 200 | 229.0 → 222.4 | 25.5 → 29.8 |
| /moscow/events/concerts | 404 → 404 | 155.8 → 183.1 | 22.2 → 25.0 |
| /admin/login | 401 → 401 | 4.9 → 6.0 | 4.1 → 4.7 |
| /admin/forgot-password | 401 → 401 | 3.1 → 4.7 | 3.5 → 3.5 |

## Расширенная матрица 33 URL × 3
99 ответов: 84 HTTP 200, 6 redirects 308, 6 auth 401, 3 expected 404 (нет типизированных концертов в малой synthetic выборке); 0 транспортных ошибок. Предыдущие архивы сравнения использовали разные версии кода и порядок прогрева; ниже бритьё хвостов и наблюдаемая динамика, не строгий A/B. Для новогодних URL ранний baseline имел положительный сезонный снимок, пустая выдача текущей базовой матрицы намеренно noindex. Отдельное положительное SEO испытание ниже.

| URL | HTTP | Первый, мс | Повторный, мс | Старый receipt |
|---|---:|---:|---:|---|
| / | 200 → 200 | 42.5 → 47.2 | 10.0 → 10.9 | web-final-f7ebe36d |
| /account/purchases | 200 → 200 | 34.1 → 50.3 | 6.9 → 8.6 | web-cityfirst-lab-11ba06 |
| /admin/login | 401 → 401 | 4.9 → 6.1 | 4.1 → 6.2 | web-final-f7ebe36d |
| /admin/forgot-password | 401 → 401 | 3.1 → 4.0 | 3.5 → 4.3 | web-final-f7ebe36d |
| /blog | 200 → 200 | 72.0 → 41.4 | 21.0 → 11.5 | web-cityfirst-lab-11ba06 |
| /blog/moscow-2-dnya-samostoyatelno-marshrut | 200 → 200 | 75.1 → 44.1 | 8.9 → 8.5 | web-prepared-new-year-home-lab |
| /cities/moscow | 308 → 308 | 4.0 → 4.5 | 4.1 → 3.4 | web-cityfirst-lab-11ba06 |
| /events | 200 → 200 | 47.9 → 35.7 | 10.7 → 7.4 | web-cityfirst-lab-11ba06 |
| /events/p06-event-1 | 200 → 200 | 64.5 → 1384.0 | 16.6 → 9.5 | web-pdp-cityfirst-11ba06 |
| /events/p06-show-1 | 200 → 200 | 978.9 → 91.3 | 11.7 → 8.5 | web-pdp-cityfirst-11ba06 |
| /kontserty | 200 → 200 | 23.1 → 29.4 | 5.5 → 7.2 | web-cityfirst-lab-11ba06 |
| /kontserty/moscow | 200 → 200 | 29.1 → 31.3 | 6.6 → 5.8 | web-cityfirst-lab-11ba06 |
| /moscow | 200 → 200 | 268.9 → 191.3 | 11.6 → 9.9 | web-cityfirst-lab-11ba06 |
| /moscow/events | 200 → 200 | 678.0 → 158.6 | 94.9 → 64.4 | web-cityfirst-lab-11ba06 |
| /moscow/events/concerts | 404 → 404 | 155.8 → 29.3 | 22.2 → 18.1 | web-final-f7ebe36d |
| /moscow/places | 200 → 200 | 27.3 → 57.0 | 18.1 → 24.7 | web-cityfirst-lab-11ba06 |
| /moscow/places/museums | 200 → 200 | 229.0 → 24.9 | 25.5 → 18.6 | web-final-f7ebe36d |
| /my-day | 200 → 200 | 37.0 → 16.1 | 7.0 → 7.4 | web-cityfirst-lab-11ba06 |
| /my-day?city=moskva | 200 → 200 | 67.5 → 8.8 | 10.1 → 5.4 | web-final-f7ebe36d |
| /api/public/places?city=moskva&mode=my-day&limit=500 | 200 → 200 | 46.9 → 16.5 | 11.2 → 8.8 | web-final-f7ebe36d |
| /places | 200 → 200 | 81.4 → 169.0 | 20.6 → 17.8 | web-cityfirst-lab-11ba06 |
| /places/c/moscow | 308 → 308 | 3.1 → 5.7 | 2.6 → 3.0 | web-cityfirst-lab-11ba06 |
| /venues/moscow-cityfirst-lab-museum | 200 → 200 | 325.9 → 141.9 | 10.7 → 7.6 | web-pdp-cityfirst-11ba06 |
| /podborki | 200 → 200 | 226.3 → 50.5 | 34.7 → 20.2 | web-collections-trace-11ba06 |
| /podborki/na-vyhodnye | 200 → 200 | 70.6 → 27.8 | 39.3 → 27.1 | web-collections-trace-11ba06 |
| /podborki/na-vyhodnye/moscow | 200 → 200 | 30.5 → 23.8 | 24.1 → 22.7 | web-collections-trace-11ba06 |
| /novyj-god | 200 → 200 | 85.2 → 26.8 | 17.4 → 7.1 | web-prepared-new-year-home-lab |
| /novyj-god/moscow | 200 → 200 | 66.3 → 27.8 | 20.8 → 7.2 | web-prepared-new-year-home-lab |
| /novyj-god/kazan | 200 → 200 | 57.9 → 31.0 | 13.5 → 6.4 | web-prepared-new-year-home-lab |
| /novyj-god/saint-petersburg | 200 → 200 | 39.8 → 27.3 | 16.3 → 6.4 | web-prepared-new-year-home-lab |
| /robots.txt | 200 → 200 | 25.4 → 23.8 | 6.6 → 5.1 | web-cityfirst-lab-11ba06 |
| /search?q=concert | 200 → 200 | 35.4 → 31.3 | 9.1 → 6.0 | web-cityfirst-lab-11ba06 |
| /sitemap.xml | 200 → 200 | 17.7 → 15.2 | 6.2 → 9.2 | web-cityfirst-lab-11ba06 |

Хвост: Event PDP p06-event-1 1384 мс на первом запросе расширенной матрицы, 9.5 мс повторно; повтор при обратном порядке: 22.0 мс, 11.7 мс повторно. Неустойчивый cold tail, не доказательство устранения. Global Places 169/380 мс первые запросы в двух процедурах; проверить на настоящем каталоге и Linux staging.

## Положительный Новый год и SEO
Повтор штатной локальной подготовленной проекции из ранее сохранённой native API выборки: 414 исходных рядов, 106 областей. Same-input JSON parity PASS, отказ повреждённого SHA PASS. Прогон WEB с включённым review flag и свежим pin: build 61.0 с, 12/12 HTTP 200 и index, follow; canonical сохранён. В базовом пустом наборе noindex ожидаем, положительная выдача 4 URL индексируема. Флаг review-only, ещё не штатная доставка.

| URL | Первый, мс | Повторный, мс | SEO |
|---|---:|---:|---|
| /novyj-god | 78.8 | 14.0 | index, follow |
| /novyj-god/moscow | 44.8 | 12.5 | index, follow |
| /novyj-god/saint-petersburg | 37.4 | 16.2 | index, follow |
| /novyj-god/kazan | 32.6 | 9.6 | index, follow |

Same-input projection P50, ms:
- all: 80.8 → 3.7 (488 выдач, n=20).
- moscow: 95.5 → 3.8 (119 выдач, n=20).
- saint-petersburg: 107.4 → 3.8 (188 выдач, n=20).
- kazan: 79.7 → 2.7 (8 выдач, n=20).

## Требуется от Astra (не повторять пройденное вслепую)
1. Проверить чистый кандидат и точный final SHA; audit source diff vs public cc3 review, а не исправлять десятки грязных legacy файлов. Положительный staging на реальных Linux/данных и контроль rollback приложения на той же расширенной БД остаются обязательными: по исходникам 65/65 старых миграций совпали, 6 additive; нужна действительная schema-only копия и _prisma_migrations ledger, затем old → new → old. Не менять production engine одновременно с выпуском.
2. Реальный SPB→MSK producer→transfer→admit→publish→revalidate, достаточная freshness, late/duplicate, rollback и durable receipt; metadata-only reader и подготовленные тематические проекции review-only до реального admission. Отдельно полная P0.10 отзыв/ошибка доставки и #226 остатки.
3. Коммерческие CTA и допустимая единая авторитетная медиа-проекция: сохранять Event/Place identity, widget, physical slot, equal-price ordering, sold-out/revocation. Не возвращать непроверенные widget/media из сырого DTO. Панель/покупочный переход и LK с настоящей пользовательской тестовой учёткой; текущий HTTP LK только unauth shell.
4. Проверить на настоящем каталогe URL/canonical/redirect/noindex и семейную миграцию слотов, холодные хвосты PDP/Places. Не считать synthetic 404 или noindex показателем production. Проверить штатное архивное обслуживание рерайтов и native resumable import: no production rewrite publication claimed. Сохранить PASS/HOLD и анализ actual diff без повторного сбора всей БД.
5. Отдельно прогнать полный Linux Node26 runtime и production-like PostgreSQL19 isolated copy (не выкатывать engine); проверка зависимостей именно в release artifact, build-only risk и реальные права AUTH. Prisma8 отдельный план, не blind major upgrade. Регрессии на финальном SHA, один release artifact и проверенный rollback.

## Хеши исходных QA receipts (локальные архивы, не данные production)
- old exact: 5737d47f46457ebb56df4d3681bab2f123f332f2b059b803f85ba9d206ad0f7f
- new exact: 5bbc6ea70bc5d5bed33c77c2da212381e9b601936bf77d4ef7a4e47775ea6f6e
- expanded: 24f8cc28bf33774173b4cfea995b04f79478789119db855aac76b29febb7a724
- PDP repeat: ff8a53c1c361021813c74f06ee0d14d6df49f03819b2e7d99fd271a30ddd3ca7
- positive SEO: 346d8e22d8da5892b6508e6e172bf1bc6815cceaa8fbbef8b2b429e5f4b3a8db
- AUTH browser: 486d269bb933bfe0a49270cbb1cc0c76d4531c2bdf9bff05e402c77c4eb3c168
- new-year projection: b655f9ce55e63b4cca50f94af25749631b1111d93ee6e0f75e3427d0baf760f1
