import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPublicEventDtoCache,
  DEFAULT_EVENT_BUILD_CONCURRENCY,
  DEFAULT_EVENT_BUILD_QUEUE_LIMIT,
  DEFAULT_EVENT_BUILD_TIMEOUT_MS,
  DEFAULT_EVENT_BUILD_WAIT_TIMEOUT_MS,
  resolvePublicEventBuildLimits,
} from './public-event-dto-cache.js';
import {
  PublicEventBuildUnavailableError,
  PublicEventRequestAbortedError,
} from './public-event-build-errors.js';
import { settleAllOrThrow } from './public-event-parallel.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const unexpectedLoad = async (): Promise<never> => {
  throw new Error('unexpected DTO load');
};

test('EventPage DTO keeps its production TTL and coalesces an active read', async () => {
  let now = 120_000;
  const cache = createPublicEventDtoCache<string>(() => now);
  const load = deferred<string>();
  const a = cache.read('page:0:24', () => load.promise);
  const b = cache.read('page:0:24', unexpectedLoad);
  load.resolve('first');
  assert.deepEqual(await Promise.all([a, b]), ['first', 'first']);
  now += 299_999;
  assert.equal(await cache.read('page:0:24', unexpectedLoad), 'first');
  now += 1;
  assert.equal(await cache.read('page:0:24', async () => 'renewed'), 'renewed');
});

test('EventPage DTO retains recent keys and evicts the oldest at 512 entries', async () => {
  const cache = createPublicEventDtoCache<string>(() => 120_000);
  for (let i = 0; i < 512; i++) {
    await cache.read(String(i), async () => String(i));
  }
  await cache.read('0', unexpectedLoad);
  await cache.read('512', async () => 'new');
  assert.equal(await cache.read('0', unexpectedLoad), '0');
  assert.equal(await cache.read('1', async () => 'reloaded'), 'reloaded');
});

test('an invalidated EventPage build cannot bring a stale payload back', async () => {
  const cache = createPublicEventDtoCache<string>(() => 120_000);
  const old = deferred<string>();
  const oldRead = cache.read('event', () => old.promise);
  cache.clear();
  old.resolve('pre-invalidation');
  assert.equal(await oldRead, 'pre-invalidation');
  assert.equal(await cache.read('event', async () => 'post-invalidation'), 'post-invalidation');
});

test('an older EventPage build completing after a refresh cannot overwrite it', async () => {
  const cache = createPublicEventDtoCache<string>(() => 120_000);
  const old = deferred<string>();
  const oldRead = cache.read('event', () => old.promise);
  assert.equal(await cache.read('event', async () => 'fresh', true), 'fresh');
  old.resolve('stale');
  assert.equal(await oldRead, 'stale');
  assert.equal(await cache.read('event', unexpectedLoad), 'fresh');
});

test('an older build cannot remove a replacement that is still pending', async () => {
  const cache = createPublicEventDtoCache<string>(() => 120_000);
  const old = deferred<string>();
  const replacement = deferred<string>();
  const oldRead = cache.read('event', () => old.promise);
  const refresh = cache.read('event', () => replacement.promise, true);
  old.resolve('stale');
  await oldRead;
  const joined = cache.read('event', unexpectedLoad);
  replacement.resolve('fresh');
  assert.deepEqual(await Promise.all([refresh, joined]), ['fresh', 'fresh']);
});

test('an in-flight miss can be shared but a later publication is visible immediately', async () => {
  const cache = createPublicEventDtoCache<string | null>(() => 120_000);
  const pending = deferred<string | null>();
  const miss = cache.read('page:0:2', () => pending.promise);
  const joinedMiss = cache.read('page:0:2', unexpectedLoad);
  pending.resolve(null);
  assert.deepEqual(await Promise.all([miss, joinedMiss]), [null, null]);
  assert.equal(await cache.read('page:0:2', async () => 'published'), 'published');
  assert.equal(await cache.read('page:0:2', unexpectedLoad), 'published');
});

test('a stale miss cannot overwrite or remove a newer positive entry', async () => {
  const cache = createPublicEventDtoCache<string | null>(() => 120_000);
  const stale = deferred<string | null>();
  const concurrent = cache.read('page:0:2', () => stale.promise);
  assert.equal(await cache.read('page:0:2', async () => 'published', true), 'published');
  stale.resolve(null);
  assert.equal(await concurrent, null);
  assert.equal(await cache.read('page:0:2', unexpectedLoad), 'published');
});

