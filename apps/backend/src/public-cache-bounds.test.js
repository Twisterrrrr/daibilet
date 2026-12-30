import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { createCityVenueProjection } from './city-venue-projection.js';
import { createPublicLandingsCatalogCache } from './public-landing-list-cache.ts';
import { PublicReadCacheBusyError } from './public-read-cache-busy.js';
import { createPublicVenueListCache } from './public-venue-list-cache.ts';

const readFile = (name) => fs.readFileSync(new URL(name, import.meta.url), 'utf8');
const MIN = 60 * 1000;
function gate() {
  let open;
  const promise = new Promise(resolve => { open = resolve; });
  return { promise, open };
}
function venueHarness(source = readFile('./public-venue-read.js')) {
  let time = 1e9;
  let calls = 0;
  let make = async (take) => [{ id: String(take) }];
  const slice = (a, b) => {
    const i = source.indexOf(a);
    const j = source.indexOf(b, i + a.length);
    assert.ok(i >= 0 && j > i, a);
    return source.slice(i, j);
  };
  const globals = slice('const PUBLIC_CATALOG_CACHE_MS', 'const PUBLIC_VENUE_CITY_REFERENCES_TTL_MS')
    .replace(/^const PROJECT_ROOT = .*$/m, '');
  const worker = slice('export function buildPublicVenueCityRows', 'const PUBLIC_VENUE_ROW_SELECT');
  const warm = slice('export async function warmPublicVenueCatalogCache', 'async function getCatalogSessions');
  const counts = 'const venueEventCountsCache = new Map();';
  const harness = vm.runInNewContext(
    `${globals}\n${worker}\n${warm}\n${counts}\n({ read:publicVenueHubRows,clear:clearPublicVenueReadCache,city:buildPublicVenueCityRows,map:publicVenueHubCaches, warmPublicVenueCatalogCache, warmVenueCatalogList })`.replaceAll('export ', ''),
    {
      Date: { now: () => time }, process: { env: {} }, VENUE_CATALOG_HUB_MAX: 10000,
      rebuildPublicVenueHubRows: (...args) => { calls++; return make(...args); },
      mapPublicVenueListItem: (v) => ({ ...v, template: 'institution' }),
      console: { warn() {} }, PublicReadCacheBusyError,
      // public-venue-read.js imports createCityVenueProjection and defines
      // canonicalVenueProjectionKeys outside the slices above; the slice must
      // receive them explicitly instead of throwing ReferenceError at runtime.
      createCityVenueProjection,
      canonicalVenueProjectionKeys: (row) => [
        ...(row?.mergedVenueIds || (row?.id ? [row.id] : [])).map((id) => 'id:' + id),
        ...(row?.slug ? ['slug:' + row.slug] : []),
      ],
    },
  );
  return { ...harness, time: (ms) => { time += ms; }, calls: () => calls, setBuild: (fn) => { make=fn; } };
}

function legacyLandingHarness(source) {
  let time = 1e9;
  let calls = 0;
  const i = source.indexOf('const PUBLIC_LANDING_CACHE_MS');
  const j = source.indexOf('export async function buildPublicLandingPageDto', i);
  const k = source.indexOf('export async function buildPublicLandingsCatalogDto', j);
  const code = source.slice(i, j) + source.slice(k);
  const locals = vm.runInNewContext(stripTypeScriptTypes(code.replaceAll('export ', '')) +
    '\n({ load:buildPublicLandingsCatalogDto, map:catalogCache })', {
    Date: { now: () => time }, URLSearchParams, projectRoot: 'test', createDb: () => ({}),
    buildPublicLandingsCatalog: async (_, query) => {
      calls++;
      return { city: (query.get('city') ?? '').trim().toLowerCase() || 'all' };
    },
  });
  return { ...locals, calls: () => calls, time: (step) => { time += step; } };
}

