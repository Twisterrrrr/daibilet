/**
 * Only active loads are shared. Invalidations detach old work immediately;
 * a superseded response cannot become a successful cache fill. One attempt
 * on the new epoch avoids replaying an obsolete result or a transient 500.
 * Next owns all persistence, tag state and ISR freshness.
 */
export function createPublicReadFlight() {
  let epoch = 0;
  const active = new Map<string, Promise<unknown>>();

  function run<T>(key: string, load: () => Promise<T>, canRetry = true): Promise<T> {
    const existing = active.get(key);
    if (existing) return existing as Promise<T>;
    const startedEpoch = epoch;
    const resume = (): Promise<T> => {
      if (canRetry) return run(key, load, false);
      throw new Error('public_read_invalidated_during_load');
    };
    const pending = Promise.resolve().then(load).then(
      (value) => startedEpoch === epoch ? value : resume(),
      (error: unknown) => {
        if (startedEpoch !== epoch) return resume();
        throw error;
      },
    );
    active.set(key, pending);
    const clear = () => {
      if (active.get(key) === pending) active.delete(key);
    };
    void pending.then(clear, clear);
    return pending;
  }

  return {
    run,
    invalidate() {
      epoch += 1;
      active.clear();
    },
  };
}

export const destinationsReadFlight = createPublicReadFlight();
export const cityReadFlight = createPublicReadFlight();
export const venueReadFlight = createPublicReadFlight();
export const venuesCatalogReadFlight = createPublicReadFlight();