test('build limits are explicit, configurable and clamped', () => {
  assert.deepEqual(resolvePublicEventBuildLimits({}), {
    concurrency: DEFAULT_EVENT_BUILD_CONCURRENCY,
    queueLimit: DEFAULT_EVENT_BUILD_QUEUE_LIMIT,
    waitTimeoutMs: DEFAULT_EVENT_BUILD_WAIT_TIMEOUT_MS,
    buildTimeoutMs: DEFAULT_EVENT_BUILD_TIMEOUT_MS,
  });
  assert.deepEqual(resolvePublicEventBuildLimits({
    DAIBILET_EVENT_BUILD_CONCURRENCY: '4',
    DAIBILET_EVENT_BUILD_QUEUE_LIMIT: '12',
    DAIBILET_EVENT_BUILD_WAIT_TIMEOUT_MS: '5000',
    DAIBILET_EVENT_BUILD_TIMEOUT_MS: '4000',
  }), { concurrency: 4, queueLimit: 12, waitTimeoutMs: 5000, buildTimeoutMs: 4000 });
  assert.deepEqual(resolvePublicEventBuildLimits({
    DAIBILET_EVENT_BUILD_CONCURRENCY: '0',
    DAIBILET_EVENT_BUILD_QUEUE_LIMIT: '-5',
    DAIBILET_EVENT_BUILD_WAIT_TIMEOUT_MS: 'nope',
    DAIBILET_EVENT_BUILD_TIMEOUT_MS: '9999999',
  }), {
    concurrency: 1,
    queueLimit: 0,
    waitTimeoutMs: DEFAULT_EVENT_BUILD_WAIT_TIMEOUT_MS,
    buildTimeoutMs: 600_000,
  });
});

test('bounded concurrency runs at most N builds and drains the FIFO queue', async () => {
  const cache = createPublicEventDtoCache<string>({ now: () => 120_000, concurrency: 2, queueLimit: 10 });
  const started: string[] = [];
  const loads = new Map<string, ReturnType<typeof deferred<string>>>();
  const reads = ['a', 'b', 'c', 'd'].map((key) => {
    const load = deferred<string>();
    loads.set(key, load);
    return cache.read(key, () => {
      started.push(key);
      return load.promise;
    });
  });
  assert.deepEqual(started, ['a', 'b']);
  assert.equal(cache.stats().active, 2);
  assert.equal(cache.stats().queued, 2);

  loads.get('a')!.resolve('A');
  assert.equal(await reads[0], 'A');
  assert.deepEqual(started, ['a', 'b', 'c']);

  loads.get('b')!.resolve('B');
  loads.get('c')!.resolve('C');
  loads.get('d')!.resolve('D');
  assert.deepEqual(await Promise.all(reads), ['A', 'B', 'C', 'D']);
  assert.deepEqual(started, ['a', 'b', 'c', 'd']);
  const stats = cache.stats();
  assert.equal(stats.active, 0);
  assert.equal(stats.queued, 0);
  assert.equal(stats.completed, 4);
  assert.equal(stats.enqueued, 2);
});

test('bounded queue rejects excess builds with 503 and does not block queued work', async () => {
  const cache = createPublicEventDtoCache<string>({ now: () => 120_000, concurrency: 1, queueLimit: 1 });
  const a = deferred<string>();
  const b = deferred<string>();
  const readA = cache.read('a', () => a.promise);
  const readB = cache.read('b', () => b.promise);
  await assert.rejects(
    cache.read('c', async () => 'C'),
    (error: unknown) => {
      assert.ok(error instanceof PublicEventBuildUnavailableError);
      assert.equal(error.statusCode, 503);
      assert.equal(error.code, 'event_build_overloaded');
      return true;
    },
  );
  assert.equal(cache.stats().rejectedOverload, 1);
  assert.equal(cache.stats().queued, 1);

  a.resolve('A');
  assert.equal(await readA, 'A');
  b.resolve('B');
  assert.equal(await readB, 'B');
  assert.equal(cache.stats().active, 0);
  // A rejected overload is not cached and later succeeds.
  assert.equal(await cache.read('c', async () => 'C-fresh'), 'C-fresh');
});

