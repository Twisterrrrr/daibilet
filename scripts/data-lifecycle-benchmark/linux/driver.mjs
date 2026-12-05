import fs from 'node:fs';
import pg from 'pg';

const durationMs = Number(process.env.DL_BENCH_DURATION_MS || 300_000);
const updateCount = Number(process.env.DL_BENCH_UPDATE_COUNT || 30);
const apiBase = process.env.DL_BENCH_API_URL || 'http://api:4000';
const rawDir = process.env.DL_BENCH_RAW_DIR || '/raw';
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || !/^postgresql:\/\/dlbench:[^@]+@pg:5432\/daibilet(?:\?|$)/.test(databaseUrl)) {
  throw new Error('DATABASE_URL must target the disposable dlbench@pg:5432/daibilet database');
}
if (!Number.isInteger(durationMs) || durationMs < 300_000 || durationMs > 600_000) {
  throw new Error('DL_BENCH_DURATION_MS must be between 300000 and 600000');
}
if (!Number.isInteger(updateCount) || updateCount < 20 || updateCount > 30) {
  throw new Error('DL_BENCH_UPDATE_COUNT must be between 20 and 30');
}

fs.mkdirSync(rawDir, { recursive: true });
const runId = process.env.DL_BENCH_RUN_ID || 'unspecified';
const out = fs.createWriteStream(`${rawDir}/driver.jsonl`, { flags: 'a' });
const record = (row) => out.write(`${JSON.stringify({ timestampMs: Date.now(), runId, ...row })}\n`);
const paths = [
  '/api/public/events?limit=50&city=%D0%9D%D0%BE%D0%B2%D0%BE%D1%81%D0%B8%D0%B1%D0%B8%D1%80%D1%81%D0%BA',
  '/api/public/events/profile-event-page-0',
  '/api/public/cities/novosibirsk',
  '/api/public/venues/benchmark-venue',
];
const stats = new Map(paths.map((url) => [url.split('?')[0], { requests: 0, ok: 0, errors: 0, statusCounts: {}, latencyMs: [] }]));
const pool = new pg.Pool({ connectionString: databaseUrl, max: 1, statement_timeout: 10_000 });
let nextPath = 0;
let loading = true;
let updatesDone = false;
let profileStartedAt;
let deadline;
let hardDeadline;
let previousBuiltAt = 0;
async function client(clientId) {
  while (loading && Date.now() < hardDeadline && (Date.now() < deadline || !updatesDone)) {
    const url = paths[nextPath++ % paths.length];
    const bucket = stats.get(url.split('?')[0]);
    const started = performance.now();
    try {
      const response = await fetch(apiBase + url, { signal: AbortSignal.timeout(20_000) });
      if (response.ok) await response.arrayBuffer();
      else {
        const body = (await response.text()).slice(0, 400);
        record({ event: 'http_response_error', clientId, url, status: response.status, body });
      }
      bucket.requests++;
      if (response.ok) bucket.ok++; else bucket.errors++;
      bucket.statusCounts[response.status] = (bucket.statusCounts[response.status] || 0) + 1;
      bucket.latencyMs.push(Math.round(performance.now() - started));
    } catch (error) {
      bucket.requests++;
      bucket.errors++;
      bucket.latencyMs.push(Math.round(performance.now() - started));
      record({ event: 'load_error', clientId, url, message: String(error) });
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}
const mutations = [];
for (let i = 0; i < updateCount; i++) {
  const kind = ['EventPage', 'City', 'Venue'][i % 3];
  const isNoop = i % 2 === 0;
  mutations.push({ revision: i + 1, kind, isNoop });
}

for (const url of paths) {
  const response = await fetch(apiBase + url, { signal: AbortSignal.timeout(20_000) });
  await response.arrayBuffer();
  record({ event: 'route_warmup', url, status: response.status, ok: response.ok });
  if (!response.ok) throw new Error(`Route warm-up failed for ${url}: HTTP ${response.status}`);
}
profileStartedAt = Date.now();
deadline = profileStartedAt + durationMs;
hardDeadline = profileStartedAt + 600_000;
record({ event: 'profile_start', durationMs, clients: 8, updateCount });
const clients = Array.from({ length: 8 }, (_, i) => client(i));

async function performMutation(item) {
  if (Date.now() >= hardDeadline) throw new Error('The 10-minute maximum profile duration was reached before all revisions completed.');
  const client = await pool.connect();
  const startedAt = Date.now();
  try {
    await client.query('BEGIN');
    if (item.kind === 'EventPage') {
      await client.query(item.isNoop
        ? 'UPDATE "EventPage" SET title = title WHERE id = $1'
        : 'UPDATE "EventPage" SET title = $2 WHERE id = $1',
      item.isNoop ? ['bench_event_page_1'] : ['bench_event_page_1', `Benchmark EventPage revision ${item.revision}`]);
    } else if (item.kind === 'City') {
      await client.query(item.isNoop
        ? 'UPDATE "City" SET title = title WHERE id = $1'
        : 'UPDATE "City" SET title = $2 WHERE id = $1',
      item.isNoop ? ['bench_city_0001'] : ['bench_city_0001', `Benchmark City revision ${item.revision}`]);
    } else {
      await client.query(item.isNoop
        ? 'UPDATE "Venue" SET title = title WHERE id = $1'
        : 'UPDATE "Venue" SET title = $2 WHERE id = $1',
      item.isNoop ? ['bench_venue_00002'] : ['bench_venue_00002', `Benchmark Venue revision ${item.revision}`]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  const response = await fetch(`${apiBase}/__dlbench/revision?revision=${item.revision}`, {
    signal: AbortSignal.timeout(Math.max(1, Math.min(210_000, hardDeadline - Date.now()))),
  });
  const accepted = await response.json();
  const row = { event: 'entity_revision', ...item, status: response.status, elapsedMs: Date.now() - startedAt, ...accepted };
  record(row);
  if (!response.ok || accepted.ok !== true || accepted.revision !== String(item.revision) || !accepted.builtAt || accepted.builtAt <= previousBuiltAt || !accepted.snapshotVersion || accepted.catalogItemCount < 1) {
    throw new Error(`revision ${item.revision} was not accepted by API: HTTP ${response.status}`);
  }
  previousBuiltAt = accepted.builtAt;
  const verifyClient = await pool.connect();
  try {
    const state = await verifyClient.query('SELECT title FROM "EventPage" WHERE id = $1', ['bench_event_page_1']);
    const currentTitle = state.rows[0]?.title;
    if (item.kind === 'EventPage' && !item.isNoop && currentTitle !== `Benchmark EventPage revision ${item.revision}`) {
      throw new Error(`EventPage revision ${item.revision} was not present in the worker input`);
    }
  } finally { verifyClient.release(); }
  const smoke = await fetch(`${apiBase}/api/public/events?limit=1`, { signal: AbortSignal.timeout(20_000) });
  await smoke.arrayBuffer();
  if (!smoke.ok) throw new Error(`revision ${item.revision} API smoke failed with HTTP ${smoke.status}`);
}

const updateTask = (async () => {
  try {
    for (const item of mutations) await performMutation(item);
    record({ event: 'updates_complete', count: mutations.length });
  } catch (error) {
    loading = false;
    throw error;
  } finally {
    updatesDone = true;
  }
})();
try {
  await Promise.all([Promise.all(clients), updateTask]);
  const summarize = (values, fraction) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * fraction))] || 0;
  const results = [...stats].map(([route, value]) => ({
    route, requests: value.requests, ok: value.ok, errors: value.errors, statusCounts: value.statusCounts,
    p50Ms: summarize(value.latencyMs, 0.5), p95Ms: summarize(value.latencyMs, 0.95),
  }));
  const ok = results.every((result) => result.requests > 0 && result.errors === 0);
  record({ event: 'profile_complete', ok, durationMs, actualElapsedMs: Date.now() - profileStartedAt, results, updates: mutations.length });
  if (!ok) throw new Error('One or more catalog route requests failed or received no traffic.');
} finally {
  loading = false;
  updatesDone = true;
  await pool.end();
  await new Promise((resolve) => out.end(resolve));
}
