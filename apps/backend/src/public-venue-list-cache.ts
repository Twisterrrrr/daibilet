import { PublicReadCacheBusyError } from './public-read-cache-busy.js';

const PUBLIC_VENUE_CACHE_MS = 5 * 60_000;
const DEFAULT_STALE_MS = 30 * 60_000;
const MAX_ENTRIES = 32;
const MAX_ACTIVE = 8;
const MAX_KEY_LENGTH = 512;
const MAX_CACHED_ROWS = 500;

// All keys consumed by buildPublicVenuesCatalog. Keep its first-value semantics;
// do not lowercase cursors or normalize exact-valued switches (geoScope, phase, ...).
const CACHE_PARAMS = [
  'city', 'counts', 'cursor', 'exactPlacesCity', 'family', 'geoScope', 'hasEvents', 'has_events',
  'limit', 'logistics', 'mode', 'page', 'phase', 'q', 'scale', 'shell', 'sort',
  'subtype', 'type',
];
const FOLDED = new Set(['city', 'family', 'hasEvents', 'has_events', 'logistics',
  'mode', 'q', 'scale', 'sort', 'subtype', 'type']);

export function publicVenueListCacheKey(params: URLSearchParams): string {
  const key = new URLSearchParams();
  for (const name of CACHE_PARAMS) {
    const value = params.get(name);
    if (value === null) continue;
    key.set(name, FOLDED.has(name) ? value.trim().toLowerCase()
      : name === 'cursor' ? value.trim() : value);
  }
  return key.toString();
}

export function createPublicVenueListCache<T>(
  load: (params: URLSearchParams, forceRefresh: boolean) => Promise<T>,
  rowCount: (payload: T) => number,
) {
  const raw = Number(process.env.PUBLIC_VENUE_LIST_STALE_MS || DEFAULT_STALE_MS);
  const staleMs = Number.isFinite(raw)
    ? Math.max(0, Math.min(DEFAULT_STALE_MS, raw))
    : DEFAULT_STALE_MS;
  const entries = new Map<string, { expiresAt: number; staleUntil: number; payload: T }>();
  const pending = new Map<string, { force: boolean; job: Promise<T> }>();
  let generation = 0;
  let active = 0;
  const busy = () => new PublicReadCacheBusyError('public_places_busy');

  function prune(now: number) {
    for (const [key, value] of entries) {
      if (value.staleUntil <= now) entries.delete(key);
    }
  }

  function schedule(key: string, params: URLSearchParams, force: boolean): Promise<T> {
    const current = pending.get(key);
    if (current && (!force || current.force)) return current.job;
    if (active >= MAX_ACTIVE) return Promise.reject(busy());

    const started = generation;
    const input = new URLSearchParams(params);
    active += 1;
    if (force) entries.delete(key);
    const job = Promise.resolve().then(() => load(input, force))
      .then((payload) => {
        // An invalidated or superseded build cannot replace the newer payload.
        if (started !== generation || pending.get(key)?.job !== job) throw busy();
        if (key.length <= MAX_KEY_LENGTH && rowCount(payload) <= MAX_CACHED_ROWS) {
          const builtAt = Date.now();
          entries.delete(key);
          entries.set(key, {
            payload,
            expiresAt: builtAt + Math.min(PUBLIC_VENUE_CACHE_MS, staleMs),
            staleUntil: builtAt + staleMs,
          });
          if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
        }
        return payload;
      }).finally(() => {
        active -= 1; // Clear does not cancel a live query or refund its slot.
        if (pending.get(key)?.job === job) pending.delete(key);
      });
    pending.set(key, { force, job });
    return job;
  }

  return {
    clear() {
      generation += 1;
      pending.clear();
      prune(Date.now());
      for (const [key, value] of entries) entries.set(key, { ...value, expiresAt: 0 });
    },
    async read(params: URLSearchParams, force = false): Promise<T> {
      const key = publicVenueListCacheKey(params);
      const now = Date.now();
      prune(now);
      if (force) return schedule(key, params, true);
      const entry = entries.get(key);
      if (entry && entry.expiresAt > now) return entry.payload;
      if (entry) {
        // A failed refresh is observed, and cannot extend the absolute deadline.
        void schedule(key, params, false).catch(() => {});
        return entry.payload;
      }
      return schedule(key, params, false);
    },
  };
}
