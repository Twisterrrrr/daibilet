# MEDIA.STUDIO.V1: отчёт по приёмке (2026-12-24)

Основа: PR #229 (ветка `cline/media-open-search-v3-20261224`, HEAD `fcde1b1f3`).
Ветка студии: `cline/media-studio-v1-20261224`. Статус: QA_PENDING, не мержить до
независимой приёмки пилота.

## Что проверено

| Проверка | Результат |
|---|---|
| Запуск `node scripts/media-studio/server.mjs` | сервер на 127.0.0.1:4177, пилот импортирован (50 PDP, 270 кандидатов, 215 ALLOW+PASS) |
| `start-media-studio.bat` | запускает сервер и открывает браузер (timeout 2 c) |
| Приёмка: просмотр, ACCEPTED/REJECTED/HOLD, Hero/Gallery, зум, атрибуция | работает; скриншоты `screenshots/0-acceptance.png`, `screenshots/1-acceptance-decisions.png` |
| Сохранение решений после перезапуска сервера | `accepted=1 rejected=1 held=1 pending=267` до и после рестарта |
| Поиск через V3 (POST /api/search) | задание выполнено: 4 запроса wikidata, 20 кандидатов commons, 0 kept при пороге (без координат), публикаций нет; форма — `screenshots/0-search.png` |
| Пакетная обработка | форма и запуск задания (V3 CLI, `none`/город/PDP/очередь/файл, resume, stop) |
| Экспорт | SOURCES.md (принятый кандидат), decisions.csv/json (197 КБ, ACCEPTED присутствует), QA-пакет ZIP (57 КБ: decisions, SOURCES.md, accepted.json, progress.json, coverage, funnel, manifest) |
| Работа без API-ключей | да: commons/wikidata/pastvu/archive/loc/panoramax/aic/cleveland/wellcome; ключевые провайдеры показываются как «нет ключа» |
| Источники | 61 запись из реестра, переключение сохраняется в `settings.disabledProviders` |
| Автопубликация | отсутствует: ACCEPTED — только действие редактора; V3 останавливается на READY_FOR_QA |

## Скриншоты

- `screenshots/0-acceptance.png` — экран приёмки (Русский музей, READY_FOR_QA/MATCH, сетка кандидатов);
- `screenshots/1-acceptance-decisions.png` — приёмка после демо-решений (ACCEPTED/REJECTED/HOLD);
- `screenshots/0-search.png` — форма поиска;
- `screenshots/0-batch.png` — пакетная обработка;
- `screenshots/0-library.png` — медиатека;
- `screenshots/0-sources.png` — источники;
- `screenshots/0-stats.png` — статистика;
- `screenshots/0-settings.png` — настройки и экспорт.

## Замечания

- Демо-решения (1 ACCEPTED, 1 REJECTED, 1 HOLD для Русского музея) оставлены в
  локальном `var/media-studio/state.json` (вне Git) как пример; их можно изменить в UI.
- Найден и исправлен дефект CSS (`#view-acceptance{display:grid}` перекрывал
  `.view.hidden`), из-за которого вкладки не скрывали экран приёмки.
- Решения из результатов поиска сохраняются в `state.json`, но в экспорт QA-пакета
  входят только решения по пилотным PDP (экспорт строится по пилоту).
