import { PublicReadCacheBusyError } from './public-read-cache-busy.js';

const TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 64;
const MAX_ACTIVE = 8;
const MAX_KEY_LENGTH = 512;
const MAX_ENTRY_BYTES = 512 * 1024;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;

/** Bounded PDP read cache; byte estimates are serialized JSON, not a heap measurement.
 * @template T
 * @param {(input: string) => Promise<T | null>} load
 * @param {() => number} [now]
 * @param {() => string | null | undefined} [readEpoch]
 */
export function createPublicVenuePageCache(load, now = Date.now, readEpoch = () => undefined) {
  /** @type {Map<string, {payload: T | null, expiresAt: number, bytes: number}>} */
  const entries = new Map();
  /** @type {Map<string, {force: boolean, job: Promise<T | null>}>} */
  const pending = new Map();
  let bytes = 0;
  let generation = 0;
  let active = 0;
  let epoch = readEpoch();
  const busy = () => new PublicReadCacheBusyError('public_places_busy');

  /** @param {string} key */
  function remove(key) {
    const entry = entries.get(key);
    if (entry) bytes -= entry.bytes;
    entries.delete(key);
  }

  function clear() {
    generation += 1;
    entries.clear();
    bytes = 0;
    pending.clear();
    // Active old work still holds capacity until it settles.
  }

  function synchronizeEpoch() {
    const current = readEpoch();
    if (current !== epoch) {
      clear();
      epoch = current;
    }
    if (epoch === null) throw busy();
  }

  return {
    clear,
    /** @param {string} input @param {boolean} [force] @returns {Promise<T | null>} */
    async read(input, force = false) {
      synchronizeEpoch();
      // Exact identifier first in the resolver is case-sensitive; trim only.
      const key = String(input || '').trim();
      const time = now();
      for (const [k, v] of entries) if (v.expiresAt <= time) remove(k);
      const current = pending.get(key);
      if (current && (!force || current.force)) return current.job;
      const entry = entries.get(key);
      if (!force && entry) {
        entries.delete(key);
        entries.set(key, entry);
        return entry.payload;
      }
      if (active >= MAX_ACTIVE) throw busy();
      if (force) remove(key);
      const started = generation;
      active += 1;
      const job = Promise.resolve().then(() => load(input)).then(payload => {
        synchronizeEpoch();
        if (started !== generation || pending.get(key)?.job !== job) throw busy();
        // Null still follows original five-minute not-found TTL. Never cache a rejection.
        let weight = Infinity;
        if (key.length <= MAX_KEY_LENGTH) {
          try { weight = Buffer.byteLength(JSON.stringify(payload), 'utf8') + Buffer.byteLength(key, 'utf8'); }
          catch { /* Unserializable payload is not retained. */ }
        }
        if (weight <= MAX_ENTRY_BYTES) {
          remove(key);
          entries.set(key, {payload, expiresAt: now() + TTL_MS, bytes: weight});
          bytes += weight;
          while (entries.size > MAX_ENTRIES || bytes > MAX_TOTAL_BYTES) {
            const oldest = entries.keys().next().value;
            if (oldest === undefined) break;
            remove(oldest);
          }
        }
        return payload;
      }).finally(() => {
        active -= 1;
        if (pending.get(key)?.job === job) pending.delete(key);
      });
      pending.set(key, {force, job});
      return job;
    },
  };
}
