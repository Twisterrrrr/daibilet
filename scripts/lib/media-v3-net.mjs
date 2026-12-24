/**
 * MEDIA.OPEN-SEARCH.V3 network layer: persistent local cache, per-provider
 * limits, exponential backoff, Retry-After handling and a simple circuit
 * breaker. No external services, no keys required.
 *
 * The cache stores raw provider responses as JSON files under a local directory
 * (never committed): var/media-cache/http/<sha1>.json.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function sha1(text) {
  return crypto.createHash('sha1').update(String(text)).digest('hex');
}

/* ------------------------------------------------------------------ */
/* Persistent HTTP cache                                               */
/* ------------------------------------------------------------------ */

export function createHttpCache({ dir, ttlMs = 7 * 24 * 3600 * 1000, now = () => Date.now() } = {}) {
  const base = dir || path.join('var', 'media-cache', 'http');
  const stats = { hits: 0, misses: 0, writes: 0 };
  fs.mkdirSync(base, { recursive: true });

  const fileFor = (url) => path.join(base, `${sha1(url)}.json`);

  return {
    stats,
    get(url) {
      try {
        const raw = fs.readFileSync(fileFor(url), 'utf8');
        const entry = JSON.parse(raw);
        if (entry.url !== url) return null;
        if (now() - entry.fetched_at > ttlMs) {
          stats.misses += 1;
          return null;
        }
        stats.hits += 1;
        return entry;
      } catch {
        stats.misses += 1;
        return null;
      }
    },
    set(url, payload) {
      const entry = { url, fetched_at: now(), ...payload };
      fs.writeFileSync(fileFor(url), JSON.stringify(entry), 'utf8');
      stats.writes += 1;
      return entry;
    },
    flushStats() {
      return { ...stats };
    },
  };
}

/* ------------------------------------------------------------------ */
/* Per-provider rate limiting                                          */
/* ------------------------------------------------------------------ */

/**
 * Create a limiter that enforces maxConcurrent tasks and a minimum gap between
 * request starts for one provider.
 */
