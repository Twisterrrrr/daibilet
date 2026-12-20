#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb } from '../apps/backend/src/db.js';
import { importAdminEventPageEditorialBatch } from '../apps/backend/src/event-pages.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Map(process.argv.slice(2).map((arg) => {
  const [key, ...rest] = arg.replace(/^--/u, '').split('=');
  return [key, rest.length ? rest.join('=') : true];
}));
const input = args.get('input');
if (!input || args.has('help')) {
  console.log('Usage: node scripts/apply-eventpage-editorial-batch.mjs --input=<batch.json> [--apply] [--allow-production]');
  process.exit(args.has('help') ? 0 : 2);
}
const file = path.resolve(root, String(input));
const batch = JSON.parse(fs.readFileSync(file, 'utf8'));
const db = createDb(root);
try {
  const identity = await db.query('SELECT current_database() AS database, current_setting(\'transaction_read_only\') AS read_only');
  const { database } = identity.rows[0];
  const apply = args.has('apply');
  if (apply && database === 'daibilet' && !args.has('allow-production')) {
    throw new Error('Refusing production writes without the explicit --allow-production flag');
  }
  const result = await importAdminEventPageEditorialBatch(db, batch, 'editorial-batch-import', { dryRun: !apply });
  console.log(JSON.stringify({ database, ...result }, null, 2));
} finally {
  await db.close();
}
