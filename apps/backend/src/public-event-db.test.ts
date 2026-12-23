import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import pg from 'pg';
import { prisma as sharedPrisma } from '@daibilet/db';
import {
  createPublicEventDbClient,
  DEFAULT_EVENT_DB_CONNECT_TIMEOUT_MS,
  DEFAULT_EVENT_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
  DEFAULT_EVENT_DB_IDLE_TIMEOUT_MS,
  DEFAULT_EVENT_DB_LOCK_TIMEOUT_MS,
  DEFAULT_EVENT_DB_POOL_MAX,
  DEFAULT_EVENT_DB_QUERY_TIMEOUT_MS,
  DEFAULT_EVENT_DB_STATEMENT_TIMEOUT_MS,
  resolvePublicEventDbLimits,
} from './public-event-db.js';
import { isTransientPublicEventStoreError } from './public-event-build-errors.js';

after(async () => {
  await sharedPrisma.$disconnect().catch(() => undefined);
});

test('EventPage DB limits are explicit, configurable and clamped', () => {
  assert.deepEqual(resolvePublicEventDbLimits({}), {
    poolMax: DEFAULT_EVENT_DB_POOL_MAX,
    connectTimeoutMs: DEFAULT_EVENT_DB_CONNECT_TIMEOUT_MS,
    statementTimeoutMs: DEFAULT_EVENT_DB_STATEMENT_TIMEOUT_MS,
    queryTimeoutMs: DEFAULT_EVENT_DB_QUERY_TIMEOUT_MS,
    lockTimeoutMs: DEFAULT_EVENT_DB_LOCK_TIMEOUT_MS,
    idleTimeoutMs: DEFAULT_EVENT_DB_IDLE_TIMEOUT_MS,
    idleInTransactionTimeoutMs: DEFAULT_EVENT_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
  });
  assert.deepEqual(resolvePublicEventDbLimits({
    DAIBILET_EVENT_DB_POOL_MAX: '3',
    DAIBILET_EVENT_DB_CONNECT_TIMEOUT_MS: '1200',
    DAIBILET_EVENT_DB_STATEMENT_TIMEOUT_MS: '5000',
    DAIBILET_EVENT_DB_QUERY_TIMEOUT_MS: '700',
    DAIBILET_EVENT_DB_LOCK_TIMEOUT_MS: '900',
    DAIBILET_EVENT_DB_IDLE_TIMEOUT_MS: '4000',
    DAIBILET_EVENT_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: '6000',
  }), {
    poolMax: 3,
    connectTimeoutMs: 1200,
    statementTimeoutMs: 5000,
    queryTimeoutMs: 700,
    lockTimeoutMs: 900,
    idleTimeoutMs: 4000,
    idleInTransactionTimeoutMs: 6000,
  });
  assert.deepEqual(resolvePublicEventDbLimits({
    DAIBILET_EVENT_DB_POOL_MAX: '0',
    DAIBILET_EVENT_DB_CONNECT_TIMEOUT_MS: '1',
    DAIBILET_EVENT_DB_STATEMENT_TIMEOUT_MS: '9999999',
    DAIBILET_EVENT_DB_QUERY_TIMEOUT_MS: '9999999',
    DAIBILET_EVENT_DB_LOCK_TIMEOUT_MS: 'bad',
  }), {
    poolMax: 1,
    connectTimeoutMs: 50,
    statementTimeoutMs: 300_000,
    queryTimeoutMs: 120_000,
    lockTimeoutMs: DEFAULT_EVENT_DB_LOCK_TIMEOUT_MS,
    idleTimeoutMs: DEFAULT_EVENT_DB_IDLE_TIMEOUT_MS,
    idleInTransactionTimeoutMs: DEFAULT_EVENT_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
  });
});

