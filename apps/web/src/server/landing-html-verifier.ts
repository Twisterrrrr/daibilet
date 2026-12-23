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
 * QA 2026-12-23 rules:
 *  - a TTL memo is a stale window: verdicts are revalidated with `ETag` /
 *    `Last-Modified` instead, and a 304 reuses the stored verdict only because
 *    the server proved the document did not change;
 *  - a truncated document (stream ended before `</h1>`/`</html>`) is
 *    `unavailable`, never a silent `noindex`;
 *  - `X-Robots-Tag` is a page decision only on a 200 answer: a 503 with that
 *    header stays `unavailable`;
 *  - `unavailable` keeps the chunk closed instead of silently dropping URLs,
 *    and the global in-flight budget covers the queue wait too, so a slow pass
 *    cannot outlive the call deadline.
 */

export type LandingHtmlRead = {
  html: string;
  /** Stream ended (or hit the cap) before a usable head + H1 prefix. */
  truncated: boolean;
};

export type LandingHtmlVerifyOptions = {
  /** Public origin, e.g. `https://daibilet.ru`. */
  origin: string;
  paths: readonly string[];
  fetchImpl?: typeof fetch;
  concurrency?: number;
  timeoutMs?: number;
  /** Wall-clock budget for the whole verification call (all paths). */
  deadlineMs?: number;
  now?: () => number;
  /** Test seam: read a bounded HTML head + H1 shell from the response. */
  readHtml?: (response: Response) => Promise<LandingHtmlRead>;
};

const DEFAULT_CONCURRENCY = 8;
const DEFAULT_TIMEOUT_MS = 15_000;
/** Whole-call budget: a sitemap chunk must answer instead of hanging. */
const DEFAULT_DEADLINE_MS = 25_000;
/** Head + H1 shell is a small prefix of the document. */
const MAX_HTML_CHARS = 262_144;

const UNAVAILABLE_VERDICT: LandingHtmlVerdict = {
  status: 'unavailable',
  robots: '',
  canonicalPath: null,
  reason: 'unavailable',
};

export function clearLandingHtmlVerificationCache(): void {
  verifiedCache.clear();
}

// ---------------------------------------------------------------------------
// Global in-flight budget (shared by every sitemap chunk)
// ---------------------------------------------------------------------------

/**
 * `landings`, `landings-v2` and `static` are requested in parallel by crawlers,
 * so a per-call limit alone still multiplied the load (QA 2026-12-22: three
 * parallel chunks produced 24 concurrent GETs with a per-call limit of 8).
 */
const MAX_CONCURRENT_VERIFY_REQUESTS = 8;
let verifyInFlight = 0;
const verifyWaiters: Array<() => void> = [];

/** Test seam: observe the global limiter state. */
export function getLandingVerificationInFlight(): number {
  return verifyInFlight;
}

function releaseVerificationSlot(): void {
  verifyInFlight -= 1;
  const next = verifyWaiters.shift();
  if (next) next();
}

/**
 * Queue for a slot without outliving the deadline: the wait itself races the
 * remaining budget, and the budget is re-checked after the slot is granted
 * (QA 2026-12-23: a queued request could start after the deadline had passed).
 */
async function acquireVerificationSlot(deadlineAt: number, now: () => number): Promise<boolean> {
  while (verifyInFlight >= MAX_CONCURRENT_VERIFY_REQUESTS) {
    const remaining = deadlineAt - now();
    if (remaining <= 0) return false;
    let wake!: () => void;
    const slotPromise = new Promise<'slot'>((resolve) => {
      wake = () => resolve('slot');
      verifyWaiters.push(wake);
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), remaining);
    });
    const outcome = await Promise.race([slotPromise, timeoutPromise]);
    if (timer) clearTimeout(timer);
    if (outcome === 'timeout') {
      const index = verifyWaiters.indexOf(wake);
      if (index >= 0) verifyWaiters.splice(index, 1);
      return false;
    }
    if (now() >= deadlineAt) return false;
  }
  if (verifyInFlight >= MAX_CONCURRENT_VERIFY_REQUESTS) return false;
  verifyInFlight += 1;
  return true;
}

// ---------------------------------------------------------------------------
// Conditional revalidation cache (no TTL window)
// ---------------------------------------------------------------------------

type CachedLandingVerdict = {
  verdict: LandingHtmlVerdict;
  etag: string | null;
  lastModified: string | null;
};

const verifiedCache = new Map<string, CachedLandingVerdict>();

function readHeader(response: Response, name: string): string {
  const headers = (response as { headers?: { get?: (key: string) => string | null } }).headers;
  if (!headers || typeof headers.get !== 'function') return '';
  return String(headers.get(name) || '');
}

const NOINDEX_ROBOTS_VALUE = /(^|[\s,])(noindex|none)([\s,]|$)/i;

/** A usable prefix has the closed head (robots/canonical) and the H1 shell. */
function hasUsablePrefix(html: string): boolean {
  return /<\/head>/i.test(html) && /<\/h1>/i.test(html);
}

async function readHtmlPrefix(response: Response): Promise<LandingHtmlRead> {
  const body = (response as { body?: ReadableStream<Uint8Array> | null }).body;
  if (body && typeof (body as ReadableStream<Uint8Array>).getReader === 'function') {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let html = '';
    let ended = false;
    try {
      while (html.length < MAX_HTML_CHARS) {
        const { value, done } = await reader.read();
        if (done) {
          ended = true;
          break;
        }
        html += decoder.decode(value, { stream: true });
        if (hasUsablePrefix(html)) break;
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        // The body may already be closed.
      }
    }
    const sufficient = hasUsablePrefix(html) || /<\/html>/i.test(html);
    return {
      html: html.slice(0, MAX_HTML_CHARS),
      // The stream ended (or hit the cap) without a complete document: a cut-off
      // response must not be judged as a robots decision.
      truncated: !sufficient && (ended || html.length >= MAX_HTML_CHARS),
    };
  }
  const text = String((await response.text()) || '');
  const sufficient = hasUsablePrefix(text) || /<\/html>/i.test(text);
  return { html: text.slice(0, MAX_HTML_CHARS), truncated: !sufficient };
}

