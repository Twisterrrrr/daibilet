import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm';
import test from 'node:test';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const dto = path.resolve(process.argv[2] || path.join(repo, 'apps/backend/src/public-city.dto.ts'));
const api = stripTypeScriptTypes(fs.readFileSync(dto, 'utf8'), { mode: 'strip' });
const FIVE_MINUTES = 300_000;
const START = 1_800_000_000_000;

async function fixture() {
  let now = START, catalog, venue, cityGate;
  const counts = { catalogWarm: 0, venueWarm: 0, cityReads: 0, regionReads: 0, keys: [] };
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  class CitySnapshotUnavailable extends Error {
    constructor() { super('City snapshot unavailable'); this.name = 'CitySnapshotUnavailable'; }
  }
  const context = createContext({ Date: FakeDate, process: { env: { DAIBILET_CITY_SCOPE_FIRST: '1' } }, setTimeout, clearTimeout });
  const unavailable = () => { throw new Error('Request accessed a forbidden full-catalog/legacy reader'); };
  const module = new SourceTextModule(api, { context, identifier: dto });
  const sources = {
    '@daibilet/db': { prisma: {
      city: { findFirst: async () => { counts.cityReads++; if (cityGate) await cityGate; return null; } },
      region: { findFirst: async () => { counts.regionReads++; return null; } },
    } },
    './destination-pdp-policy.js': { readPublishedDestinationPdp: unavailable },
    './public-venue-read.js': {
      publicVenueHubRows: async () => { counts.venueWarm++; return []; },
      readPreparedCityVenueScope: () => venue && now < venue.expiresAt ? venue : null,
      resolvePublicVenuesForSessions: unavailable,
      publicPublishedVenuesByCityId: unavailable,
      mergeCityPageVenues: unavailable,
    },
    './public-destination.js': {
      buildCityHubSeoTitle: unavailable,
      buildPublicDestinationRowsFromSessions: () => [],
      canonicalCitySlug: (slug) => slug,
      countDistinctSessionVenues: unavailable,
      destinationPrepositional: unavailable,
      lookupDestinationCatalogSessions: (_slug, _normalized, rows) => {
        assert.equal(rows.length, 0, 'indexed miss must not scan the national array');
        return [];
      },
      matchStandaloneCityBySlug: () => null,
      publicDestinationFromSession: unavailable,
    },
    './public-city-landings.js': { buildPublicLandings: unavailable },
    './db.js': { createDb: () => ({}) },
    './public-catalog.dto.js': {
      getPublicCatalogSessions: unavailable,
      getPublicCatalogSessionsSoft: async () => { counts.catalogWarm++; return []; },
      readPreparedCityCatalogIndex: () => catalog && now < catalog.expiresAt ? catalog : null,
      resolveCatalogSessionsByDestinationKeys: unavailable,
    },
    './public-city-readiness.js': { CitySnapshotUnavailable },
    './public-catalog-list-item.js': { toPublicCatalogListItem: unavailable },
    './city-hub-session-rank.js': { pickCityHubFeedSessions: unavailable },
    './project-root.js': { resolveProjectRoot: () => repo },
    './region-hub.js': {
      buildRegionHubEnrichment: unavailable,
      buildCityRegionNearby: unavailable,
      findRegionHubByCenterCity: unavailable,
      clearRegionHubCaches: () => {},
    },
  };
  await module.link((spec) => {
    const record = sources[spec];
    if (!record) throw new Error('Unmapped city DTO import: ' + spec);
    return new SyntheticModule(Object.keys(record), function () {
      for (const [key, value] of Object.entries(record)) this.setExport(key, value);
    }, { context, identifier: spec });
  });
  await module.evaluate();
  const { buildPublicCityDto: read, warmPreparedCityHubSources: warm, clearPublicCityDtoCache: invalidate } = module.namespace;
  return {
    read, warm, invalidate, counts,
    adopt(epoch, ttl = 30 * 60_000) {
      catalog = { identity: { epoch }, expiresAt: now + ttl, resolve(keys) { counts.keys.push([...keys]); return []; } };
    },
    publishVenue(epoch, ttl = FIVE_MINUTES) { venue = { identity: { epoch }, expiresAt: now + ttl, resolve: unavailable }; },
    tick(ms) { now += ms; },
    holdCityRead() {
      let release; cityGate = new Promise((resolve) => { release = resolve; }); return release;
    },
    reject: (promise) => assert.rejects(promise, CitySnapshotUnavailable),
  };
}