test('dedicated EventPage pool applies local timeouts only to its own connections', async () => {
  const db = createPublicEventDbClient({
    limits: {
      poolMax: 2,
      connectTimeoutMs: 1000,
      statementTimeoutMs: 250,
      lockTimeoutMs: 200,
      idleTimeoutMs: 1000,
      idleInTransactionTimeoutMs: 2000,
    },
  });
  try {
    const [settings] = await db.prisma.$queryRawUnsafe<Array<Record<string, string>>>(
      "SELECT current_setting('statement_timeout') AS statement_timeout, current_setting('lock_timeout') AS lock_timeout, current_setting('idle_in_transaction_session_timeout') AS idle_in_tx, current_setting('application_name') AS application_name",
    );
    assert.equal(settings!.statement_timeout, '250ms');
    assert.equal(settings!.lock_timeout, '200ms');
    assert.equal(settings!.idle_in_tx, '2s');
    assert.equal(settings!.application_name, 'daibilet-event-page');

    const [shared] = await sharedPrisma.$queryRawUnsafe<Array<{ statement_timeout: string; application_name: string }>>(
      "SELECT current_setting('statement_timeout') AS statement_timeout, current_setting('application_name') AS application_name",
    );
    assert.notEqual(shared!.statement_timeout, '250ms');
    assert.notEqual(shared!.application_name, 'daibilet-event-page');
  } finally {
    await db.close();
  }
});

test('statement timeout cancels hanging EventPage SQL and releases the connection', async () => {
  const db = createPublicEventDbClient({
    limits: {
      poolMax: 1,
      connectTimeoutMs: 1000,
      statementTimeoutMs: 200,
      lockTimeoutMs: 5000,
      idleTimeoutMs: 1000,
      idleInTransactionTimeoutMs: 5000,
    },
  });
  try {
    const startedAt = Date.now();
    const error = await db.prisma
      .$queryRawUnsafe('SELECT pg_sleep(3)')
      .then(() => null, (reason: unknown) => reason);
    const elapsed = Date.now() - startedAt;
    assert.ok(error, 'hanging statement must fail by statement_timeout');
    assert.ok(elapsed >= 100 && elapsed < 1500, `statement timeout must cancel finitely (${elapsed}ms)`);
    assert.equal(isTransientPublicEventStoreError(error), true, 'statement_timeout must classify as transient 503');
    assert.match(String((error as { message?: string }).message || error), /statement timeout|57014|query_canceled/i);

    const [ok] = await db.prisma.$queryRawUnsafe<Array<{ ok: number }>>('SELECT 1 AS ok');
    assert.equal(ok!.ok, 1, 'connection must return to the pool after server-side cancellation');
    assert.equal(db.pool.waitingCount, 0);
    assert.ok(db.pool.totalCount <= 1);
  } finally {
    await db.close();
  }
});

test('lock timeout cancels blocked EventPage SQL finitely and releases the connection', async () => {
  const lockTable = `"eventpage_lock_fixture_${process.pid}"`;
  const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
  const db = createPublicEventDbClient({
    limits: {
      poolMax: 1,
      connectTimeoutMs: 1000,
      statementTimeoutMs: 4000,
      lockTimeoutMs: 250,
      idleTimeoutMs: 1000,
      idleInTransactionTimeoutMs: 5000,
    },
  });
  try {
    await holder.connect();
    await holder.query(`CREATE TABLE IF NOT EXISTS ${lockTable} (id int)`);
    await holder.query('BEGIN');
    await holder.query(`LOCK TABLE ${lockTable} IN ACCESS EXCLUSIVE MODE`);

    const startedAt = Date.now();
    const error = await db.prisma
      .$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${lockTable}`)
      .then(() => null, (reason: unknown) => reason);
    const elapsed = Date.now() - startedAt;
    assert.ok(error, 'locked EventPage SQL must fail by lock_timeout');
    assert.ok(elapsed >= 100 && elapsed < 2500, `lock wait must be bounded finitely (${elapsed}ms)`);
    assert.equal(isTransientPublicEventStoreError(error), true, 'lock_timeout must classify as transient 503');
    assert.match(String((error as { message?: string }).message || error), /lock timeout|55P03|lock_not_available/i);

    await holder.query('ROLLBACK');
    const [after] = await db.prisma.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM ${lockTable}`,
    );
    assert.equal(after!.n, 0, 'connection and slot must recover after the lock is released');
    assert.equal(db.pool.waitingCount, 0);
  } finally {
    try { await holder.query('ROLLBACK'); } catch { /* ignore */ }
    await holder.query(`DROP TABLE IF EXISTS ${lockTable}`).catch(() => undefined);
    await holder.end().catch(() => undefined);
    await db.close();
  }
});