export function createLimiter({ maxConcurrent = 2, minIntervalMs = 0, sleep = defaultSleep } = {}) {
  let active = 0;
  let lastStart = 0;
  const queue = [];

  const next = () => {
    if (active >= maxConcurrent || !queue.length) return;
    const job = queue.shift();
    active += 1;
    const wait = Math.max(0, lastStart + minIntervalMs - Date.now());
    lastStart = Date.now() + wait;
    Promise.resolve()
      .then(() => (wait ? sleep(wait) : undefined))
      .then(() => job.fn())
      .then(job.resolve, job.reject)
      .finally(() => {
        active -= 1;
        next();
      });
  };

  return {
    run(fn) {
      return new Promise((resolve, reject) => {
        queue.push({ fn, resolve, reject });
        next();
      });
    },
  };
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ------------------------------------------------------------------ */
/* Retry-After parsing + backoff                                       */
/* ------------------------------------------------------------------ */

/** Parse a Retry-After header (seconds or HTTP date) into milliseconds. */
export function parseRetryAfter(value, nowMs = Date.now()) {
  if (value == null || value === '') return null;
  const asNumber = Number(value);
  if (Number.isFinite(asNumber)) return Math.max(0, asNumber * 1000);
  const date = Date.parse(String(value));
  if (!Number.isNaN(date)) return Math.max(0, date - nowMs);
  return null;
}

/**
 * Fetch JSON with retries. Retries on 429/5xx and network errors, honours
 * Retry-After, and never retries 4xx other than 429.
 */
export async function fetchJsonWithRetry(
  url,
  {
    headers = {},
    timeoutMs = 20000,
    retries = 2,
    baseDelayMs = 800,
    maxRetryAfterMs = 60000,
    fetchImpl = globalThis.fetch,
    sleep = defaultSleep,
    onAttempt = () => {},
    now = () => Date.now(),
  } = {},
) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.status === 429) {
        const requested =
          parseRetryAfter(response.headers.get('retry-after'), now()) ?? baseDelayMs * 2 ** attempt;
        lastError = new Error('HTTP 429 rate limited');
        lastError.status = 429;
        if (requested > maxRetryAfterMs) {
          // Retry-After is longer than the allowed wait (e.g. a daily quota):
          // do not sleep for hours, surface the rate limit instead.
          onAttempt({ attempt, url, status: 429, waitMs: 0, skippedWaitMs: requested });
          break;
        }
        const wait = requested;
        onAttempt({ attempt, url, status: 429, waitMs: wait });
        if (attempt === retries) break;
        await sleep(wait);
        continue;
      }
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status} ${response.statusText}`);
        error.status = response.status;
        if (response.status >= 500 && attempt < retries) {
          const wait = baseDelayMs * 2 ** attempt;
          onAttempt({ attempt, url, status: response.status, waitMs: wait });
          await sleep(wait);
          lastError = error;
          continue;
        }
        throw error;
      }
      const json = await response.json();
      return json;
    } catch (error) {
      const message = error?.message || String(error);
      const isNetwork =
        message === 'fetch failed' ||
        error?.name === 'TimeoutError' ||
        error?.name === 'AbortError';
      if (error?.status && error.status !== 429 && error.status < 500) throw error;
      lastError = error;
      if (!isNetwork && !(error?.status >= 500)) throw error;
      if (attempt >= retries) break;
      const wait = baseDelayMs * 2 ** attempt;
      onAttempt({ attempt, url, error: message, waitMs: wait });
      await sleep(wait);
    }
  }
  throw lastError || new Error('request failed');
}

/* ------------------------------------------------------------------ */
/* Circuit breaker                                                     */
/* ------------------------------------------------------------------ */

/**
 * Disable a provider temporarily after repeated failures. State lives in memory
 * for the run and is reported in the batch report.
 */
export function createBreaker({ failureThreshold = 3, cooldownMs = 10 * 60 * 1000, now = () => Date.now() } = {}) {
  const state = new Map();
  const entry = (name) => {
    if (!state.has(name)) state.set(name, { failures: 0, openUntil: 0, totalFailures: 0 });
    return state.get(name);
  };
  return {
    isOpen(name) {
      const current = entry(name);
      return current.openUntil > now();
    },
    success(name) {
      const current = entry(name);
      current.failures = 0;
      current.openUntil = 0;
    },
    failure(name) {
      const current = entry(name);
      current.failures += 1;
      current.totalFailures += 1;
      if (current.failures >= failureThreshold) {
        current.openUntil = now() + cooldownMs;
      }
      return current.openUntil > now();
    },
    snapshot() {
      return Object.fromEntries(
        [...state.entries()].map(([name, value]) => [name, { ...value }]),
      );
    },
  };
}

/* ------------------------------------------------------------------ */
/* Provider limits (documented, not bypassed)                          */
/* ------------------------------------------------------------------ */

/**
 * Per-provider pacing. These numbers stay on the conservative side of the
 * published limits; nothing here tries to circumvent quotas or captchas.
 */
export const PROVIDER_LIMITS = {
  commons: { maxConcurrent: 2, minIntervalMs: 120 },
  wikidata: { maxConcurrent: 2, minIntervalMs: 120 },
  openverse: { maxConcurrent: 1, minIntervalMs: 1500 },
  flickr: { maxConcurrent: 1, minIntervalMs: 500 },
  pastvu: { maxConcurrent: 1, minIntervalMs: 1000 },
  loc: { maxConcurrent: 1, minIntervalMs: 600 },
  panoramax: { maxConcurrent: 1, minIntervalMs: 500 },
  archive: { maxConcurrent: 1, minIntervalMs: 800 },
  europeana: { maxConcurrent: 1, minIntervalMs: 600 },
  pixabay: { maxConcurrent: 1, minIntervalMs: 600 },
  aic: { maxConcurrent: 1, minIntervalMs: 500 },
  cleveland: { maxConcurrent: 1, minIntervalMs: 500 },
  wellcome: { maxConcurrent: 1, minIntervalMs: 500 },
  met: { maxConcurrent: 1, minIntervalMs: 500 },
  geograph: { maxConcurrent: 1, minIntervalMs: 800 },
};