if (process.env.PUBLIC_CACHE_ARCHIVE_BEFORE) {
  test('exact archive BEFORE: equivalent landing keys, expired retained entries, Places stale after day', async () => {
    const folder = process.env.PUBLIC_CACHE_ARCHIVE_BEFORE;
    const land = legacyLandingHarness(fs.readFileSync(folder + '/public-landing.dto.ts', 'utf8'));
    for (let i=0;i<40;i++) assert.equal((await land.load(new URLSearchParams(`city=SPB&irrelevant=${i}`))).city, 'spb');
    land.time(6*MIN);
    assert.equal((await land.load(new URLSearchParams('city=spb&irrelevant=40'))).city,'spb');
    assert.equal(land.calls(),41);
    assert.equal(land.map.size,41);
    assert.equal([...land.map.values()].filter(e => e.expiresAt < 1e9 + 6*MIN).length,40);

    const venue = venueHarness(fs.readFileSync(folder + '/public-venue-read.js', 'utf8'));
    for (let i=1;i<=40;i++) await venue.read({},i);
    venue.clear();
    assert.equal(venue.map.size,40);
    venue.time(24*60*MIN);
    const pending=gate();
    venue.setBuild(() => pending.promise);
    const stale=await venue.read({},1);
    assert.equal(stale[0].id,'1');
    pending.open([{ id:'fresh' }]);
  });
}

test('landing cache shares only equal effective city; duplicate first values and editorial aliases stay distinct', async () => {
  const queries=[];
  const cache=createPublicLandingsCatalogCache(async (params) => {
    const key=(params.get('city')||'').trim().toLowerCase()||'all';
    queries.push(key);
    return key;
  });
  for(let i=0;i<41;i++) assert.equal(await cache.read(new URLSearchParams(`ignore=${i}&city=%20SPB%20`)),'spb');
  assert.equal(await cache.read(new URLSearchParams('city=SPB&city=moscow')),'spb');
  assert.equal(await cache.read(new URLSearchParams('city=moscow&city=SPB')),'moscow');
  assert.equal(await cache.read(new URLSearchParams('city=saint-petersburg')),'saint-petersburg');
  assert.equal(await cache.read(new URLSearchParams('city=&city=SPB')),'all');
  assert.equal(await cache.read(new URLSearchParams('city=all')),'all');
  assert.equal(await cache.read(new URLSearchParams()),'all');
  assert.deepEqual(queries,['spb','moscow','saint-petersburg','all']);
});

test('landing cache bounds admission/storage, retains singleflight, and clear does not let old work repopulate', async () => {
  const calls=[];
  const waiting=gate();
  const cache=createPublicLandingsCatalogCache(async p => {
    const key=p.get('city');
    calls.push(key);
    if (key.startsWith('busy')) await waiting.promise;
    return calls.length;
  });
  const work=Array.from({length:8},(_,i)=>cache.read(new URLSearchParams('city=busy'+i)));
  const oldJoin=cache.read(new URLSearchParams('ignored=x&city=busy0'));
  await assert.rejects(cache.read(new URLSearchParams('city=busy8')),{statusCode:503});
  cache.clear();
  await assert.rejects(cache.read(new URLSearchParams('city=busy0')),{statusCode:503});
  waiting.open();
  await Promise.all([...work,oldJoin]);
  assert.equal(calls.length,8);
  await cache.read(new URLSearchParams('city=busy0'));
  assert.equal(calls.length,9);
  for(let i=0;i<65;i++) await cache.read(new URLSearchParams('city=k'+i));
  const before=calls.length;
  await cache.read(new URLSearchParams('city=k0'));
  assert.equal(calls.length,before+1);
});

test('Places clears arbitrary keys, caps count and serves no row after hard stale or short clear deadline', async () => {
  const h=venueHarness();
  for(let i=1;i<=40;i++) await h.read({},i);
  assert.equal(h.map.size,8);
  await h.read({},500);
  h.clear();
  assert.deepEqual(Array.from(h.map.keys()),['500:hub']);
  h.time(30_000);
  h.setBuild(async ()=>[{id:'fresh'}]);
  assert.equal((await h.read({},500))[0].id,'fresh');
  h.time(30*MIN);
  h.setBuild(async ()=>[{id:'next'}]);
  assert.equal((await h.read({},500))[0].id,'next');
  h.time(24*60*MIN);
  assert.equal((await h.read({},500))[0].id,'next');
  assert.equal(h.map.size,1);
});

