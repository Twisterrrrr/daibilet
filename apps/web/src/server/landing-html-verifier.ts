import {
  decideLandingHtmlIndexability,
  hasNoIndexDirective,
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
 *    `Last-Modified` instead, and a 304 reuses the stored verdict only when the
 *    304 itself is a trusted revalidation (not stale / no-cache);
 *  - a 304 from a stale or `no-cache`/`no-store` representation is NOT proof of
 *    indexable HTML: the verifier re-reads the document without conditionals
 *    and fails closed (`unavailable`) if it cannot obtain a 200 body;
 *  - a truncated document (stream ended before `</h1>`/`</html>`) is
 *    `unavailable`, never a silent `noindex`;
 *  - `X-Robots-Tag` (including `googlebot:` directives) is a page decision only
 *    on a 200 answer: a 503 with that header stays `unavailable`;
 *  - `unavailable` keeps the chunk closed instead of silently dropping URLs,
 *    removes the cached verdict (a failed revalidation never falls back to an
 *    old `indexable`), and the deadline has no floor/extension: the whole call
 *    and every request are bounded by the remaining budget.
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
  /**
   * Test seam: read a bounded HTML head + H1 shell from the response. The
   * optional context carries the body deadline so a slow body is bounded by
   * the same budget as the headers.
   */
  readHtml?: (
    response: Response,
    context?: { deadlineAt?: number; now?: () => number },
  ) => Promise<LandingHtmlRead>;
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

/**
 * A response served from a stale cache or marked no-cache/no-store cannot be
 * used to prove the current representation is unchanged: a 304 for such a
 * response may describe a generation that is no longer the indexable HTML.
 */
function isStaleOrNoCacheResponse(response: Response): boolean {
  const cacheControl = readHeader(response, 'cache-control').toLowerCase();
  if (/(?:^|[\s,])(no-cache|no-store)(?=$|[\s,])/.test(cacheControl)) return true;
  if (/stale/i.test(cacheControl)) return true;
  if (/max-age\s*=\s*0(?=$|[\s,])/.test(cacheControl)) return true;
  const nextCache = readHeader(response, 'x-nextjs-cache').toLowerCase();
  if (nextCache.includes('stale')) return true;
  const vercelCache = readHeader(response, 'x-vercel-cache').toLowerCase();
  if (vercelCache.includes('stale')) return true;
  const cfCache = readHeader(response, 'cf-cache-status').toLowerCase();
  if (cfCache.includes('stale') || cfCache.includes('expired')) return true;
  const ageRaw = readHeader(response, 'age').trim();
  if (ageRaw && Number.isFinite(Number(ageRaw)) && Number(ageRaw) > 0) return true;
  const cacheStatus = readHeader(response, 'cache-status').toLowerCase();
  if (cacheStatus.includes('stale') || cacheStatus.includes('no-cache')) return true;
  const warning = readHeader(response, 'warning').toLowerCase();
  if (warning.includes('stale') || /(?:^|\W)110(?:\W|$)/.test(warning)) return true;
  return false;
}

/** A usable prefix has the closed head (robots/canonical) and the H1 shell. */
function hasUsablePrefix(html: string): boolean {
  return /<\/head>/i.test(html) && /<\/h1>/i.test(html);
}

class VerificationDeadlineError extends Error {
  constructor() {
    super('verification deadline exceeded');
    this.name = 'DeadlineError';
  }
}

/** Race one body operation against the remaining budget (no floor, no wait). */
async function raceBodyDeadline<T>(
  promise: Promise<T>,
  deadlineAt: number | undefined,
  now: () => number,
): Promise<T> {
  if (deadlineAt == null) return promise;
  const remaining = deadlineAt - now();
  if (remaining <= 0) throw new VerificationDeadlineError();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new VerificationDeadlineError()), remaining);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * QA 2026-12-24: cancelling the body reader can itself hang (the server keeps
 * the stream open), so an unbounded `await reader.cancel()` in `finally` pushed
 * a 25 ms budget to ~180 ms. The cancel is bounded by the same deadline and
 * falls back to a background cancel when the budget is already spent.
 */