test('pool exhaustion bounds connection acquisition and recovers afterwards', async () => {
  const db = createPublicEventDbClient({
    limits: {
      poolMax: 1,
      connectTimeoutMs: 250,
      statementTimeoutMs: 4000,
      lockTimeoutMs: 4000,
      idleTimeoutMs: 1000,
      idleInTransactionTimeoutMs: 5000,
    },
  });
  try {
    const held = await db.pool.connect();
    assert.equal(db.pool.totalCount, 1);
    const startedAt = Date.now();
    const error = await db.prisma
      .$queryRawUnsafe('SELECT 1 AS ok')
      .then(() => null, (reason: unknown) => reason);
    const elapsed = Date.now() - startedAt;
    assert.ok(error, 'query must fail when the single connection is busy');
    assert.ok(elapsed >= 100 && elapsed < 1200, `connection acquisition must be bounded (${elapsed}ms)`);
    assert.equal(isTransientPublicEventStoreError(error), true, 'pool acquire timeout must classify as transient 503');
    assert.match(String((error as { message?: string }).message || error), /timeout exceeded when trying to connect|connection pool|P2024|timeout/i);
    assert.ok(db.pool.totalCount <= 1, 'pool must never exceed its configured max');

    held.release();
    const [after] = await db.prisma.$queryRawUnsafe<Array<{ ok: number }>>('SELECT 1 AS ok');
    assert.equal(after!.ok, 1, 'pool must recover once the busy connection is released');
    assert.equal(db.pool.waitingCount, 0);
  } finally {
    await db.close();
  }
});

test('client-side query deadline bounds a frozen server, destroys the connection and recovers', async () => {
  const db = createPublicEventDbClient({
    limits: {
      poolMax: 1,
      connectTimeoutMs: 1000,
      // Server-side timeouts are deliberately high: only the client-side
      // deadline can settle a query when PostgreSQL never answers.
      statementTimeoutMs: 60_000,
      queryTimeoutMs: 250,
      lockTimeoutMs: 60_000,
      idleTimeoutMs: 1000,
      idleInTransactionTimeoutMs: 60_000,
    },
  });
  try {
    const startedAt = Date.now();
    const error = await db.prisma
      .$queryRawUnsafe('SELECT pg_sleep(30)')
      .then(() => null, (reason: unknown) => reason);
    const elapsed = Date.now() - startedAt;
    assert.ok(error, 'stuck SQL must fail by the client-side deadline');
    assert.ok(elapsed >= 150 && elapsed < 3000, `client-side deadline must be finite (${elapsed}ms)`);
    assert.equal(isTransientPublicEventStoreError(error), true, 'client-side deadline must classify as transient 503');
    assert.match(String((error as { message?: string }).message || error), /eventpage db query timeout/i);

    const removedBy = Date.now() + 2000;
    while (db.pool.totalCount > 0 && Date.now() < removedBy) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const [after] = await db.prisma.$queryRawUnsafe<Array<{ ok: number }>>('SELECT 1 AS ok');
    assert.equal(after!.ok, 1, 'pool must recover after the stuck connection is destroyed');
    assert.equal(db.pool.waitingCount, 0);
    assert.ok(db.pool.totalCount <= 1);
  } finally {
    await db.close();
  }
});

