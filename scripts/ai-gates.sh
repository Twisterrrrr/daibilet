#!/usr/bin/env bash
# Единая точка входа для гейтов AI-агентов (Astra/Qwen4) и человека.
# Usage: bash scripts/ai-gates.sh [--fast] [--build] [--skip-web]
set -euo pipefail

FAST=0
BUILD=0
SKIP_WEB=0
for arg in "$@"; do
  case "$arg" in
    --fast) FAST=1 ;;
    --build) BUILD=1 ;;
    --skip-web) SKIP_WEB=1 ;;
    *) echo "unknown arg: $arg" >&2; exit 2 ;;
  esac
done

# Prisma CLI требует URL даже для generate; сюда не подключается.
export DATABASE_URL="${DATABASE_URL:-postgresql://daibilet:unused@127.0.0.1:5437/daibilet?schema=public}"

step() { printf '\n=== %s ===\n' "$*"; }

# Локальный Postgres (:5437) нужен части backend-тестов (public-venue-detail-gate).
# CI его поднимает; на ноуте без `pnpm db:up` честно предупреждаем и пропускаем только эти файлы.
db_reachable() {
  node -e 'const s=require("net").connect(5437,"127.0.0.1");s.on("connect",()=>{s.end();process.exit(0)});s.on("error",()=>process.exit(1));setTimeout(()=>process.exit(1),800);' >/dev/null 2>&1
}

step 'db:generate'
pnpm db:generate

step 'backend:typecheck'
pnpm backend:typecheck

if [[ "$SKIP_WEB" != "1" ]]; then
  step 'web:typecheck'
  pnpm --filter @daibilet/web typecheck
fi

if [[ "$FAST" != "1" ]]; then
  if db_reachable; then
    step 'backend:test:ts'
    pnpm backend:test:ts
  else
    echo 'WARN: Postgres 127.0.0.1:5437 недоступен (pnpm db:up) - backend:test:ts без DB-зависимого public-venue-detail-gate.test.ts'
    step 'backend:test:ts (без DB-зависимых тестов)'
    DB_SKIP='src/public-venue-detail-gate.test.ts'
    DB_FILES="$(cd apps/backend && node -e 'const p=require("./package.json");const skip=new Set([process.argv[1]]);const m=(p.scripts["test:ts"].match(/src\/[^ ]+\.test\.[a-z]+/g)||[]);console.log(m.filter((f)=>!skip.has(f)).join(" "))' "$DB_SKIP")"
    (cd apps/backend && npx --yes tsx --test $DB_FILES)
  fi

  if [[ "$SKIP_WEB" != "1" ]]; then
    step 'web:test:ci'
    pnpm web:test:ci
  fi
fi

if [[ "$BUILD" == "1" ]]; then
  step 'web:build (требует локальную БД: pnpm db:up && pnpm db:deploy)'
  pnpm web:build
fi

printf '\nAI gates: OK\n'