test('canonical 500-row hub prepares the city venue scope projection even when the scope flag is off', async () => {
  const h=venueHarness();
  await h.read({},500);
  const entry=h.map.get('500:hub');
  assert.ok(entry,'500:hub entry must exist');
  assert.ok(entry.scopeProjection,'500-row hub must carry a prepared scopeProjection with the flag off');
  assert.equal(entry.scopeProjection.rowCount,1);
  assert.deepEqual(entry.scopeProjection.select(['id:500','slug:500']),[{ id:'500' }]);

  // Non-canonical hub sizes and shell builds never carry a projection.
  await h.read({},7);
  assert.equal(h.map.get('7:hub')?.scopeProjection ?? null,null);
  const shellOnly=venueHarness();
  await shellOnly.read({},500,{ shell:true });
  assert.equal(shellOnly.map.get('500:hub:shell')?.scopeProjection ?? null,null);
});

test('Places budgets incl. builds begun before clear and never restores an older in-flight generation', async () => {
  const h=venueHarness();
  const old=gate();
  h.setBuild(() => old.promise);
  const pending=Array.from({length:4},(_,i)=>h.read({},i+1));
  const joined=h.read({},1);
  await assert.rejects(h.read({},5),{statusCode:503});
  assert.equal(h.calls(),4);
  h.clear();
  await assert.rejects(h.read({},1),{statusCode:503});
  old.open([{id:'old'}]);
  await Promise.all([...pending,joined]);
  assert.equal(h.map.size,0);
  h.setBuild(async ()=>[{id:'new'}]);
  assert.equal((await h.read({},1))[0].id,'new');

  const cityGate=gate();
  const cityWork=Array.from({length:12},(_,i)=>h.city(10,{}, {key:'city'+i},()=>cityGate.promise));
  await assert.rejects(h.city(10,{}, {key:'extra'},()=>cityGate.promise),{statusCode:503});
  cityGate.open([]);
  await Promise.all(cityWork);
});

test('Places warming a stale full catalog does not renew family-list TTL', async () => {
  const h=venueHarness();
  await h.warmPublicVenueCatalogCache({});
  assert.equal(h.warmVenueCatalogList('institution')[0].id,'10000');
  h.time(29*MIN);
  const next=gate();
  h.setBuild(()=>next.promise);
  await h.warmPublicVenueCatalogCache({});
  h.time(MIN);
  assert.equal(h.warmVenueCatalogList('institution'),null);
  next.open([{id:'fresh'}]);
});

test('landing expiry is checked at the five-minute boundary and a failed build is never cached', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e9 });
  let calls = 0;
  const cache = createPublicLandingsCatalogCache(async () => {
    calls++;
    if (calls === 2) throw new Error('temporary');
    return calls;
  });
  const q = new URLSearchParams('city=spb');
  assert.equal(await cache.read(q), 1);
  t.mock.timers.tick(5*MIN-1);
  assert.equal(await cache.read(q), 1);
  t.mock.timers.tick(1);
  await assert.rejects(cache.read(q), { message:'temporary' });
  assert.equal(await cache.read(q), 3);
});

