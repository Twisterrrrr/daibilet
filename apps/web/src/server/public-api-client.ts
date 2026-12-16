import '@/lib/env';
import { PublicApiTemporaryError } from './public-api-temporary-error';

const DEFAULT_TIMEOUT_MS = Number(process.env.DAIBILET_PUBLIC_API_TIMEOUT_MS || 3_000);

export type PublicApiSearchParams =
  | URLSearchParams
  | Record<string, string | number | boolean | string[] | null | undefined>;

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
  return /^\/api\/public\/(?:events(?:\/[^/]+)?|catalog\/sitemap-count\/v1|venues(?:\/(?:event-counts|map-tip|[^/]+))?|cities\/[^/]+|destinations|articles(?:\/[^/]+)?|landings\/[^/]+|landings-catalog|search(?:\/results)?)$/.test(path);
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
    /** Build-only retries (default 3 in production build, 0 at runtime). */
    retries?: number;
    retryDelayMs?: number;
    /**
     * When set, use `next.revalidate` instead of `cache: 'no-store'`.
     * Required for fetches inside `unstable_cache` on ISR pages: a bare no-store
     * fetch during static generation + later `notFound()` → HTTP 500
     * (digest DYNAMIC_SERVER_USAGE / app-static-to-dynamic-error).
     */
    revalidateSeconds?: number;
    /** Keep a distinct transient status for callers with an HTTP adapter. */
    classifyTemporaryError?: boolean;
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
    try {
      if (attempt > 0) {
        console.warn(`[public-api] retry ${attempt}/${retries} ${apiPath}`);
      }
      const response = await fetch(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'daibilet-web-ssr',
        },
        ...(revalidateSeconds != null
          ? { next: { revalidate: revalidateSeconds } }
          : { cache: 'no-store' as const }),
        signal: AbortSignal.timeout(timeoutMs),
      }).catch((error: unknown) => {
        if (!isProductionBuildPhase() && options.classifyTemporaryError &&
            (isTimeoutError(error) || isUnavailableError(error))) throw new PublicApiTemporaryError(error);
        throw error;
      });

      if (options.notFoundAsNull && response.status === 404) return null as T;
      if (!response.ok) {
        const error = new Error(`Public API ${apiPath} failed: HTTP ${response.status}`);
        if (options.classifyTemporaryError && [502, 503, 504].includes(response.status)) {
          throw new PublicApiTemporaryError(error);
        }
        throw error;
      }

      const payload = (await response.json()) as T;
      // Legacy handlers sometimes replied 200 + JSON null for misses.
      if (options.notFoundAsNull && (payload == null || payload === undefined)) {
        return null as T;
      }
      return payload;
    } catch (error) {
      lastError = error;
      if (isTimeoutError(error) && attempt < retries) {
        await sleep(retryDelayMs * 2 ** attempt);
        continue;
      }
      // Connection refused will not heal on retry during CI without API/tunnel.
      break;
    }
  }

  // Match top-event-slugs: do not abort the whole Next build when API is down in CI.
  if (isProductionBuildPhase() && isUnavailableError(lastError) && options.notFoundAsNull) {
    console.warn(`[public-api] unavailable during SSG, soft-null ${apiPath}:`, lastError);
    return null as T;
  }

  throw lastError;
}
