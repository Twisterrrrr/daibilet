import '@/lib/env';
import { randomUUID } from 'node:crypto';
import { InvalidPublicReadError } from './public-read-validation';

const DEFAULT_TIMEOUT_MS = Number(process.env.DAIBILET_PUBLIC_API_TIMEOUT_MS || 3_000);

export type PublicApiSearchParams =
  | URLSearchParams
  | Record<string, string | number | boolean | string[] | null | undefined>;

export type SsrApiTrace = {
  requestId: string;
  route: 'places-city' | 'venue-detail' | 'destinations';
};

export function createSsrApiTrace(route: SsrApiTrace['route']): SsrApiTrace {
  return { requestId: randomUUID(), route };
}

export function resolvePublicApiBase(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv =
    env.DAIBILET_PUBLIC_API_INTERNAL_URL ||
    env.DAIBILET_API_INTERNAL_URL ||
    env.DAIBILET_API_URL ||
    '';
  return (fromEnv.trim() || 'http://127.0.0.1:4000').replace(/\/$/, '');
}

/**
 * Catalog reads may use a different backend from other public API calls.
 * Staging can read the live catalog while keeping orders and writes on its own
 * isolated API/database. Paths are deliberately allowlisted below.
 */
export function isPublicCatalogApiPath(apiPath: string): boolean {
  const path = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  return /^\/api\/public\/(?:events(?:\/[^/]+)?|venues(?:\/(?:event-counts|map-tip|[^/]+))?|cities\/[^/]+|destinations|articles(?:\/[^/]+)?|landings\/[^/]+|landings-catalog|search(?:\/results)?)$/.test(path);
}

export function resolvePublicApiBaseForPath(
  apiPath: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const catalogBase = env.DAIBILET_PUBLIC_CATALOG_API_INTERNAL_URL?.trim();
  if (catalogBase && isPublicCatalogApiPath(apiPath)) {
    return catalogBase.replace(/\/$/, '');
  }
  return resolvePublicApiBase(env);
}

export function toPublicApiSearchParams(input?: PublicApiSearchParams | null): URLSearchParams {
  if (!input) return new URLSearchParams();
  if (input instanceof URLSearchParams) return new URLSearchParams(input);

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) {
    if (value == null || value === '') continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item) params.append(key, item);
      }
      continue;
    }
    params.set(key, String(value));
  }
  return params;
}

export function buildPublicApiUrl(
  apiPath: string,
  searchParams?: PublicApiSearchParams | null,
): string {
  const path = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  if (!path.startsWith('/api/public/') && path !== '/api/health') {
    throw new Error(`Public API path must start with /api/public/: ${path}`);
  }

  const isCatalogRead = Boolean(
    process.env.DAIBILET_PUBLIC_CATALOG_API_INTERNAL_URL?.trim() && isPublicCatalogApiPath(path),
  );
  const url = new URL(`${resolvePublicApiBaseForPath(path)}${path}`);
  const params = toPublicApiSearchParams(searchParams);
  // A staging request must not invalidate caches on the production API.
  if (isCatalogRead) params.delete('refresh');
  for (const [key, value] of params.entries()) url.searchParams.append(key, value);
  return url.toString();
}

/** AbortSignal.timeout / DOMException TimeoutError (code 23) / AbortError. */
export function isTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { name?: string; code?: number | string; message?: string };
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
  if (err.code === 23 || err.code === 'TIMEOUT_ERR') return true;
  const msg = String(err.message || '').toLowerCase();
  return msg.includes('timeout') || msg.includes('aborted due to timeout');
}

/** ECONNREFUSED / ENOTFOUND / fetch failed - typical CI runner without local API. */
export function isUnavailableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as {
    name?: string;
    code?: number | string;
    message?: string;
    cause?: { code?: number | string; message?: string };
  };
  const code = String(err.code || err.cause?.code || '').toUpperCase();
  if (
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'ECONNRESET' ||
    code === 'EAI_AGAIN' ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    code === 'UND_ERR_SOCKET'
  ) {
    return true;
  }
  const msg = `${err.message || ''} ${err.cause?.message || ''}`.toLowerCase();
  return (
    msg.includes('fetch failed') ||
    msg.includes('econnrefused') ||
    msg.includes('enotfound') ||
    msg.includes('other side closed') ||
    msg.includes('socket hang up')
  );
}