function nonOkVerdict(status: number): LandingHtmlVerdict {
  if (status >= 300 && status < 400) {
    return { status: 'noindex', robots: '', canonicalPath: null, reason: `redirect-${status}` };
  }
  if (status === 404 || status === 410) {
    return { status: 'noindex', robots: '', canonicalPath: null, reason: `http-${status}` };
  }
  return { ...UNAVAILABLE_VERDICT, reason: `http-${status}` };
}

function okVerdict(path: string, html: string, origin: string, xRobotsTag: string): LandingHtmlVerdict {
  // QA 2026-12-22: an `X-Robots-Tag: noindex` header on a served page is as
  // binding as the meta robots tag.
  if (NOINDEX_ROBOTS_VALUE.test(xRobotsTag)) {
    return { status: 'noindex', robots: xRobotsTag, canonicalPath: null, reason: 'x-robots-noindex' };
  }
  return decideLandingHtmlIndexability({ path, origin, html });
}

async function verifyOne(
  path: string,
  options: LandingHtmlVerifyOptions & { origin: string; timeoutMs: number; deadlineAt: number; now: () => number },
): Promise<LandingHtmlVerdict> {
  const fetchImpl = options.fetchImpl || fetch;
  const readHtml = options.readHtml || readHtmlPrefix;
  const origin = options.origin;
  const url = `${origin.replace(/\/$/, '')}${path}`;
  const key = `${origin}${path}`;
  const cached = verifiedCache.get(key);

  const acquired = await acquireVerificationSlot(options.deadlineAt, options.now);
  if (!acquired) return { ...UNAVAILABLE_VERDICT, reason: 'deadline' };

  try {
    const remainingMs = options.deadlineAt - options.now();
    if (remainingMs <= 0) return { ...UNAVAILABLE_VERDICT, reason: 'deadline' };
    const requestTimeoutMs = Math.max(500, Math.min(options.timeoutMs, remainingMs));

    const headers: Record<string, string> = {
      accept: 'text/html',
      'user-agent': 'daibilet-sitemap-verify/1.0',
      'cache-control': 'no-cache',
    };
    if (cached?.etag) headers['if-none-match'] = cached.etag;
    if (cached?.lastModified) headers['if-modified-since'] = cached.lastModified;

    const response = await fetchImpl(url, {
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(requestTimeoutMs),
    });

    // Conditional revalidation: 304 proves the document did not change, so the
    // stored verdict is current — there is no time window to go stale.
    if (response.status === 304 && cached) return cached.verdict;

    const etag = readHeader(response, 'etag') || null;
    const lastModified = readHeader(response, 'last-modified') || null;

    let verdict: LandingHtmlVerdict;
    if (response.status === 200) {
      const { html, truncated } = await readHtml(response);
      verdict = truncated
        ? { ...UNAVAILABLE_VERDICT, reason: 'truncated-html' }
        : okVerdict(path, html, origin, readHeader(response, 'x-robots-tag'));
    } else {
      // `X-Robots-Tag` on a non-200 answer is not a page decision: a 503 with
      // that header must stay unavailable, not become a silent noindex.
      verdict = nonOkVerdict(response.status);
    }

    if (verdict.status === 'unavailable') {
      // Keep the previous validators for the next conditional revalidation.
    } else if (etag || lastModified) {
      verifiedCache.set(key, { verdict, etag, lastModified });
    } else {
      // Without validators a cached verdict could hide a later flip: always
      // verify from scratch.
      verifiedCache.delete(key);
    }
    return verdict;
  } catch (error) {
    const message = error instanceof Error ? error.name || error.message : String(error);
    return { ...UNAVAILABLE_VERDICT, reason: `fetch-error:${message}` };
  } finally {
    releaseVerificationSlot();
  }
}

export async function verifyLandingHtml(
  options: LandingHtmlVerifyOptions,
): Promise<Map<string, LandingHtmlVerdict>> {
  const now = options.now || (() => Date.now());
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? DEFAULT_CONCURRENCY));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const deadlineMs = Math.max(1_000, options.deadlineMs ?? DEFAULT_DEADLINE_MS);
  const origin = options.origin;
  const deadlineAt = now() + deadlineMs;
  const uniquePaths = [...new Set(options.paths.map((path) => String(path || '').trim()).filter(Boolean))];
  const results = new Map<string, LandingHtmlVerdict>();

  let cursor = 0;
  const worker = async () => {
    while (cursor < uniquePaths.length) {
      if (now() >= deadlineAt) return;
      const path = uniquePaths[cursor++];
      results.set(path, await verifyOne(path, { ...options, origin, timeoutMs, deadlineAt, now }));
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, uniquePaths.length || 1) }, () => worker()));

  // Every requested path must carry a verdict: paths skipped after the deadline
  // are `unavailable`, so the chunk fails closed instead of emitting a partial
  // map that silently drops URLs.
  for (const path of uniquePaths) {
    if (!results.has(path)) results.set(path, { ...UNAVAILABLE_VERDICT, reason: 'deadline' });
  }
  return results;
}

