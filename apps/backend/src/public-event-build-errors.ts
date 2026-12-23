export type PublicEventBuildUnavailableCode =
  | 'event_build_overloaded'
  | 'event_build_timeout'
  | 'event_store_unavailable';

/**
 * Explicit, retryable failure for public EventPage reads. Maps to HTTP 503 with
 * `Retry-After` and `Cache-Control: no-store`; never cached as a payload.
 */
export class PublicEventBuildUnavailableError extends Error {
  readonly statusCode = 503;
  readonly code: PublicEventBuildUnavailableCode;
  readonly retryAfterSeconds: number;

  constructor(
    code: PublicEventBuildUnavailableCode,
    options: { retryAfterSeconds?: number; cause?: unknown } = {},
  ) {
    super(code);
    this.name = 'PublicEventBuildUnavailableError';
    this.code = code;
    this.retryAfterSeconds = options.retryAfterSeconds ?? 1;
    if (options.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

export function isPublicEventBuildUnavailableError(
  error: unknown,
): error is PublicEventBuildUnavailableError {
  return error instanceof PublicEventBuildUnavailableError
    || (
      Boolean(error)
      && typeof error === 'object'
      && (error as { statusCode?: unknown }).statusCode === 503
      && (error as { name?: unknown }).name === 'PublicEventBuildUnavailableError'
    );
}

/** Caller went away while waiting (HTTP abort); nothing should be written. */
export class PublicEventRequestAbortedError extends Error {
  constructor() {
    super('event_request_aborted');
    this.name = 'PublicEventRequestAbortedError';
  }
}

export function isPublicEventRequestAbortedError(
  error: unknown,
): error is PublicEventRequestAbortedError {
  return error instanceof PublicEventRequestAbortedError
    || (
      Boolean(error)
      && typeof error === 'object'
      && (error as { name?: unknown }).name === 'PublicEventRequestAbortedError'
    );
}

const TRANSIENT_PRISMA_CODES = new Set([
  'P1001', // Can't reach database server
  'P1002', // Database server timed out
  'P1008', // Operations timed out
  'P1017', // Server closed the connection
  'P2024', // Timed out fetching a connection from the pool
  'P2028', // Interactive transaction timed out / closed
  '57014', // statement_timeout / query_canceled
  '55P03', // lock_timeout / lock_not_available
  '40001', // serialization failure
  '40P01', // deadlock detected
  '53300', // too many connections
]);

const TRANSIENT_MESSAGE_PATTERNS = [
  /can't reach database server/i,
  /cannot reach database server/i,
  /database system is (?:starting up|shutting down)/i,
  /connection (?:terminated|refused|reset|closed)/i,
  /econnrefused|econnreset|etimedout|epipe|enotfound/i,
  /timed out fetching a new connection/i,
  /timeout exceeded when trying to connect/i,
  /connection pool/i,
  /timeout expired/i,
  /query read timeout/i,
  /canceling statement due to (?:statement|lock) timeout/i,
  /eventpage db query timeout/i,
  /remaining connection slots are reserved/i,
  /too many clients already/i,
  /server closed the connection/i,
];

function collectErrorText(error: unknown, depth = 0): string {
  if (depth > 3 || !error || typeof error !== 'object') return '';
  const record = error as {
    message?: unknown;
    code?: unknown;
    cause?: unknown;
    meta?: { driverAdapterError?: { originalMessage?: unknown; cause?: unknown } };
  };
  const parts = [record.message, record.meta?.driverAdapterError?.originalMessage];
  const recursive = [
    record.meta?.driverAdapterError?.cause,
    record.cause,
  ].map((value) => collectErrorText(value, depth + 1));
  return [...parts, ...recursive].filter((value) => typeof value === 'string').join(' ');
}

/**
 * Conservative classifier for temporary database/connection failures only.
 * Real logic/schema errors (e.g. P2021 missing table) must stay 500.
 */
export function isTransientPublicEventStoreError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  if (isPublicEventBuildUnavailableError(error) || isPublicEventRequestAbortedError(error)) return false;
  const record = error as { code?: unknown; name?: unknown; meta?: { driverAdapterError?: { code?: unknown } } };
  const codes = [record.code, record.meta?.driverAdapterError?.code]
    .filter((value): value is string => typeof value === 'string');
  if (codes.some((code) => TRANSIENT_PRISMA_CODES.has(code))) return true;
  if (record.name === 'PrismaClientInitializationError') return true;
  if (record.name === 'PublicEventDbQueryTimeoutError') return true;
  const text = collectErrorText(error);
  return TRANSIENT_MESSAGE_PATTERNS.some((pattern) => pattern.test(text));
}