export function isProductionBuildPhase(): boolean {
  return process.env.NEXT_PHASE === 'phase-production-build';
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchPublicApiJson<T>(
  apiPath: string,
  options: {
    searchParams?: PublicApiSearchParams | null;
    timeoutMs?: number;
    notFoundAsNull?: boolean;
    /** A strict typed read uses only an actual HTTP 404 for null/miss. */
    parse?: (payload: unknown) => T;
    /** Build-only retries (default 3 in production build, 0 at runtime). */
    retries?: number;
    retryDelayMs?: number;
    /** Request-scoped SSR diagnostics. Logs omit query strings and response bodies. */
    ssrTrace?: SsrApiTrace;
    /**
     * When set, use `next.revalidate` instead of `cache: 'no-store'`.
     * Required for fetches inside `unstable_cache` on ISR pages: a bare no-store
     * fetch during static generation + later `notFound()` → HTTP 500
     * (digest DYNAMIC_SERVER_USAGE / app-static-to-dynamic-error).
     */
    revalidateSeconds?: number;
  } = {},
): Promise<T> {
  const timeoutMs = Math.max(250, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const retries = options.retries ?? (isProductionBuildPhase() ? 3 : 0);
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? 500);
  const url = buildPublicApiUrl(apiPath, options.searchParams);
  const revalidateSeconds =
    typeof options.revalidateSeconds === 'number' && options.revalidateSeconds >= 0
      ? options.revalidateSeconds
      : null;

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const startedAt = performance.now();
    let httpStatus: number | null = null;
    try {
      if (attempt > 0) {
        const pathOnly = apiPath.split('?')[0];
        const endpoint = apiPath.startsWith('/') ? pathOnly : `/${pathOnly}`;
        console.warn(`[public-api] retry ${attempt}/${retries} ${endpoint}`);
      }
      const response = await fetch(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'daibilet-web-ssr',
          ...(options.ssrTrace && (revalidateSeconds === null || revalidateSeconds === 0)
            ? { 'X-Request-ID': options.ssrTrace.requestId } : {}),
        },
        ...(revalidateSeconds != null
          ? { next: { revalidate: revalidateSeconds } }
          : { cache: 'no-store' as const }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      httpStatus = response.status;

      if (options.notFoundAsNull && response.status === 404) {
        logSsrApiAttempt(options.ssrTrace, apiPath, attempt, retries, startedAt, httpStatus, 'not_found');
        return null as T;
      }
      if (!response.ok) {
        throw new Error(`Public API ${apiPath} failed: HTTP ${response.status}`);
      }

      let raw: unknown;
      try {
        raw = await response.json();
      } catch (error) {
        if (options.parse && error instanceof SyntaxError) throw new InvalidPublicReadError('malformed_payload');
        throw error;
      }
      const payload = options.parse ? options.parse(raw) : raw as T;
      logSsrApiAttempt(options.ssrTrace, apiPath, attempt, retries, startedAt, httpStatus, 'ok');
      // Legacy handlers sometimes replied 200 + JSON null for misses.
      if (options.notFoundAsNull && (payload == null || payload === undefined)) {
        return null as T;
      }
      return payload;
    } catch (error) {
      lastError = error;
      const retryScheduled = isTimeoutError(error) && attempt < retries;
      logSsrApiAttempt(
        options.ssrTrace,
        apiPath,
        attempt,
        retries,
        startedAt,
        httpStatus,
        error instanceof InvalidPublicReadError ? error.reason :
          isTimeoutError(error) ? 'timeout' : httpStatus != null ? 'http_error' : 'network_error',
        retryScheduled,
      );
      if (retryScheduled) {
        await sleep(retryDelayMs * 2 ** attempt);
        continue;
      }
      // Connection refused will not heal on retry during CI without API/tunnel.
      break;
    }
  }

  // Match top-event-slugs: do not abort the whole Next build when API is down in CI.
  if (isProductionBuildPhase() && isUnavailableError(lastError) && options.notFoundAsNull && !options.parse) {
    console.warn(`[public-api] unavailable during SSG, soft-null ${apiPath}:`, lastError);
    return null as T;
  }

  throw lastError;
}

function logSsrApiAttempt(
  trace: SsrApiTrace | undefined,
  apiPath: string,
  attempt: number,
  retries: number,
  startedAt: number,
  httpStatus: number | null,
  outcome: 'ok' | 'not_found' | 'timeout' | 'http_error' | 'network_error' | 'malformed_payload' | 'unexpected_empty_payload',
  retryScheduled = false,
): void {
  if (!trace) return;
  const event = {
    event: 'ssr_public_api',
    requestId: trace.requestId,
    route: trace.route,
    endpoint: apiPath.startsWith('/') ? apiPath.split('?')[0] : `/${apiPath.split('?')[0]}`,
    attempt: attempt + 1,
    maxAttempts: retries + 1,
    durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
    httpStatus,
    outcome,
    retryScheduled,
    cacheOutcome: 'next_data_loader_invoked',
  };
  const line = JSON.stringify(event);
  if (outcome === 'ok' || outcome === 'not_found') console.info(line);
  else console.warn(line);
}
