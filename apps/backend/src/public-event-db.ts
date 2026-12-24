import pg from 'pg';
import { PrismaClient, PrismaPg } from '@daibilet/db';

export interface PublicEventDbLimits {
  /** Max connections in the dedicated EventPage pool. */
  poolMax: number;
  /** Finite bound for acquiring a pooled connection. */
  connectTimeoutMs: number;
  /** Server-side statement_timeout for EventPage SQL (per statement). */
  statementTimeoutMs: number;
  /**
   * Client-side bound for one EventPage SQL statement. When it fires the
   * connection is destroyed, so the pending query settles and the connection
   * leaves the pool. This is the bound that still works when PostgreSQL is
   * frozen/unresponsive and server-side statement_timeout cannot fire.
   */
  queryTimeoutMs: number;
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

// Sized for the default EventPage build concurrency (8): one build keeps one
// or two connections busy, and the pool still caps total EventPage DB usage.
export const DEFAULT_EVENT_DB_POOL_MAX = 16;
export const DEFAULT_EVENT_DB_CONNECT_TIMEOUT_MS = 5_000;
export const DEFAULT_EVENT_DB_STATEMENT_TIMEOUT_MS = 20_000;
export const DEFAULT_EVENT_DB_QUERY_TIMEOUT_MS = 15_000;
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
    queryTimeoutMs: parseBoundedInt(
      env,
      'DAIBILET_EVENT_DB_QUERY_TIMEOUT_MS',
      DEFAULT_EVENT_DB_QUERY_TIMEOUT_MS,
      50,
      120_000,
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
 * Client-side deadline for one EventPage SQL statement. It is raised only
 * after the connection has been destroyed, so the pending query settles
 * instead of hanging when PostgreSQL is frozen and cannot enforce server-side
 * statement_timeout.
 */
export class PublicEventDbQueryTimeoutError extends Error {
  readonly code = 'EVENTPAGE_QUERY_TIMEOUT';
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`EventPage DB query timeout after ${timeoutMs}ms; connection destroyed`);
    this.name = 'PublicEventDbQueryTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

type EventPagePgClientConfig = pg.ClientConfig & { eventPageQueryTimeoutMs?: number };

/**
 * pg client with a client-side per-statement deadline. On deadline the socket
 * is destroyed: pg then rejects the pending query with
 * `Connection terminated unexpectedly` and the pool drops the connection, so
 * the DB operation really settles and its resources are released even when
 * PostgreSQL never answers.
 */
class EventPagePgClient extends pg.Client {
  private readonly eventPageQueryTimeoutMs: number;

  constructor(config: EventPagePgClientConfig = {}) {
    super(config);
    this.eventPageQueryTimeoutMs = Math.max(0, Number(config.eventPageQueryTimeoutMs) || 0);
  }

  private destroyEventPageConnection(): void {
    const stream = (this as unknown as { connection?: { stream?: { destroy?: () => void } } })
      .connection?.stream;
    if (stream && typeof stream.destroy === 'function') {
      stream.destroy();
      return;
    }
    try {
      (this as unknown as { end: () => void }).end();
    } catch {
      /* already closed */
    }
  }

  // pg's Client.query has a wide overload set; this override only wraps the
  // base implementation with a client-side deadline.
  query(config: any, values?: any, callback?: any): any {
    const timeoutMs = this.eventPageQueryTimeoutMs;
    const runQuery = pg.Client.prototype.query as (...args: any[]) => any;
    if (!timeoutMs) return runQuery.call(this, config, values, callback);

    let cb = callback;
    let vals = values;
    if (typeof vals === 'function') {
      cb = vals;
      vals = undefined;
    }

    if (typeof cb === 'function') {
      const userCallback = cb as (err?: unknown, res?: unknown) => void;
      let finished = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      };
      const failFast = () => {
        if (finished) return;
        finished = true;
        cleanup();
        this.destroyEventPageConnection();
        userCallback(new PublicEventDbQueryTimeoutError(timeoutMs));
      };
      const wrapped = (err?: unknown, res?: unknown) => {
        if (finished) return;
        finished = true;
        cleanup();
        userCallback(err, res);
      };
      timer = setTimeout(failFast, timeoutMs);
      (timer as { unref?: () => void }).unref?.();
      return runQuery.call(this, config, vals, wrapped);
    }

    const result = runQuery.call(this, config, vals);
    if (!result || typeof (result as { then?: unknown }).then !== 'function') return result;
    return new Promise((resolve, reject) => {
      let finished = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      };
      const failFast = () => {
        if (finished) return;
        finished = true;
        cleanup();
        this.destroyEventPageConnection();
        reject(new PublicEventDbQueryTimeoutError(timeoutMs));
      };
      timer = setTimeout(failFast, timeoutMs);
      (timer as { unref?: () => void }).unref?.();
      Promise.resolve(result).then(
        (res) => {
          if (finished) return;
          finished = true;
          cleanup();
          resolve(res);
        },
        (err) => {
          if (finished) return;
          finished = true;
          cleanup();
          reject(err);
        },
      );
    });
  }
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
    Client: EventPagePgClient,
    eventPageQueryTimeoutMs: limits.queryTimeoutMs,
  } as pg.PoolConfig & { eventPageQueryTimeoutMs: number });
  // A destroyed EventPage connection is expected when a deadline fires; the
  // pool must never crash the process with an unhandled 'error' event.
  pool.on('error', () => undefined);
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
