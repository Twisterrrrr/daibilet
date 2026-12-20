import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createPublicVenueListCache, publicVenueListCacheKey } from './public-venue-list-cache.js';

const key = (s: string) => publicVenueListCacheKey(new URLSearchParams(s));
const params = (s = '') => new URLSearchParams(s);
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { resolve, reject, promise };
};

test('canonical key reflects the actual resolver and preserves all response-shaping switches', () => {
  const source = readFileSync(new URL('./public-venue-read.js', import.meta.url), 'utf8');
  const start = source.indexOf('export async function buildPublicVenuesCatalog(');
  const end = source.indexOf('export async function buildPublicVenueEventCounts(', start);
  assert.ok(start >= 0 && end > start);
  const body = source.slice(start, end);
  const consumed = new Set<string>();
  for (const match of body.matchAll(/searchParams\.get\('([^']+)'\)/g)) {
    const name = match[1];
    assert.ok(name);
    consumed.add(name);
  }
  for (const name of consumed) assert.notEqual(key(name + '=test'), key(''), name);
  assert.equal(key('city=+MOSKVA+&mode=PINs&junk=x&city=other'), key('mode=pins&city=moskva'));
  const distinct = [
    'mode=pins', 'mode=list', 'mode=suggest', 'mode=piers',
    'mode=pins&geoScope=city', 'mode=pins&geoScope=CITY',
    'mode=pins&cursor=Ab', 'mode=pins&cursor=ab',
    'mode=pins&page=1', 'mode=pins&page=2',
    'mode=pins&hasEvents=0&has_events=1', 'mode=pins&has_events=1',
    'sort=asc&counts=0', 'sort=asc&phase=shell', 'sort=asc&shell=1',
  ];
  assert.equal(new Set(distinct.map(key)).size, distinct.length);
});

test('absolute stale deadline is never extended by clear or failed refresh', async (t) => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const priorEnv = process.env.PUBLIC_VENUE_LIST_STALE_MS;
  process.env.PUBLIC_VENUE_LIST_STALE_MS = '999999999';
  t.after(() => {
    if (priorEnv === undefined) delete process.env.PUBLIC_VENUE_LIST_STALE_MS;
    else process.env.PUBLIC_VENUE_LIST_STALE_MS = priorEnv;
  });
  let calls = 0;
  const cache = createPublicVenueListCache(async () => {
    if (++calls > 1) throw Error('read failed');
    return 'old pins';
  }, () => 10);
  const pinMode = params('mode=pins&geoScope=city&city=moskva&limit=500');
  assert.equal(await cache.read(pinMode), 'old pins');
  now += 5 * 60_000;
  cache.clear();
  assert.equal(await cache.read(pinMode), 'old pins');
  await new Promise(setImmediate);
  now = 1000 + 30 * 60_000 - 1;
  cache.clear();
  assert.equal(await cache.read(pinMode), 'old pins');
  await new Promise(setImmediate);
  now++;
  await assert.rejects(cache.read(pinMode), /read failed/);
  assert.equal(calls, 4);
});

test('canonical singleflight forwards pin arguments and blocks superseded or invalidated completions', async () => {
  const loads: Array<ReturnType<typeof deferred<string>>> = [];
  const inputs: Array<[string, boolean]> = [];
  const cache = createPublicVenueListCache((p, force) => {
    const work = deferred<string>();
    loads.push(work);
    inputs.push([p.toString(), force]);
    return work.promise;
  }, () => 48);
  const request = 'mode=pins&geoScope=city&city=moskva&limit=500';
  const first = cache.read(params(request));
  const joined = cache.read(params('limit=500&city=MOSKVA&mode=PINS&geoScope=city&tracking=1'));
  const notOwned = Promise.allSettled([first, joined]);
  await Promise.resolve();
  assert.equal(loads.length, 1);
  const forced = cache.read(params(request), true);
  const forcedJoined = cache.read(params(request), true);
  await Promise.resolve();
  assert.deepEqual(inputs, [[request, false], [request, true]]);
  assert.ok(loads[1]);
  loads[1].resolve('new pin payload');
  assert.deepEqual(await Promise.all([forced, forcedJoined]), ['new pin payload', 'new pin payload']);
  assert.ok(loads[0]);
  loads[0].resolve('superseded');
  assert.ok((await notOwned).every(v => v.status === 'rejected' && v.reason.statusCode === 503));
  assert.equal(await cache.read(params(request)), 'new pin payload');

  const miss = cache.read(params('city=spb'));
  const obsolete = assert.rejects(miss, /public_places_busy/);
  await Promise.resolve();
  cache.clear();
  const newer = cache.read(params('city=spb'));
  await Promise.resolve();
  assert.ok(loads[3]);
  loads[3].resolve('current generation');
  assert.equal(await newer, 'current generation');
  assert.ok(loads[2]);
  loads[2].resolve('discard previous generation');
  await obsolete;
  assert.equal(await cache.read(params('city=spb')), 'current generation');
});

test('limits active work across clear and evicts retained entries, oversized pins and long queries', async () => {
  const jobs: Array<ReturnType<typeof deferred<number>>> = [];
  const blocked = createPublicVenueListCache(() => {
    const job = deferred<number>();
    jobs.push(job);
    return job.promise;
  }, n => n);
  const pending = Array.from({ length: 8 }, (_, i) => blocked.read(params('city=' + i)));
  const obsolete = Promise.allSettled(pending);
  await Promise.resolve();
  blocked.clear();
  await assert.rejects(blocked.read(params('city=9')), /public_places_busy/);
  jobs.forEach(j => j.resolve(1));
  assert.ok((await obsolete).every(x => x.status === 'rejected'));

  let reads = 0;
  const cache = createPublicVenueListCache(async p => {
    reads++;
    return p.get('mode') === 'pins' ? 501 : 1;
  }, n => n);
  for (let i = 0; i < 34; i++) await cache.read(params('city=' + i));
  await cache.read(params('city=33'));
  assert.equal(reads, 34);
  await cache.read(params('city=0'));
  for (let i = 0; i < 2; i++) {
    await cache.read(params('mode=pins'));
    await cache.read(params('q=' + 'q'.repeat(513)));
  }
  assert.equal(reads, 39);
});


test('ordinary and exact city catalogues have independent cache keys', () => {
  const regular = new URLSearchParams('city=moskva&geoScope=city');
  const exact = new URLSearchParams('city=moskva&geoScope=city&exactPlacesCity=1');
  assert.notEqual(publicVenueListCacheKey(regular), publicVenueListCacheKey(exact));
});
