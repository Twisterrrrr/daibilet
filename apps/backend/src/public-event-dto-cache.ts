import {
  PublicEventBuildUnavailableError,
  PublicEventRequestAbortedError,
} from './public-event-build-errors.js';

const PUBLIC_EVENT_CACHE_MS = 5 * 60 * 1000;
const MAX_EVENT_DTO_CACHE_ENTRIES = 512;
const EVENT_DTO_CACHE_SWEEP_MS = 60_000;

// Web SSR aborts an EventPage request after 8 s. Eight concurrent cold builds
// keep a burst of 16 independent pages inside that deadline (two waves) while
// the limiter still caps concurrent builds, memory and DB pressure.
export const DEFAULT_EVENT_BUILD_CONCURRENCY = 8;
export const DEFAULT_EVENT_BUILD_QUEUE_LIMIT = 64;
export const DEFAULT_EVENT_BUILD_WAIT_TIMEOUT_MS = 60_000;
export const DEFAULT_EVENT_BUILD_TIMEOUT_MS = 30_000;

export interface PublicEventBuildLimits {
  /** Max independent EventPage builds running at the same time in this process. */
  concurrency: number;
  /** Max queued distinct builds waiting for a concurrency slot. */
  queueLimit: number;
  /** Max total wait (queue + active build) for one caller; 0 = disabled. */
  waitTimeoutMs: number;
  /** Max run time of one started build before waiters are rejected; the slot stays held until the underlying load settles. 0 = disabled. */
  buildTimeoutMs: number;
}

export interface PublicEventDtoCacheOptions extends Partial<PublicEventBuildLimits> {
  now?: () => number;
}

export interface PublicEventDtoCacheStats extends PublicEventBuildLimits {
  /** Underlying loads still running, including timed-out builds that hold a slot until they settle. */
  active: number;
  queued: number;
  entries: number;
  flights: number;
  cacheHits: number;
  dedupJoins: number;
  enqueued: number;
  started: number;
  completed: number;
  failed: number;
  buildTimeouts: number;
  /** Timed-out builds whose underlying load has not settled yet and still occupies a concurrency slot. */
  timedOutActive: number;
  rejectedOverload: number;
  rejectedWaitTimeout: number;
  abortedWaiters: number;
  canceledQueued: number;
  queueWaitTotalMs: number;
  queueWaitMaxMs: number;
  waitTotalMs: number;
  waitMaxMs: number;
}

