const PUBLIC_EVENT_CACHE_MS = 5 * 60 * 1000;
const MAX_EVENT_DTO_CACHE_ENTRIES = 512;
const EVENT_DTO_CACHE_SWEEP_MS = 60_000;

export function createPublicEventDtoCache<T>(now: () => number = Date.now) {
  const entries = new Map<string, { expiresAt: number; payload: T }>();
  const builds = new Map<string, Promise<T>>();
  let lastSweepAt = 0;

  function sweep(current: number): void {
    if (current - lastSweepAt < EVENT_DTO_CACHE_SWEEP_MS) return;
    lastSweepAt = current;
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= current) entries.delete(key);
    }
  }

  return {
    clear(): void {
      entries.clear();
      builds.clear();
      lastSweepAt = 0;
    },

    async read(key: string, load: () => Promise<T>, forceRefresh = false): Promise<T> {
      const current = now();
      sweep(current);
      const cached = entries.get(key);
      if (!forceRefresh && cached && cached.expiresAt > current) {
        entries.delete(key);
        entries.set(key, cached);
        return cached.payload;
      }
      if (cached && cached.expiresAt <= current) entries.delete(key);

      const activeBuild = builds.get(key);
      if (!forceRefresh && activeBuild) return activeBuild;
      if (forceRefresh) entries.delete(key);

      const build: Promise<T> = load().then((payload) => {
        // A refresh or invalidation can replace this build before it settles.
        if (builds.get(key) !== build) return payload;
        // A not-yet-published page can become available before the normal TTL.
        if (payload === null) return payload;
        entries.delete(key);
        entries.set(key, { expiresAt: now() + PUBLIC_EVENT_CACHE_MS, payload });
        if (entries.size > MAX_EVENT_DTO_CACHE_ENTRIES) {
          const oldest = entries.keys().next();
          if (!oldest.done) entries.delete(oldest.value);
        }
        return payload;
      });
      builds.set(key, build);
      try {
        return await build;
      } finally {
        if (builds.get(key) === build) builds.delete(key);
      }
    },
  };
}
