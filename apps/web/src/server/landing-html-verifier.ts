import {
  decideLandingHtmlIndexability,
  type LandingHtmlVerdict,
} from '@/lib/landing-html-indexability';

/**
 * Verify landing URLs against the HTML the site currently serves.
 *
 * The sitemap chunks and the pages have independent caches (Next Full Route
 * Cache / ISR for HTML, shared cache for the XML response), so a decision
 * computed from the same data loader can still disagree with the document a
 * crawler receives. One HTTP GET per candidate URL, streaming only as far as
 * the head + H1 shell, gives the real robots/canonical generation cut.
 *
 * Results are memoised briefly so the three landing chunks of one crawl cycle
 * do not multiply requests. `unavailable` (network error, timeout, non-200) is
 * never treated as noindex: the caller fails the chunk closed instead of
 * silently dropping URLs.
 */

export type LandingHtmlVerifyOptions = {
  /** Public origin, e.g. `https://daibilet.ru`. */
  origin: string;
  paths: readonly string[];
  fetchImpl?: typeof fetch;
  concurrency?: number;
  timeoutMs?: number;
  /** Wall-clock budget for the whole verification call (all paths). */
  deadlineMs?: number;
  cacheTtlMs?: number;
  now?: () => number;
  /** Test seam: read a bounded HTML head + H1 shell from the response. */
  readHtml?: (response: Response) => Promise<string>;
};

const DEFAULT_CONCURRENCY = 8;
const DEFAULT_TIMEOUT_MS = 15_000;
/** Whole-call budget: a sitemap chunk must answer instead of hanging. */
const DEFAULT_DEADLINE_MS = 25_000;
const DEFAULT_CACHE_TTL_MS = 300_000;
/** Head + H1 shell is a small prefix of the document. */
const MAX_HTML_CHARS = 262_144;

type CacheEntry = { verdict: LandingHtmlVerdict; expiresAt: number };
const verifiedCache = new Map<string, CacheEntry>();

export function clearLandingHtmlVerificationCache(): void {
  verifiedCache.clear();
}

const UNAVAILABLE_VERDICT: LandingHtmlVerdict = {
  status: 'unavailable',
  robots: '',
  canonicalPath: null,
  reason: 'unavailable',
};

async function readHtmlPrefix(response: Response): Promise<string> {
  const body = (response as { body?: ReadableStream<Uint8Array> | null }).body;
  if (body && typeof (body as ReadableStream<Uint8Array>).getReader === 'function') {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let html = '';
    try {
      while (html.length < MAX_HTML_CHARS) {
        const { value, done } = await reader.read();
        if (done) break;
        html += decoder.decode(value, { stream: true });
        if (/<\/head>/i.test(html) && /<\/h1>/i.test(html)) break;
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        // The body may already be closed.
      }
    }
    return html.slice(0, MAX_HTML_CHARS);
  }
  const text = await response.text();
  return String(text || '').slice(0, MAX_HTML_CHARS);
}

function statusVerdict(response: Response, path: string, html: string, origin: string): LandingHtmlVerdict {
  if (response.status >= 300 && response.status < 400) {
    return { status: 'noindex', robots: '', canonicalPath: null, reason: `redirect-${response.status}` };
  }
  if (response.status === 404 || response.status === 410) {
    return { status: 'noindex', robots: '', canonicalPath: null, reason: `http-${response.status}` };
  }
  if (response.status !== 200) {
    return { ...UNAVAILABLE_VERDICT, reason: `http-${response.status}` };
  }
  return decideLandingHtmlIndexability({ path, origin, html });
}

async function verifyOne(
  path: string,
  options: LandingHtmlVerifyOptions & { origin: string; timeoutMs: number; deadlineAt: number; now: () => number },
): Promise<LandingHtmlVerdict> {
  const fetchImpl = options.fetchImpl || fetch;
  const readHtml = options.readHtml || readHtmlPrefix;
  const url = `${options.origin.replace(/\/$/, '')}${path}`;
  const remainingMs = options.deadlineAt - options.now();
  if (remainingMs <= 0) {
    return { ...UNAVAILABLE_VERDICT, reason: 'deadline' };
  }
  const requestTimeoutMs = Math.max(500, Math.min(options.timeoutMs, remainingMs));
  try {
    const response = await fetchImpl(url, {
      headers: {
        accept: 'text/html',
        'user-agent': 'daibilet-sitemap-verify/1.0',
        'cache-control': 'no-cache',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    if (response.status !== 200) return statusVerdict(response, path, '', options.origin);
    const html = await readHtml(response);
    return statusVerdict(response, path, html, options.origin);
  } catch (error) {
    const message = error instanceof Error ? error.name || error.message : String(error);
    return { ...UNAVAILABLE_VERDICT, reason: `fetch-error:${message}` };
  }
}

export async function verifyLandingHtml(
  options: LandingHtmlVerifyOptions,
): Promise<Map<string, LandingHtmlVerdict>> {
  const now = options.now || (() => Date.now());
  const ttl = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? DEFAULT_CONCURRENCY));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const deadlineMs = Math.max(1_000, options.deadlineMs ?? DEFAULT_DEADLINE_MS);
  const origin = options.origin;
  const deadlineAt = now() + deadlineMs;
  const uniquePaths = [...new Set(options.paths.map((path) => String(path || '').trim()).filter(Boolean))];
  const results = new Map<string, LandingHtmlVerdict>();
  const pending: string[] = [];

  const currentTime = now();
  for (const path of uniquePaths) {
    const key = `${origin}${path}`;
    const cached = verifiedCache.get(key);
    if (cached && cached.expiresAt > currentTime) {
      results.set(path, cached.verdict);
    } else {
      pending.push(path);
    }
  }

  let cursor = 0;
  const worker = async () => {
    while (cursor < pending.length) {
      const path = pending[cursor++];
      const verdict = await verifyOne(path, { ...options, origin, timeoutMs, deadlineAt, now });
      results.set(path, verdict);
      if (verdict.status !== 'unavailable') {
        verifiedCache.set(`${origin}${path}`, { verdict, expiresAt: now() + ttl });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, pending.length || 1) }, () => worker()));
  return results;
}
