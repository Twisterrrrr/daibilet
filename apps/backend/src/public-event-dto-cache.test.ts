import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicEventDtoCache } from './public-event-dto-cache.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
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
