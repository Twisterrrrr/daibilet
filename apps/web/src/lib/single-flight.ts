/**
 * In-flight deduplication for identical concurrent async work.
 *
 * Shares only the pending promise per key; the entry is removed as soon as the
 * work settles, so later calls start fresh (cross-request caching stays in
 * unstable_cache). Rejections reach every waiter and never leak into the next
 * call.
 */
const inFlight = new Map<string, Promise<unknown>>();

export function runSingleFlight<T>(key: string, work: () => Promise<T>): Promise<T> {
  const existing = inFlight.get(key);
  if (existing) return existing as Promise<T>;
  let promise: Promise<T>;
  try {
    promise = Promise.resolve(work());
  } catch (error) {
    return Promise.reject(error);
  }
  inFlight.set(key, promise);
  void promise
    .finally(() => {
      if (inFlight.get(key) === promise) inFlight.delete(key);
    })
    .catch(() => undefined);
  return promise;
}
