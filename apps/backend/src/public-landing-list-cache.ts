import { PublicReadCacheBusyError } from './public-read-cache-busy.js';

const TTL_MS = 5 * 60 * 1000;
const MAX_ENTRIES = 64;
const MAX_ACTIVE = 8;

/** Match builder's first-value semantics. Other params are not read by the list builder. */
export function publicLandingsCatalogCity(searchParams: URLSearchParams): string {
  return String(searchParams.get('city') || '').trim().toLowerCase() || 'all';
}

export function createPublicLandingsCatalogCache<T>(load: (params: URLSearchParams) => Promise<T>) {
  const entries = new Map<string, { expiresAt: number; payload: T }>();
  const inflight = new Map<string, Promise<T>>();
  let generation = 0;
  let active = 0;

  return {
    clear() {
      generation += 1;
      entries.clear();
      inflight.clear();
      // The underlying queries don't cancel: keep accounting for already running jobs.
    },
    async read(params: URLSearchParams): Promise<T> {
      const city = publicLandingsCatalogCity(params);
      const now = Date.now();
      for (const [key, entry] of entries) {
        if (entry.expiresAt <= now) entries.delete(key);
      }
      const hit = entries.get(city);
      if (hit) return hit.payload;
      const pending = inflight.get(city);
      if (pending) return pending;
      if (active >= MAX_ACTIVE) {
        throw new PublicReadCacheBusyError('landings_catalog_busy');
      }
      const startedGeneration = generation;
      active += 1;
      const build = Promise.resolve().then(() => load(new URLSearchParams(city === 'all' ? '' : { city })))
        .then((payload) => {
          if (startedGeneration === generation && city.length <= 128) {
            entries.set(city, { expiresAt: Date.now() + TTL_MS, payload });
            if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
          }
          return payload;
        }).finally(() => {
          active -= 1;
          if (inflight.get(city) === build) inflight.delete(city);
        });
      inflight.set(city, build);
      return build;
    },
  };
}
