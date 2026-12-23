import pg from 'pg';
import { PrismaClient, PrismaPg } from '@daibilet/db';

export interface PublicEventDbLimits {
  /** Max connections in the dedicated EventPage pool. */
  poolMax: number;
  /** Finite bound for acquiring a pooled connection. */
  connectTimeoutMs: number;
  /** Server-side statement_timeout for EventPage SQL (per statement). */
  statementTimeoutMs: number;
  /** Server-side lock_timeout for EventPage SQL. */
  lockTimeoutMs: number;
  idleTimeoutMs: number;
  idleInTransactionTimeoutMs: number;
}

export interface PublicEventDbClient {
  prisma: PrismaClient;
  pool: pg.Pool;
  limits: PublicEventDbLimits;
  close: () => Promise<void>;
}

export interface PublicEventDbMetrics extends PublicEventDbLimits {
  totalCount: number;
  idleCount: number;
  waitingCount: number;
}

function parseBoundedInt(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = String(env[name] ?? '').trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export const DEFAULT_EVENT_DB_POOL_MAX = 6;
export const DEFAULT_EVENT_DB_CONNECT_TIMEOUT_MS = 5_000;
export const DEFAULT_EVENT_DB_STATEMENT_TIMEOUT_MS = 20_000;
export const DEFAULT_EVENT_DB_LOCK_TIMEOUT_MS = 3_000;
export const DEFAULT_EVENT_DB_IDLE_TIMEOUT_MS = 10_000;
export const DEFAULT_EVENT_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS = 15_000;

export function resolvePublicEventDbLimits(
  env: NodeJS.ProcessEnv = process.env,
): PublicEventDbLimits {
  return {
    poolMax: parseBoundedInt(env, 'DAIBILET_EVENT_DB_POOL_MAX', DEFAULT_EVENT_DB_POOL_MAX, 1, 32),
    connectTimeoutMs: parseBoundedInt(
      env,
      'DAIBILET_EVENT_DB_CONNECT_TIMEOUT_MS',
      DEFAULT_EVENT_DB_CONNECT_TIMEOUT_MS,
      50,
      60_000,
    ),
    statementTimeoutMs: parseBoundedInt(
      env,
      'DAIBILET_EVENT_DB_STATEMENT_TIMEOUT_MS',
      DEFAULT_EVENT_DB_STATEMENT_TIMEOUT_MS,
      50,
      300_000,
    ),
    lockTimeoutMs: parseBoundedInt(
      env,
      'DAIBILET_EVENT_DB_LOCK_TIMEOUT_MS',
      DEFAULT_EVENT_DB_LOCK_TIMEOUT_MS,
      10,
      60_000,
    ),
    idleTimeoutMs: parseBoundedInt(
      env,
      'DAIBILET_EVENT_DB_IDLE_TIMEOUT_MS',
      DEFAULT_EVENT_DB_IDLE_TIMEOUT_MS,
      100,
      600_000,
    ),
    idleInTransactionTimeoutMs: parseBoundedInt(
      env,
      'DAIBILET_EVENT_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS',
      DEFAULT_EVENT_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
      100,
      600_000,
    ),
  };
}

/**
 * Dedicated bounded PostgreSQL path for EventPage detail/schedule reads.
 * Timeouts are scoped to these pool connections only (never applied to the
 * shared application pool or globally in PostgreSQL).
 */
export function createPublicEventDbClient(options: {
  connectionString?: string;
  limits?: Partial<PublicEventDbLimits>;
} = {}): PublicEventDbClient {
  const limits: PublicEventDbLimits = {
    ...resolvePublicEventDbLimits(),
    ...(options.limits || {}),
  };
  const pool = new pg.Pool({
    connectionString: options.connectionString || process.env.DATABASE_URL,
    max: limits.poolMax,
    connectionTimeoutMillis: limits.connectTimeoutMs,
    idleTimeoutMillis: limits.idleTimeoutMs,
    statement_timeout: limits.statementTimeoutMs,
    lock_timeout: limits.lockTimeoutMs,
    idle_in_transaction_session_timeout: limits.idleInTransactionTimeoutMs,
    application_name: 'daibilet-event-page',
    keepAlive: true,
    allowExitOnIdle: true,
  });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  return {
    prisma,
    pool,
    limits,
    close: async () => {
      await prisma.$disconnect();
      await pool.end();
    },
  };
}

type GlobalWithEventDb = typeof globalThis & {
  __daibiletPublicEventDb?: PublicEventDbClient | undefined;
};

const globalForEventDb = globalThis as GlobalWithEventDb;

function getSharedPublicEventDb(): PublicEventDbClient {
  if (!globalForEventDb.__daibiletPublicEventDb) {
    globalForEventDb.__daibiletPublicEventDb = createPublicEventDbClient();
  }
  return globalForEventDb.__daibiletPublicEventDb;
}

export const publicEventPrisma = getSharedPublicEventDb().prisma;

export function getPublicEventDbMetrics(): PublicEventDbMetrics {
  const db = getSharedPublicEventDb();
  return {
    ...db.limits,
    totalCount: db.pool.totalCount,
    idleCount: db.pool.idleCount,
    waitingCount: db.pool.waitingCount,
  };
}

export async function closePublicEventDb(): Promise<void> {
  const db = globalForEventDb.__daibiletPublicEventDb;
  if (!db) return;
  globalForEventDb.__daibiletPublicEventDb = undefined;
  await db.close();
}