async function cancelReaderWithinDeadline(
  reader: { cancel: () => Promise<unknown> },
  deadlineAt: number | undefined,
  now: () => number,
): Promise<void> {
  const cancel = Promise.resolve()
    .then(() => reader.cancel())
    .then(
      () => undefined,
      () => undefined,
    );
  if (deadlineAt == null) {
    await cancel;
    return;
  }
  const remaining = deadlineAt - now();
  if (remaining <= 0) {
    void cancel;
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, remaining);
  });
  try {
    await Promise.race([cancel, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * QA 2026-12-24: the truncation flag must be computed on the same prefix the
 * robots/H1 decision sees. Judging the whole document marked a >262144-char
 * page with `<h1>` beyond the cap as «sufficient», sliced it, and the verdict
 * read the missing H1 as `noindex/missing-h1`.
 */
function buildHtmlRead(fullHtml: string, ended: boolean): LandingHtmlRead {
  const prefix = fullHtml.slice(0, MAX_HTML_CHARS);
  const complete = hasUsablePrefix(prefix) || /<\/html>/i.test(prefix);
  return {
    html: prefix,
    // QA 2026-12-24: exactly MAX_HTML_CHARS is already at the cap — the stream
    // stopped there without `</html>`, so it is truncation, not «the document
    // has no H1».
    truncated: !complete && (ended || fullHtml.length >= MAX_HTML_CHARS),
  };
}

async function readHtmlPrefix(
  response: Response,
  context: { deadlineAt?: number; now?: () => number } = {},
): Promise<LandingHtmlRead> {
  const deadlineAt = context.deadlineAt;
  const now = context.now || (() => Date.now());
  const body = (response as { body?: ReadableStream<Uint8Array> | null }).body;
  if (body && typeof (body as ReadableStream<Uint8Array>).getReader === 'function') {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let html = '';
    let ended = false;
    try {
      while (html.length < MAX_HTML_CHARS) {
        // QA 2026-12-23: the shared deadline covers the body read, not only the
        // headers. A slow body must be cancelled at the deadline instead of
        // being awaited to completion.
        const { value, done } = await raceBodyDeadline(reader.read(), deadlineAt, now);
        if (done) {
          ended = true;
          break;
        }
        html += decoder.decode(value, { stream: true });
        if (hasUsablePrefix(html)) break;
      }
    } finally {
      // Never let the cleanup outlive the budget (see cancelReaderWithinDeadline).
      await cancelReaderWithinDeadline(reader, deadlineAt, now);
    }
    return buildHtmlRead(html, ended);
  }
  const text = String((await raceBodyDeadline(response.text(), deadlineAt, now)) || '');
  return buildHtmlRead(text, true);
}

function nonOkVerdict(status: number): LandingHtmlVerdict {
  // 304 without a usable cached 200 proof is not a redirect and not a page
  // decision: the representation could not be read.
  if (status === 304) {
    return { ...UNAVAILABLE_VERDICT, reason: 'http-304' };
  }
  if (status >= 300 && status < 400) {
    return { status: 'noindex', robots: '', canonicalPath: null, reason: `redirect-${status}` };
  }
  if (status === 404 || status === 410) {
    return { status: 'noindex', robots: '', canonicalPath: null, reason: `http-${status}` };
  }
  return { ...UNAVAILABLE_VERDICT, reason: `http-${status}` };
}

function okVerdict(path: string, html: string, origin: string, xRobotsTag: string): LandingHtmlVerdict {
  // QA 2026-12-22: an `X-Robots-Tag: noindex` (including `googlebot: noindex`)
  // header on a served page is as binding as the meta robots tag.
  if (hasNoIndexDirective(xRobotsTag)) {
    return { status: 'noindex', robots: xRobotsTag, canonicalPath: null, reason: 'x-robots-noindex' };
  }
  return decideLandingHtmlIndexability({ path, origin, html });
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), Math.max(0, timeoutMs));
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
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
  const deadlinePassed = () => options.now() >= options.deadlineAt;
  const unavailable = (reason: string): LandingHtmlVerdict => {
    // Any unproven result discards the previous state: a later 304 must not
    // resurrect an older `indexable` verdict.
    verifiedCache.delete(key);
    return { ...UNAVAILABLE_VERDICT, reason };
  };

  const acquired = await acquireVerificationSlot(options.deadlineAt, options.now);
  if (!acquired) return unavailable('deadline');
  if (deadlinePassed()) {
    releaseVerificationSlot();
    return unavailable('deadline');
  }

  try {
    const request = async (conditional: boolean): Promise<Response | null> => {
      const remainingMs = options.deadlineAt - options.now();
      if (remainingMs <= 0) return null;
      // No artificial floor: the request must not outlive the shared deadline.
      const requestTimeoutMs = Math.min(options.timeoutMs, remainingMs);
      const headers: Record<string, string> = {
        accept: 'text/html',
        'user-agent': 'daibilet-sitemap-verify/1.0',
        'cache-control': 'no-cache',
      };
      if (conditional && cached?.etag) headers['if-none-match'] = cached.etag;
      if (conditional && cached?.lastModified) headers['if-modified-since'] = cached.lastModified;
      return fetchWithTimeout(
        fetchImpl,
        url,
        { headers, redirect: 'manual' },
        requestTimeoutMs,
      );
    };

    let response = await request(true);
    if (!response) return unavailable('deadline');
    if (deadlinePassed()) return unavailable('deadline');

    if (response.status === 304) {
      // QA 2026-12-23: a 304 answer may itself carry fresh robots directives.
      // Every directive counts: a `noindex`/`none` (including
      // `googlebot: noindex`) on the 304 is authoritative and must never be
      // overridden by the stored `indexable` verdict.
      const robots304 = readHeader(response, 'x-robots-tag');
      if (hasNoIndexDirective(robots304)) {
        verifiedCache.delete(key);
        return { status: 'noindex', robots: robots304, canonicalPath: null, reason: 'x-robots-noindex' };
      }
      const echoedEtag = readHeader(response, 'etag');
      const echoedLastModified = readHeader(response, 'last-modified');
      const validatorsMatch =
        (!cached?.etag || !echoedEtag || echoedEtag === cached.etag) &&
        (!cached?.lastModified || !echoedLastModified || echoedLastModified === cached.lastModified);
      // An ambiguous 304 does not prove indexability: any robots header on the
      // 304, a validator that does not echo ours, a stale/no-cache response or
      // a missing stored proof all force an unconditional re-read.
      const trusted304 =
        Boolean(cached) &&
        !robots304 &&
        validatorsMatch &&
        !isStaleOrNoCacheResponse(response);
      if (trusted304 && cached) {
        // The server proved the stored representation did not change and the
        // 304 itself is not from a stale/no-cache cache.
        return cached.verdict;
      }
      // A 304 from a stale/no-cache representation (or with no stored state
      // to prove) is never enough: read the document without conditionals.
      const fresh = await request(false);
      if (!fresh) return unavailable('deadline');
      if (deadlinePassed()) return unavailable('deadline');
      if (fresh.status === 304) {
        return unavailable('unproven-304');
      }
      response = fresh;
    }

    const etag = readHeader(response, 'etag') || null;
    const lastModified = readHeader(response, 'last-modified') || null;

    let verdict: LandingHtmlVerdict;
    if (response.status === 200) {
      // The body read shares the same budget as the headers: a slow body is
      // cancelled at the deadline instead of being awaited (QA 2026-12-23).
      const bodyDeadlineAt = Math.min(options.deadlineAt, options.now() + options.timeoutMs);
      const { html, truncated } = await readHtml(response, { deadlineAt: bodyDeadlineAt, now: options.now });
      if (deadlinePassed()) return unavailable('deadline');
      verdict = truncated
        ? { ...UNAVAILABLE_VERDICT, reason: 'truncated-html' }
        : okVerdict(path, html, origin, readHeader(response, 'x-robots-tag'));
    } else {
      // `X-Robots-Tag` on a non-200 answer is not a page decision: a 503 with
      // that header must stay unavailable, not become a silent noindex.
      verdict = nonOkVerdict(response.status);
    }

    if (deadlinePassed()) return unavailable('deadline');

    if (verdict.status === 'unavailable') {
      // A failed revalidation never falls back to an old `indexable`: the
      // current indexability is unproven, so the stored state is discarded and
      // the next attempt must read a fresh 200 document.
      verifiedCache.delete(key);
    } else if ((etag || lastModified) && !isStaleOrNoCacheResponse(response)) {
      verifiedCache.set(key, { verdict, etag, lastModified });
    } else {
      // Without validators, or from a stale/no-cache representation, a cached
      // verdict could hide a later flip: always verify from scratch.
      verifiedCache.delete(key);
    }
    return verdict;
  } catch (error) {
    if (error instanceof VerificationDeadlineError || deadlinePassed()) return unavailable('deadline');
    // A transport failure is unproven: drop the old state instead of letting a
    // later 304 resurrect an indexable verdict.
    verifiedCache.delete(key);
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
  const deadlineMsRaw = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
  // No floor: a small deadline (e.g. a queued chunk with seconds left) is
  // honoured exactly, never extended to a minimum.
  const deadlineMs = Number.isFinite(deadlineMsRaw) ? Math.max(0, deadlineMsRaw) : DEFAULT_DEADLINE_MS;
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