test('cold, missing venue, and directory for wrong catalog epoch fail closed', async () => {
  const f = await fixture();
  await f.reject(f.read('ghost'));
  f.adopt(1);
  await f.reject(f.read('ghost'));
  f.publishVenue(1);
  await f.reject(f.read('ghost'));
  await f.warm();
  assert.equal(await f.read('ghost'), null); // ready but unknown: clean 404 at handler
  assert.equal(f.counts.cityReads, 1);
  f.adopt(2);
  f.publishVenue(2);
  await f.reject(f.read('ghost'));
  await f.warm();
  assert.equal(await f.read('ghost'), null);
  assert.equal(f.counts.cityReads, 2, 'old page cache must not attach to the new epoch');
  assert.equal(f.counts.catalogWarm, 2);
});

test('exact venue TTL expiry rejects even with live catalog; stale warm result is not readiness', async () => {
  const f = await fixture();
  f.adopt(1);
  f.publishVenue(1);
  await f.warm();
  assert.equal(await f.read('ghost'), null);
  f.tick(FIVE_MINUTES - 1);
  assert.equal(await f.read('ghost'), null);
  f.tick(1);
  await f.reject(f.read('ghost'));
  await f.warm(); // model old SWR returning stale rows without publishing new projection
  await f.reject(f.read('ghost'));
  f.publishVenue(1);
  assert.equal(await f.read('ghost'), null);
  assert.equal(f.counts.cityReads, 2);
});

test('same-city requests singleflight; each city checks only its own candidate keys', async () => {
  const f = await fixture();
  f.adopt(1); f.publishVenue(1); await f.warm();
  const release = f.holdCityRead();
  const a = f.read('ghost-a');
  const alsoA = f.read('ghost-a');
  const b = f.read('ghost-b');
  assert.equal(f.counts.cityReads, 0);
  await new Promise(setImmediate);
  assert.equal(f.counts.cityReads, 2);
  assert.equal(f.counts.regionReads, 2);
  assert.deepEqual(f.counts.keys.map((keys) => [...new Set(keys)]), [['ghost-a'], ['ghost-b']]);
  release();
  assert.deepEqual(await Promise.all([a, alsoA, b]), [null, null, null]);
  assert.equal(f.counts.catalogWarm, 1, 'indexed reads must not reload the catalog');
  assert.equal(f.counts.venueWarm, 1, 'indexed reads must not rebuild the national venue hub');
});

test('in-flight result is rejected when its catalog or venue identity changes', async () => {
  for (const change of [(f) => f.adopt(2), (f) => f.publishVenue(2)]) {
    const f = await fixture();
    f.adopt(1); f.publishVenue(1); await f.warm();
    const release = f.holdCityRead();
    const request = f.read('ghost');
    const rejected = f.reject(request);
    await new Promise(setImmediate);
    change(f); release();
    await rejected;
    await f.warm();
    assert.equal(await f.read('ghost'), null);
    assert.equal(f.counts.cityReads, 2);
  }
});

test('soft invalidation refreshes cache for the same identity without broad request reads', async () => {
  const f = await fixture();
  f.adopt(1); f.publishVenue(1); await f.warm();
  assert.equal(await f.read('ghost'), null);
  f.invalidate();
  assert.equal(await f.read('ghost'), null); // last good scoped result while rebuild runs
  await new Promise(setImmediate);
  assert.equal(f.counts.cityReads, 2);
  assert.equal(f.counts.catalogWarm, 1);
  assert.equal(f.counts.venueWarm, 1);
});
