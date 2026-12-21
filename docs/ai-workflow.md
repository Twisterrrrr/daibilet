# AI-разработка: связка Astra 6.3 (оркестратор) + Qwen4 Balanced (локальный исполнитель)

Статус: рабочий черновик для локальной разработки на ноуте + Git.
Обязательные правила проекта - в `AGENTS.md` и `.cursorrules`, они главнее этого файла.

## Роли

| Роль | Кто | Что делает | Чего не делает |
|---|---|---|---|
| Оркестратор / техлид | GPT-6.3 Astra (облако) | разведка, план, `.ai/tasks/<id>.md`, ревью диффа, RCA инцидентов, commit message | не правит файлы напрямую, не деплоит, не пушит в `main` |
| Исполнитель | Qwen4-35B-A3B Balanced (локально, `thinking on`) | правки строго по `.ai/tasks/<id>.md`, запуск гейтов, отчёт | не меняет план, не расширяет скоуп, не трогает секреты/прод/финансы |
| Владелец | человек | approve плана (30 секунд), секреты, prod DB, деплой, merge в `feat/next-monorepo` | - |
| Судья | `scripts/ai-gates.sh` + CI | зелёные гейты = «сделано» | ничего не «доверяет на слово» |

## Цикл задачи

1. Взять задачу из `docs/Tasktracker.md` или инцидент.
2. `git worktree add ../wt/<id> -b task/<id>-<slug>` - изолированная копия (основной worktree не трогаем).
3. Astra: разведка, затем пишет `.ai/tasks/<id>.md` по `TEMPLATE.md` (цель, скоуп, non-goals, DoD-команды, запреты).
4. Владелец: approve плана. Для задач с `packages/db`, `packages/contracts`, финансами, деплоем, секретами - обязательное ревью.
5. Qwen4: исполняет шаги, гоняет `bash scripts/ai-gates.sh --fast`, затем полный `bash scripts/ai-gates.sh`. Максимум 3 итерации.
6. Astra: ревью `git diff` и лога гейтов, затем `APPROVE` или нумерованный `CHANGES_REQUESTED`.
7. Qwen4 (если есть замечания) применяет, гейты снова. После 2 круга провалов - эскалация: Astra перепланирует или даёт точечный патч-спек.
8. Владелец: commit + push в `task/<id>-...` (или агент пушит в эту ветку, НЕ в `main`), затем merge в `feat/next-monorepo`.
9. Деплой - только владелец через CI **Deploy MSK web** (пачкой / по запросу). Агенты деплой не запускают.

## Границы доступа

**В облако Astra можно:** AGENTS.md, docs, код `apps/web`, `apps/backend`, скрипты, обезличенные логи.
**Только локально (Qwen4) или владельцу:** `.env*`, секреты, YooKassa, finance-контур `.159`, prod DB, любые приватные выгрузки.
**Только владелец:** `main`, прод-БД, секреты, `packages/db`, `packages/contracts` (отдельным коммитом на ревью), деплой.

## Гейты (один вход - `scripts/ai-gates.sh`)

```bash
bash scripts/ai-gates.sh --fast    # db:generate + backend:typecheck + web:typecheck
bash scripts/ai-gates.sh           # + backend:test:ts + web:test:ci
bash scripts/ai-gates.sh --build   # + web:build (нужна локальная БД: pnpm db:up && pnpm db:deploy)
```

Известные особенности локального окружения:
- `pnpm db:generate` требует `DATABASE_URL` (скрипт подставляет фиктивный URL; к БД не подключается).
- `public-venue-detail-gate.test.ts` требует локальный Postgres `:5437`. `ai-gates.sh` сам проверяет порт: если БД недоступна, печатает `WARN` и запускает `backend:test:ts` без этого файла; для полного паритета с CI - `pnpm db:up && pnpm db:deploy`.

## Коммиты

- Только релевантные файлы, без `tmp-*`, `.deploy-tmp/`, секретов.
- Сообщение по конвенции: `fix(web): ...`, `feat(backend): ...`, `docs: ...`, `test(...): ...`.
- `git push` без `--force` (force-push запрещён на всех ветках).
- Docs-only - commit + push без деплоя.