function parseBoundedInt(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = String(env[name] ?? '').trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

/** Explicit, configurable limits for cold EventPage builds. */
export function resolvePublicEventBuildLimits(
  env: NodeJS.ProcessEnv = process.env,
): PublicEventBuildLimits {
  return {
    concurrency: parseBoundedInt(
      env,
      'DAIBILET_EVENT_BUILD_CONCURRENCY',
      DEFAULT_EVENT_BUILD_CONCURRENCY,
      1,
      32,
    ),
    queueLimit: parseBoundedInt(
      env,
      'DAIBILET_EVENT_BUILD_QUEUE_LIMIT',
      DEFAULT_EVENT_BUILD_QUEUE_LIMIT,
      0,
      4096,
    ),
    waitTimeoutMs: parseBoundedInt(
      env,
      'DAIBILET_EVENT_BUILD_WAIT_TIMEOUT_MS',
      DEFAULT_EVENT_BUILD_WAIT_TIMEOUT_MS,
      10,
      600_000,
    ),
    buildTimeoutMs: parseBoundedInt(
      env,
      'DAIBILET_EVENT_BUILD_TIMEOUT_MS',
      DEFAULT_EVENT_BUILD_TIMEOUT_MS,
      10,
      600_000,
    ),
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

interface Flight<T> {
  key: string;
  load: () => Promise<T>;
  cacheResult: boolean;
  deferred: Deferred<T>;
  waiters: number;
  started: boolean;
  settled: boolean;
  canceled: boolean;
  timedOut: boolean;
  loadFinished: boolean;
  enqueuedAt: number;
  startedAt: number;
  buildTimer: ReturnType<typeof setTimeout> | null;
}

function normalizeLimit(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (value === Number.POSITIVE_INFINITY) return value;
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

function normalizeConcurrency(value: number | undefined): number {
  if (value === undefined) return Number.POSITIVE_INFINITY;
  if (value === Number.POSITIVE_INFINITY) return value;
  if (!Number.isFinite(value) || value < 1) return 1;
  return Math.max(1, Math.floor(value));
}

export function createPublicEventDtoCache<T>(optionsOrNow?: PublicEventDtoCacheOptions | (() => number)) {
  const options: PublicEventDtoCacheOptions =
    typeof optionsOrNow === 'function' ? { now: optionsOrNow } : (optionsOrNow ?? {});
  const now = options.now ?? Date.now;
  const concurrency = normalizeConcurrency(options.concurrency);
  const queueLimit = normalizeLimit(options.queueLimit, Number.POSITIVE_INFINITY);
  const waitTimeoutMs = normalizeLimit(options.waitTimeoutMs, 0);
  const buildTimeoutMs = normalizeLimit(options.buildTimeoutMs, 0);

  const entries = new Map<string, { expiresAt: number; payload: T }>();
  const builds = new Map<string, Flight<T>>();
  const queue: Flight<T>[] = [];
  let active = 0;
  let lastSweepAt = 0;

  const stats = {
    cacheHits: 0,
    dedupJoins: 0,
    enqueued: 0,
    started: 0,
    completed: 0,
    failed: 0,
    buildTimeouts: 0,
    timedOutActive: 0,
    rejectedOverload: 0,
    rejectedWaitTimeout: 0,
    abortedWaiters: 0,
    canceledQueued: 0,
    queueWaitTotalMs: 0,
    queueWaitMaxMs: 0,
    waitTotalMs: 0,
    waitMaxMs: 0,
  };

  function sweep(current: number): void {
    if (current - lastSweepAt < EVENT_DTO_CACHE_SWEEP_MS) return;
    lastSweepAt = current;
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= current) entries.delete(key);
    }
  }

  function pump(): void {
    while (active < concurrency && queue.length > 0) {
      const next = queue.shift() as Flight<T>;
      if (next.settled || next.canceled || next.waiters <= 0) continue;
      startFlight(next);
    }
  }

  function clearBuildTimer(flight: Flight<T>): void {
    if (!flight.buildTimer) return;
    clearTimeout(flight.buildTimer);
    flight.buildTimer = null;
  }

  function finishWaiters(
    flight: Flight<T>,
    outcome: { ok: true; value: T } | { ok: false; error: unknown },
  ): void {
    if (flight.settled) return;
    flight.settled = true;
    clearBuildTimer(flight);
    if (outcome.ok) flight.deferred.resolve(outcome.value);
    else flight.deferred.reject(outcome.error);
  }

  /**
   * Release the concurrency slot only after the underlying load actually
   * settled. A build timeout rejects waiters, but the work keeps running and
   * must keep occupying its slot or the limiter would allow unbounded
   * concurrent builds.
   */
  function releaseSlot(flight: Flight<T>): void {
    if (flight.loadFinished) return;
    flight.loadFinished = true;
    if (flight.timedOut) stats.timedOutActive = Math.max(0, stats.timedOutActive - 1);
    if (flight.started) active = Math.max(0, active - 1);
    pump();
  }

  function storePayload(flight: Flight<T>, payload: T): void {
    if (flight.canceled || builds.get(flight.key) !== flight) return;
    if (payload === null) return;
    entries.delete(flight.key);
    entries.set(flight.key, { expiresAt: now() + PUBLIC_EVENT_CACHE_MS, payload });
    if (entries.size > MAX_EVENT_DTO_CACHE_ENTRIES) {
      const oldest = entries.keys().next();
      if (!oldest.done) entries.delete(oldest.value);
    }
  }

  function completeFlight(flight: Flight<T>, payload: T): void {
    if (flight.timedOut) {
      // Late completion of a timed-out build is neither resolved nor cached;
      // it only frees the slot it still occupied.
      releaseSlot(flight);
      return;
    }
    if (!flight.settled) {
      if (flight.cacheResult) storePayload(flight, payload);
      stats.completed += 1;
      finishWaiters(flight, { ok: true, value: payload });
    }
    if (builds.get(flight.key) === flight) builds.delete(flight.key);
    releaseSlot(flight);
  }

  function failFlight(flight: Flight<T>, error: unknown): void {
    if (flight.timedOut) {
      releaseSlot(flight);
      return;
    }
    if (!flight.settled) {
      stats.failed += 1;
      finishWaiters(flight, { ok: false, error });
    }
    if (builds.get(flight.key) === flight) builds.delete(flight.key);
    releaseSlot(flight);
  }

  function timeOutFlight(flight: Flight<T>): void {
    if (flight.settled || flight.loadFinished || !flight.started) return;
    stats.buildTimeouts += 1;
    flight.timedOut = true;
    stats.timedOutActive += 1;
    // Detach from single-flight immediately so a later request is not joined
    // to an already timed-out build; the underlying load still holds its slot.
    if (builds.get(flight.key) === flight) builds.delete(flight.key);
    finishWaiters(flight, {
      ok: false,
      error: new PublicEventBuildUnavailableError('event_build_timeout', { retryAfterSeconds: 1 }),
    });
  }

  function startFlight(flight: Flight<T>): void {
    flight.started = true;
    flight.startedAt = now();
    active += 1;
    stats.started += 1;
    if (flight.enqueuedAt > 0) {
      const queueWait = Math.max(0, flight.startedAt - flight.enqueuedAt);
      stats.queueWaitTotalMs += queueWait;
      stats.queueWaitMaxMs = Math.max(stats.queueWaitMaxMs, queueWait);
    }
    if (buildTimeoutMs > 0) {
      flight.buildTimer = setTimeout(() => timeOutFlight(flight), buildTimeoutMs);
    }
    let loadResult: Promise<T>;
    try {
      loadResult = Promise.resolve(flight.load());
    } catch (error) {
      failFlight(flight, error);
      return;
    }
    loadResult.then(
      (payload) => completeFlight(flight, payload),
      (error) => failFlight(flight, error),
    );
  }

  function createFlight(key: string, load: () => Promise<T>, cacheResult: boolean): Flight<T> {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    // A flight can lose every waiter (timeouts/aborts); its rejection must not
    // surface as an unhandled rejection in the process.
    promise.catch(() => undefined);
    return {
      key,
      load,
      cacheResult,
      deferred: { promise, resolve, reject },
      waiters: 0,
      started: false,
      settled: false,
      canceled: false,
      timedOut: false,
      loadFinished: false,
      enqueuedAt: 0,
      startedAt: 0,
      buildTimer: null,
    };
  }

  function abandonIfUnwaited(flight: Flight<T>): void {
    if (flight.started || flight.settled || flight.waiters > 0) return;
    const index = queue.indexOf(flight);
    if (index >= 0) queue.splice(index, 1);
    flight.canceled = true;
    flight.settled = true;
    if (builds.get(flight.key) === flight) builds.delete(flight.key);
    stats.canceledQueued += 1;
    flight.deferred.reject(new PublicEventRequestAbortedError());
  }

  function waitForFlight(
    flight: Flight<T>,
    options: { signal?: AbortSignal; waitTimeoutMs?: number } = {},
  ): Promise<T> {
    const signal = options.signal;
    const callerWaitTimeoutMs = options.waitTimeoutMs === undefined
      ? waitTimeoutMs
      : normalizeLimit(options.waitTimeoutMs, 0);
    if (signal?.aborted) {
      abandonIfUnwaited(flight);
      return Promise.reject(new PublicEventRequestAbortedError());
    }
    flight.waiters += 1;
    const enteredAt = now();
    return new Promise<T>((resolve, reject) => {
      let finished = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let onAbort: (() => void) | null = null;

      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (signal && onAbort) {
          signal.removeEventListener('abort', onAbort);
          onAbort = null;
        }
      };
      const recordWait = () => {
        const waited = Math.max(0, now() - enteredAt);
        stats.waitTotalMs += waited;
        stats.waitMaxMs = Math.max(stats.waitMaxMs, waited);
      };
      const leave = (error: unknown, kind: 'abort' | 'timeout') => {
        if (finished) return;
        finished = true;
        cleanup();
        flight.waiters -= 1;
        recordWait();
        if (kind === 'abort') stats.abortedWaiters += 1;
        else stats.rejectedWaitTimeout += 1;
        abandonIfUnwaited(flight);
        reject(error);
      };
      const finish = (ok: boolean, valueOrError: unknown) => {
        if (finished) return;
        finished = true;
        cleanup();
        flight.waiters -= 1;
        recordWait();
        if (ok) resolve(valueOrError as T);
        else reject(valueOrError);
      };

      if (signal) {
        onAbort = () => leave(new PublicEventRequestAbortedError(), 'abort');
        signal.addEventListener('abort', onAbort, { once: true });
      }
      if (callerWaitTimeoutMs > 0) {
        timer = (setTimeout(() => {
          leave(
            new PublicEventBuildUnavailableError('event_build_timeout', { retryAfterSeconds: 1 }),
            'timeout',
          );
        }, callerWaitTimeoutMs));
      }
      flight.deferred.promise.then(
        (value) => finish(true, value),
        (error) => finish(false, error),
      );
    });
  }

  return {
    clear(): void {
      entries.clear();
      builds.clear();
      lastSweepAt = 0;
    },

    stats(): PublicEventDtoCacheStats {
      return {
        concurrency,
        queueLimit,
        waitTimeoutMs,
        buildTimeoutMs,
        active,
        queued: queue.length,
        entries: entries.size,
        flights: builds.size,
        ...stats,
      };
    },

    async read(
      key: string,
      load: () => Promise<T>,
      forceRefresh = false,
      options: { signal?: AbortSignal; waitTimeoutMs?: number; cacheResult?: boolean } = {},
    ): Promise<T> {
      const signal = options.signal;
      if (signal?.aborted) throw new PublicEventRequestAbortedError();
      const cacheResult = options.cacheResult !== false;

      const current = now();
      sweep(current);
      const cached = entries.get(key);
      if (cacheResult && !forceRefresh && cached && cached.expiresAt > current) {
        entries.delete(key);
        entries.set(key, cached);
        stats.cacheHits += 1;
        return cached.payload;
      }
      if (cached && cached.expiresAt <= current) entries.delete(key);

      const activeBuild = builds.get(key);
      if (!forceRefresh && activeBuild) {
        stats.dedupJoins += 1;
        return waitForFlight(activeBuild, options);
      }
      if (forceRefresh) entries.delete(key);

      const canStartNow = active < concurrency && queue.length === 0;
      if (!canStartNow && queue.length >= queueLimit) {
        stats.rejectedOverload += 1;
        throw new PublicEventBuildUnavailableError('event_build_overloaded', { retryAfterSeconds: 1 });
      }

      const flight = createFlight(key, load, cacheResult);
      builds.set(key, flight);
      if (canStartNow) {
        startFlight(flight);
      } else {
        flight.enqueuedAt = now();
        queue.push(flight);
        stats.enqueued += 1;
        pump();
      }
      return waitForFlight(flight, options);
    },
  };
}