test('timed-out queued waiter leaves the queue without poisoning cache or blocking others', async () => {
  const cache = createPublicEventDtoCache<string>({
    now: () => 120_000,
    concurrency: 1,
    queueLimit: 5,
    waitTimeoutMs: 30,
  });
  const a = deferred<string>();
  const readA = cache.read('a', () => a.promise, false, { waitTimeoutMs: 0 });
  let bLoads = 0;
  const readB = cache.read('b', async () => {
    bLoads += 1;
    return 'B';
  });
  await assert.rejects(readB, (error: unknown) => {
    assert.ok(error instanceof PublicEventBuildUnavailableError);
    assert.equal(error.statusCode, 503);
    assert.equal(error.code, 'event_build_timeout');
    return true;
  });
  assert.equal(bLoads, 0, 'queued load that never got a slot must not run');
  assert.equal(cache.stats().canceledQueued, 1);
  assert.equal(cache.stats().queued, 0);

  a.resolve('A');
  assert.equal(await readA, 'A');
  assert.equal(cache.stats().active, 0);
  // The build that completed after the caller timed out is still valid and cached.
  assert.equal(await cache.read('a', unexpectedLoad), 'A');
  // The timed-out queued key was never cached and builds fresh later.
  assert.equal(await cache.read('b', async () => {
    bLoads += 1;
    return 'B-fresh';
  }), 'B-fresh');
  assert.equal(bLoads, 1);
});

test('client abort removes a queued waiter and keeps the shared flight for others', async () => {
  const cache = createPublicEventDtoCache<string>({ now: () => 120_000, concurrency: 1, queueLimit: 5 });
  const a = deferred<string>();
  const readA = cache.read('a', () => a.promise);
  const controller = new AbortController();
  let bLoads = 0;
  const readB = cache.read('b', async () => {
    bLoads += 1;
    return 'B';
  }, false, { signal: controller.signal });
  const c = deferred<string>();
  const readC = cache.read('c', () => c.promise);

  controller.abort();
  await assert.rejects(readB, PublicEventRequestAbortedError);
  assert.equal(cache.stats().abortedWaiters, 1);
  assert.equal(cache.stats().canceledQueued, 1);
  assert.equal(bLoads, 0);

  a.resolve('A');
  assert.equal(await readA, 'A');
  c.resolve('C');
  assert.equal(await readC, 'C');
  assert.equal(cache.stats().active, 0);
});

test('a failing build releases its slot and does not cache the error', async () => {
  const cache = createPublicEventDtoCache<string>({ now: () => 120_000, concurrency: 1, queueLimit: 5 });
  const a = deferred<string>();
  const b = deferred<string>();
  const readA = cache.read('a', () => a.promise);
  const readB = cache.read('b', () => b.promise);
  a.reject(new Error('database down'));
  await assert.rejects(readA, /database down/);
  assert.equal(cache.stats().failed, 1);
  assert.equal(cache.stats().active, 1, 'slot is immediately handed to the queued build');
  assert.equal(cache.stats().queued, 0);
  assert.equal(cache.stats().started, 2, 'next queued build must start after a failure');
  b.resolve('B');
  assert.equal(await readB, 'B');
  assert.equal(cache.stats().active, 0);
  // Failed key is not cached: the next request performs a fresh build.
  assert.equal(await cache.read('a', async () => 'A-recovered'), 'A-recovered');
});

test('build timeout rejects waiters but keeps its slot until the underlying build settles', async () => {
  const cache = createPublicEventDtoCache<string>({
    now: () => 120_000,
    concurrency: 1,
    queueLimit: 5,
    buildTimeoutMs: 30,
  });
  const hung = deferred<string>();
  const next = deferred<string>();
  let nextLoads = 0;
  const readHung = cache.read('hung', () => hung.promise);
  const readNext = cache.read('next', () => {
    nextLoads += 1;
    return next.promise;
  });
  await assert.rejects(readHung, (error: unknown) => {
    assert.ok(error instanceof PublicEventBuildUnavailableError);
    assert.equal(error.code, 'event_build_timeout');
    assert.equal(error.statusCode, 503);
    return true;
  });
  assert.equal(cache.stats().buildTimeouts, 1);
  assert.equal(cache.stats().timedOutActive, 1);
  assert.equal(cache.stats().active, 1, 'timed-out build still occupies the only slot');
  assert.equal(cache.stats().queued, 1);
  assert.equal(cache.stats().started, 1);
  assert.equal(nextLoads, 0, 'queued build must not start while the timed-out load is running');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(cache.stats().active, 1);
  assert.equal(cache.stats().started, 1);
  assert.equal(nextLoads, 0, 'timeout itself must not release the concurrency slot');

  // Only the actual completion of the timed-out load frees the slot.
  hung.resolve('LATE');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cache.stats().active, 1);
  assert.equal(cache.stats().queued, 0);
  assert.equal(cache.stats().started, 2);
  assert.equal(cache.stats().timedOutActive, 0);
  assert.equal(nextLoads, 1);
  next.resolve('NEXT');
  assert.equal(await readNext, 'NEXT');
  assert.equal(cache.stats().active, 0);
  // Late completion of the timed-out build must not populate the cache.
  assert.equal(await cache.read('hung', async () => 'HUNG-FRESH'), 'HUNG-FRESH');
});