if (process.env.PUBLIC_CACHE_EXACT_AFTER) {
  test('exact archive AFTER: real legacy dispatcher bypasses raw response keys and invalidates the semantic cache', async () => {
    const dir = process.env.PUBLIC_CACHE_EXACT_AFTER;
    const server = fs.readFileSync(dir + '/server.js', 'utf8');
    const cut = (a, b) => {
      const i = server.indexOf(a);
      const j = server.indexOf(b, i + a.length);
      assert.ok(i >= 0 && j > i, a);
      return server.slice(i,j);
    };
    const [init] = server.split('\n').filter(x => x.startsWith('const publicLandingsListCache ='));
    assert.ok(init);
    const defs = [
      cut('export async function handleRequest(', 'export function startServer('),
      cut('function sendJson(', 'function sendEmpty('),
      cut('export function invalidatePublicCaches(', 'function resolveWarmMode('),
    ].join('\n').replaceAll('export ','');
    let reads = 0;
    const entry = vm.runInNewContext(`${init}\n${defs}\n({handleRequest, invalidatePublicCaches})`,{
      createPublicLandingsCatalogCache, PublicReadCacheBusyError, URL,
      db:{}, activeCorsRequest:null, isProtectedPath:()=>false,
      buildPublicLandingsCatalog:async (_,params) => ({
        city:(params.get('city')||'').trim().toLowerCase()||'all',
        editorial:'kept',
        sequence:++reads,
      }),
      buildCorsHeaders:()=>({}),routeNeedsCredentials:()=>false,
      PUBLIC_HTTP_CACHE_CONTROL:'public, max-age=60',
      publicResponseCache:new Map(),publicCacheInvalidators:new Set(),
      clearPublicDataCaches() {},resolveWarmMode:()=>null,
    });
    const read=async (query)=>{
      let status,body;
      await entry.handleRequest({method:'GET',url:'/api/public/landings-catalog?'+query,headers:{host:'localhost'}},{
        writeHead(s){status=s;},end(b){body=JSON.parse(b);},
      });
      assert.equal(status,200);
      return body;
    };
    for(let i=0;i<41;i++) assert.deepEqual(await read(`utm=${i}&city=%20SPB%20`),{city:'spb',editorial:'kept',sequence:1});
    assert.equal((await read('city=spb&city=moscow')).sequence,1);
    assert.equal((await read('city=moscow&city=spb')).sequence,2);
    entry.invalidatePublicCaches('synthetic-clear');
    assert.equal((await read('city=spb')).sequence,3);
  });

  test('exact archive AFTER: 40 Places options collapse to at most 8, hard-expired row is not served', async () => {
    const dir=process.env.PUBLIC_CACHE_EXACT_AFTER;
    const h=venueHarness(fs.readFileSync(dir+'/public-venue-read.js','utf8'));
    for(let i=1;i<=40;i++) await h.read({},i);
    assert.equal(h.map.size,8);
    h.clear();
    assert.equal(h.map.size,0);
    await h.read({},500);
    h.clear();
    assert.equal(h.map.size,1);
    h.time(24*60*MIN);
    h.setBuild(async()=>[{id:'updated'}]);
    assert.equal((await h.read({},500))[0].id,'updated');
  });
}

test('typed Places never re-dates a lower SWR hit after its absolute deadline', async (t) => {
  const h = venueHarness(process.env.PUBLIC_CACHE_ARCHIVE_AFTER
    ? fs.readFileSync(process.env.PUBLIC_CACHE_ARCHIVE_AFTER + '/public-venue-read.js', 'utf8')
    : undefined);
  let now = 1e9;
  t.mock.method(Date, 'now', () => now);
  const previous = process.env.PUBLIC_VENUE_LIST_STALE_MS;
  process.env.PUBLIC_VENUE_LIST_STALE_MS = String(2 * MIN);
  t.after(() => {
    if (previous === undefined) delete process.env.PUBLIC_VENUE_LIST_STALE_MS;
    else process.env.PUBLIC_VENUE_LIST_STALE_MS = previous;
  });
  const option = { awaitFresh: true };
  const cache = createPublicVenueListCache(() => h.read({}, 10000, option), x => x.length);
  assert.equal((await cache.read(new URLSearchParams()))[0].id, '10000');
  now += 6 * MIN;
  h.time(6 * MIN);
  const lowerRefresh = gate();
  h.setBuild(() => lowerRefresh.promise);
  assert.equal((await h.read({}, 10000))[0].id, '10000', 'legacy lower path is within SWR');
  let completed = false;
  const awaited = cache.read(new URLSearchParams()).then(x => { completed = true; return x; });
  await new Promise(setImmediate);
  assert.equal(completed, false, 'typed hard expiry waits even if lower would serve old rows');
  lowerRefresh.open([{ id: 'current' }]);
  assert.equal((await awaited)[0].id, 'current');
});
