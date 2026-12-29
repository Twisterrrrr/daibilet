#!/usr/bin/env node
/**
 * Compact active-rewrite membership export, JSONL.
 * Only page and event identifiers; no content or metadata returned.
 * Runs a read-only cursor and writes each row immediately.
 */
import { existsSync, readFileSync, openSync, writeSync, closeSync, renameSync, unlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbRoot = process.env.DAIBILET_DB_ROOT || rootDir;
const { Pool } = createRequire(path.join(dbRoot, 'packages', 'db', 'package.json'))('pg');

function loadRootEnv(projectRoot) {
  const envPath = path.join(projectRoot, '.env');
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const sep = trimmed.indexOf('=');
    if (sep <= 0) continue;
    const key = trimmed.slice(0, sep).trim();
    const value = trimmed.slice(sep + 1).trim().replace(/^['"]|['"]$/g, '');
    if (key && process.env[key] == null) process.env[key] = value;
  }
}

function cliArgs() {
  const args = {};
  for (const arg of process.argv.slice(2)) {
    const [k, ...p] = arg.replace(/^--/, '').split('=');
    args[k] = p.join('=') || true;
  }
  return args;
}


const SQL = `
SELECT p.id AS "eventPageId", p.slug AS "slug", link."eventId" AS "eventId"
FROM "EventPage" p
JOIN "EventPageEvent" link ON link."eventPageId" = p.id
WHERE p.status = 'READY'
  AND p."publishedAt" IS NOT NULL
  AND p.content -> 'activeEditorialText' ->> 'status' = 'ACTIVE_EDITORIAL_REWRITE'
ORDER BY p.id, link."eventId"
`;

async function main() {
  const args = cliArgs();
  if (typeof args.out !== 'string') throw Error('--out=<new jsonl path> required');
  const out = path.resolve(args.out);
  if (existsSync(out)) throw Error('Output already exists; choose a new path.');
  const temporary = out + '.partial.' + process.pid;
  loadRootEnv(dbRoot);
  const url = process.env.EVENT_MAP_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) throw Error('Configured DB connection is missing.');
  const pool = new Pool({ connectionString: url, max: 1 });
  let client, fd, tx = false, rows = 0, pages = 0, previousPage = null, previousEvent = null;
  try {
    client = await pool.connect();
    await client.query('BEGIN READ ONLY');
    tx = true;
    await client.query("SET LOCAL statement_timeout = '10s'");
    await client.query("SET LOCAL lock_timeout = '1s'");
    await client.query("SET LOCAL idle_in_transaction_session_timeout = '15s'");
    await client.query(`DECLARE compact_rewrite_cursor NO SCROLL CURSOR FOR ${SQL}`);
    fd = openSync(temporary, 'wx', 0o600);
    for (;;) {
      const result = await client.query('FETCH FORWARD 30 FROM compact_rewrite_cursor');
      if (!result.rows.length) break;
      for (const row of result.rows) {
        const { eventPageId, slug, eventId } = row;
        for (const value of [eventPageId, slug, eventId]) {
          if (typeof value !== 'string' || !value.length || value.length > 512) throw Error('Invalid identity row');
        }
        if (eventPageId !== previousPage) { pages++; previousPage = eventPageId; previousEvent = null; }
        if (eventId === previousEvent) throw Error('Duplicate page/event pair');
        previousEvent = eventId;
        const line = JSON.stringify({eventPageId, slug, eventId}) + '\n';
        const bytes = writeSync(fd, line, null, 'utf8');
        if (bytes !== Buffer.byteLength(line, 'utf8')) throw Error('Incomplete write');
        rows++;
      }
    }
    await client.query('CLOSE compact_rewrite_cursor');
    await client.query('COMMIT');
    tx = false;
    closeSync(fd); fd = undefined;
    if (existsSync(out)) throw Error('Output appeared during export.');
    renameSync(temporary, out);
    process.stdout.write(JSON.stringify({out, rows, pages}) + '\n');
  } finally {
    try { if (tx) await client.query('ROLLBACK'); }
    finally {
      if (client) client.release();
      await pool.end();
      if (fd !== undefined) closeSync(fd);
      if (existsSync(temporary)) unlinkSync(temporary);
    }
  }
}
main().catch(error => { console.error('Export failed:', error.message); process.exitCode = 1; });