test('late rejection of a timed-out build releases its held slot', async () => {
  const cache = createPublicEventDtoCache<string>({
    now: () => 120_000,
    concurrency: 1,
    queueLimit: 5,
    buildTimeoutMs: 30,
  });
  const hung = deferred<string>();
  const next = deferred<string>();
  const readHung = cache.read('hung', () => hung.promise);
  const readNext = cache.read('next', () => next.promise);
  await assert.rejects(readHung, (error: unknown) => {
    assert.ok(error instanceof PublicEventBuildUnavailableError);
    assert.equal(error.code, 'event_build_timeout');
    return true;
  });
  assert.equal(cache.stats().active, 1);
  assert.equal(cache.stats().queued, 1);
  assert.equal(cache.stats().timedOutActive, 1);

  hung.reject(new Error('late database error'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cache.stats().active, 1, 'queued build starts only after the late load settles');
  assert.equal(cache.stats().queued, 0);
  assert.equal(cache.stats().started, 2);
  assert.equal(cache.stats().timedOutActive, 0);
  assert.equal(cache.stats().failed, 0, 'late failure of a timed-out build is not double counted');
  next.resolve('NEXT');
  assert.equal(await readNext, 'NEXT');
  assert.equal(cache.stats().active, 0);
  assert.equal(cache.stats().completed, 1);
});

test('build timeouts never let more than concurrency underlying loads run', async () => {
  const cache = createPublicEventDtoCache<string>({
    now: () => 120_000,
    concurrency: 2,
    queueLimit: 16,
    waitTimeoutMs: 0,
    buildTimeoutMs: 30,
  });
  const keys = ['k0', 'k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7'];
  const loads = new Map<string, ReturnType<typeof deferred<string>>>();
  const started: string[] = [];
  let running = 0;
  let maxRunning = 0;
  const reads = keys.map((key) => {
    const load = deferred<string>();
    loads.set(key, load);
    return cache.read(key, () => {
      started.push(key);
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      return load.promise.finally(() => {
        running -= 1;
      });
    });
  });
  // Attach rejection handlers immediately: waiters may time out before the
  // later assertions run.
  const allReadsSettled = Promise.allSettled(reads);
  const firstWaveSettled = Promise.allSettled(reads.slice(0, 2));

  // The first two builds time out, but their underlying loads keep running.
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(started, ['k0', 'k1']);
  assert.equal(maxRunning, 2);
  assert.equal(cache.stats().active, 2);
  assert.equal(cache.stats().queued, 6);
  assert.equal(cache.stats().started, 2);
  assert.equal(cache.stats().buildTimeouts, 2);
  assert.equal(cache.stats().timedOutActive, 2);
  const firstWave = await firstWaveSettled;
  for (const result of firstWave) {
    assert.equal(result.status, 'rejected');
    if (result.status === 'rejected') {
      assert.ok(result.reason instanceof PublicEventBuildUnavailableError);
      assert.equal(result.reason.code, 'event_build_timeout');
    }
  }

  // Releasing the two timed-out loads starts only two queued builds.
  for (const key of keys.slice(0, 2)) {
    loads.get(key)!.resolve(`LATE-${key}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(started, ['k0', 'k1', 'k2', 'k3']);
  assert.equal(maxRunning, 2);
  assert.equal(cache.stats().active, 2);

  for (const key of keys.slice(2)) {
    loads.get(key)!.resolve(`VALUE-${key}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
  await allReadsSettled;
  assert.equal(maxRunning, 2, 'underlying load concurrency must never exceed the configured limit');
  assert.equal(cache.stats().active, 0);
  assert.equal(cache.stats().timedOutActive, 0);
  assert.equal(cache.stats().started, keys.length);
  assert.equal(cache.stats().completed, 6, 'only non-timed-out builds are delivered and cached');
  assert.equal(await cache.read('k0', async () => 'FRESH-K0'), 'FRESH-K0');
  assert.equal(await cache.read('k1', async () => 'FRESH-K1'), 'FRESH-K1');
});

test('single-flight dedupes a queued slug while different slugs stay isolated', async () => {
  const cache = createPublicEventDtoCache<string>({ now: () => 120_000, concurrency: 1, queueLimit: 5 });
  const a = deferred<string>();
  const readA = cache.read('a', () => a.promise);
  let bLoads = 0;
  const b = deferred<string>();
  const readB1 = cache.read('b', () => {
    bLoads += 1;
    return b.promise;
  });
  const readB2 = cache.read('b', unexpectedLoad);
  assert.equal(cache.stats().queued, 1, 'same slug must share one queued flight');
  const c = deferred<string>();
  const readC = cache.read('c', () => c.promise);
  assert.equal(cache.stats().queued, 2);

  a.resolve('A');
  assert.equal(await readA, 'A');
  b.resolve('B');
  assert.deepEqual(await Promise.all([readB1, readB2]), ['B', 'B']);
  c.resolve('C');
  assert.equal(await readC, 'C');
  assert.equal(bLoads, 1);
  assert.equal(await cache.read('a', unexpectedLoad), 'A');
  assert.equal(await cache.read('b', unexpectedLoad), 'B');
  assert.equal(await cache.read('c', unexpectedLoad), 'C');
});

test('non-cached bounded reads share the limiter and single-flight without storing payload', async () => {
  const cache = createPublicEventDtoCache<string>({ now: () => 120_000, concurrency: 1, queueLimit: 5 });
  const pending = deferred<string>();
  let loads = 0;
  const read1 = cache.read('schedule:a', () => {
    loads += 1;
    return pending.promise;
  }, false, { cacheResult: false });
  const read2 = cache.read('schedule:a', unexpectedLoad, false, { cacheResult: false });
  assert.equal(loads, 1);
  assert.equal(cache.stats().active, 1);
  assert.equal(cache.stats().dedupJoins, 1);
  pending.resolve('PAGE');
  assert.deepEqual(await Promise.all([read1, read2]), ['PAGE', 'PAGE']);
  assert.equal(cache.stats().entries, 0);
  assert.equal(
    await cache.read('schedule:a', async () => 'FRESH', false, { cacheResult: false }),
    'FRESH',
  );
  assert.equal(cache.stats().entries, 0);
});

test('warm cache hits bypass the build limiter and expired entries are not served', async () => {
  let now = 120_000;
  const cache = createPublicEventDtoCache<string>({
    now: () => now,
    concurrency: 1,
    queueLimit: 1,
    waitTimeoutMs: 0,
  });
  assert.equal(await cache.read('hot', async () => 'HOT'), 'HOT');

  const cold = deferred<string>();
  const readCold = cache.read('cold', () => cold.promise);
  // Queue is full (limit 1): a warm hit must still resolve immediately.
  assert.equal(await cache.read('hot', unexpectedLoad), 'HOT');
  assert.equal(cache.stats().cacheHits, 1);

  now += 300_001; // HOT expired, COLD still running (no wait timeout in this test)
  const expiredRead = cache.read('hot', async () => 'HOT-FRESH');
  assert.equal(cache.stats().queued, 1);
  cold.resolve('COLD');
  assert.equal(await readCold, 'COLD');
  assert.equal(await expiredRead, 'HOT-FRESH');
  assert.equal(await cache.read('hot', unexpectedLoad), 'HOT-FRESH');
});

test('clear during a bounded build keeps slot accounting and prevents stale caching', async () => {
  const cache = createPublicEventDtoCache<string>({ now: () => 120_000, concurrency: 1, queueLimit: 5 });
  const old = deferred<string>();
  const oldRead = cache.read('event', () => old.promise);
  const replacement = deferred<string>();
  const freshRead = cache.read('event', () => replacement.promise, true);
  assert.equal(cache.stats().active, 1);
  assert.equal(cache.stats().queued, 1);
  cache.clear();
  old.resolve('stale');
  assert.equal(await oldRead, 'stale');
  replacement.resolve('fresh');
  assert.equal(await freshRead, 'fresh');
  assert.equal(cache.stats().active, 0);
  // Both builds were invalidated by clear(): their results are not cached.
  assert.equal(await cache.read('event', async () => 'after-clear'), 'after-clear');
  assert.equal(await cache.read('event', unexpectedLoad), 'after-clear');
});

test('early Promise.all reject keeps the slot until the slow sibling settles (concurrency=1)', async () => {
  const cache = createPublicEventDtoCache<string>({
    now: () => 120_000,
    concurrency: 1,
    queueLimit: 5,
    waitTimeoutMs: 0,
  });

  let live = 0;
  let maxLive = 0;
  const track = <T>(promise: Promise<T>): Promise<T> => {
    live += 1;
    maxLive = Math.max(maxLive, live);
    return promise.finally(() => { live -= 1; });
  };

  const fastFail = deferred<string>();
  const slowSibling = deferred<string>();
  let siblingAlive = true;
  slowSibling.promise.finally(() => { siblingAlive = false; });
  let secondBuildStarted = false;
  let startedWhileSiblingAlive = true;
  const secondBuildGate = deferred<string>();

  const firstRead = cache.read('slow-a', () => settleAllOrThrow([
    track(fastFail.promise),
    track(slowSibling.promise),
  ]).then(([, sibling]) => sibling));

  // The early reject fires while the sibling query is still running.
  setTimeout(() => fastFail.reject(new Error('first-sql-failed')), 5);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(cache.stats().active, 1, 'slot must stay held while the sibling runs');
  assert.equal(live, 1, 'only the sibling query may still be in flight');
  assert.equal(maxLive, 2, 'one build runs its two parallel queries at once, no more');

  // Next independent build must stay queued, not overlap the live sibling.
  const secondRead = cache.read('slow-b', () => {
    secondBuildStarted = true;
    startedWhileSiblingAlive = siblingAlive;
    return track(secondBuildGate.promise);
  });
  assert.equal(cache.stats().queued, 1, 'second build must wait for the held slot');
  assert.equal(secondBuildStarted, false);
  assert.equal(maxLive, 2, 'no child of a second build may overlap the sibling');

  slowSibling.resolve('sibling-ok');
  await assert.rejects(firstRead, /first-sql-failed/);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(secondBuildStarted, true, 'second build starts after the first fully settled');
  assert.equal(startedWhileSiblingAlive, false, 'second build must not start while the sibling is alive');
  assert.ok(maxLive <= 2, 'concurrency=1 must never add a second build on top of a live sibling');
  assert.equal(cache.stats().active, 1);

  secondBuildGate.resolve('second-ok');
  assert.equal(await secondRead, 'second-ok');
  assert.equal(cache.stats().active, 0);

  // Failed build is not cached: a repeat read rebuilds.
  let rebuilt = 0;
  assert.equal(await cache.read('slow-a', async () => { rebuilt += 1; return 'rebuilt'; }), 'rebuilt');
  assert.equal(rebuilt, 1);
});

test('build timeout rejects the waiter but keeps the slot until the slow sibling settles', async () => {
  const cache = createPublicEventDtoCache<string>({
    now: () => 120_000,
    concurrency: 1,
    queueLimit: 2,
    buildTimeoutMs: 40,
    waitTimeoutMs: 0,
  });

  const failing = deferred<string>();
  const slowSibling = deferred<string>();
  let siblingSettled = false;
  slowSibling.promise.finally(() => { siblingSettled = true; });

  const read = cache.read('timeout-a', () => settleAllOrThrow([
    failing.promise,
    slowSibling.promise,
  ]).then(([, sibling]) => sibling));

  setTimeout(() => failing.reject(new Error('deadline')), 10);

  await assert.rejects(read, (error: unknown) => {
    assert.ok(error instanceof PublicEventBuildUnavailableError);
    assert.equal(error.code, 'event_build_timeout');
    return true;
  });
  // Waiter is gone (timeout), but the sibling query is still alive.
  assert.equal(cache.stats().active, 1, 'timed-out build still holds the slot until settle');
  assert.equal(cache.stats().timedOutActive, 1);
  assert.equal(siblingSettled, false);

  const queuedRead = cache.read('timeout-b', async () => 'queued-done');
  assert.equal(cache.stats().queued, 1, 'next build waits for the timed-out build to settle');

  slowSibling.resolve('late-sibling');
  assert.equal(await queuedRead, 'queued-done');
  assert.equal(cache.stats().active, 0);
  assert.equal(cache.stats().timedOutActive, 0);
  assert.equal(cache.stats().entries, 1, 'only the successful queued build is cached');
  assert.equal(await cache.read('timeout-a', unexpectedLoad).catch((error: unknown) => {
    assert.ok(error instanceof Error);
    return 'not-cached';
  }), 'not-cached');
});
