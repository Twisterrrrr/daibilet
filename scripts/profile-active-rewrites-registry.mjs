#!/usr/bin/env node
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { getProductQueries, CLOSED_SESSION_STATES } from './build-active-rewrites-register.mjs';

const databaseUrl = process.env.EVENT_MAP_DATABASE_URL;
if (!databaseUrl) throw new Error('Set EVENT_MAP_DATABASE_URL to the production read-only tunnel');
const { Pool } = createRequire(new URL('../packages/db/package.json', import.meta.url))('pg');
const pool = new Pool({ connectionString: databaseUrl, max: 1, application_name: 'daibilet-editorial-registry-profile-readonly' });
const querySet = getProductQueries();

function summarizePlan(plan) {
  const nodes = [];
  function visit(node) {
    nodes.push({ nodeType: node['Node Type'], relation: node['Relation Name'] ?? null, index: node['Index Name'] ?? null,
      actualRows: node['Actual Rows'] ?? null, loops: node['Actual Loops'] ?? null, actualMs: node['Actual Total Time'] ?? null,
      sharedHitBlocks: node['Shared Hit Blocks'] ?? null, sharedReadBlocks: node['Shared Read Blocks'] ?? null });
    for (const child of node.Plans ?? []) visit(child);
  }
  visit(plan.Plan);
  return { planningMs: plan['Planning Time'], executionMs: plan['Execution Time'], planningBuffers: plan['Planning Buffers'] ?? null,
    rootRows: plan.Plan['Actual Rows'], rootMs: plan.Plan['Actual Total Time'], sharedReadBlocks: plan.Plan['Shared Read Blocks'],
    usedIndexes: [...new Set(nodes.map((node) => node.index).filter(Boolean))], slowNodes: nodes.filter((node) => (node.actualMs || 0) >= 250).slice(0, 15) };
}

async function profileOne(client, name, sql, params = []) {
  const started = performance.now();
  const result = await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`, params);
  const clientElapsedMs = Math.round((performance.now() - started) * 100) / 100;
  return { name, clientElapsedMs, plan: summarizePlan(result.rows[0]['QUERY PLAN'][0]) };
}

try {
  const client = await pool.connect();
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const identity = (await client.query(`SELECT current_database() AS database, now() AS checked_at,
      current_setting('transaction_read_only') AS read_only, current_setting('server_version') AS server_version`)).rows[0];
    if (identity.database !== 'daibilet' || identity.read_only !== 'on') throw new Error('Read-only production identity check failed');
    await client.query("SET LOCAL statement_timeout = '25000ms'");
    const plans = [];
    for (const [name, sql, params] of [
      ['pages', querySet.pages, [CLOSED_SESSION_STATES]],
      ['syncs', querySet.syncs, []],
      ['unlinked', querySet.unlinked, [CLOSED_SESSION_STATES]],
    ]) {
      try { plans.push(await profileOne(client, name, sql, params)); }
      catch (error) { plans.push({ name, timedOutOrFailed: true, message: String(error.message).slice(0, 300) }); }
    }
    let actualPages = null;
    try {
      const started = performance.now();
      const result = await client.query(querySet.pages, [CLOSED_SESSION_STATES]);
      actualPages = { rows: result.rowCount, clientElapsedMs: Math.round((performance.now() - started) * 100) / 100 };
    } catch (error) { actualPages = { timedOutOrFailed: true, message: String(error.message).slice(0, 300) }; }
    const indexes = await client.query(`SELECT tablename, indexname, indexdef FROM pg_indexes
      WHERE schemaname='public' AND tablename IN ('EventPage','EventPageEvent','EventPageRoute','Event','EventSession','EventOffer','EventOverride')
        AND indexname IN ('EventPage_tourGroupId_idx','EventPageEvent_eventId_key','EventPageEvent_eventPageId_role_idx',
          'EventPageRoute_eventPageId_kind_idx','EventSession_eventId_isActive_startsAt_idx','EventSession_eventId_startsAt_idx',
          'EventOffer_eventId_active_priceRub_idx','EventOverride_eventId_key','EventOverride_mergeGroupKey_idx')
      ORDER BY tablename,indexname`);
    await client.query('COMMIT');
    console.log(JSON.stringify({ identity: { ...identity, read_only: identity.read_only }, statementTimeoutMs: 25000,
      roundTrips: { fullRegistry: 3, batchExport: 4, perRowQueries: 0 }, plans, actualPages, indexes: indexes.rows }, null, 2));
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
} finally { await pool.end(); }
