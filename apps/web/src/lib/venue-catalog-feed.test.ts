import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildVenueCatalogSearchParams, canReuseInitialVenueCatalogPage, isConfirmedEmptyVenueCatalogPayload, venueCatalogCacheKey } from './venue-catalog-feed.ts';
import type { VenueCatalogFeedPage, VenueCatalogFeedQuery } from './venue-catalog-feed.ts';

describe('venue catalog subtype filters', () => {
  it('sends subtype to the API and includes it in the cache key', () => {
    const query = { city: 'moscow', type: 'gastro,bar,club_bar_restaurant', subtype: 'restaurant,cafe,bar', limit: 24 };
    const params = buildVenueCatalogSearchParams(query);
    assert.equal(params.get('city'), 'moscow');
    assert.equal(params.get('type'), 'gastro,bar,club_bar_restaurant');
    assert.equal(params.get('subtype'), 'restaurant,cafe,bar');
    const clubQuery = { city: 'moscow', subtype: 'club', limit: 24 };
    assert.equal(buildVenueCatalogSearchParams(clubQuery).get('subtype'), 'club');
    assert.notEqual(venueCatalogCacheKey(query), venueCatalogCacheKey({ city: 'moscow', subtype: 'restaurant', limit: 24 }));
  });
});

describe('Places SSR reuse', () => {
  const page = {
    page: 1,
    limit: 24,
    total: 2,
    venues: [{ id: 'p1' }, { id: 'p2' }] as VenueCatalogFeedPage['venues'],
  };
  const base: VenueCatalogFeedQuery = { family: 'all', sort: 'events', page: 1, limit: 24 };
  const city: VenueCatalogFeedQuery = { ...base, city: 'kazan' };
  const locations: VenueCatalogFeedQuery = { ...city, family: 'location' };

  it('reuses complete, matching global, city and family pages', () => {
    for (const query of [base, city, locations, { ...city, family: 'institution' } as const]) {
      assert.equal(canReuseInitialVenueCatalogPage(page, venueCatalogCacheKey(query), query), true);
    }
  });

  it('never reuses the SSR shell as a filtered, searched, sorted or paginated result', () => {
    const key = venueCatalogCacheKey(locations);
    const changes: VenueCatalogFeedQuery[] = [
      { city: 'moscow' }, { family: 'institution' }, { type: 'museum' },
      { subtype: 'park' }, { scale: 'museum' }, { logistics: 'walking' },
      { q: 'kazan' }, { hasEvents: true }, { sort: 'asc' },
      { page: 2 }, { cursor: 'next' }, { limit: 48 }, { counts: false },
    ];
    for (const change of changes) {
      assert.equal(canReuseInitialVenueCatalogPage(page, key, { ...locations, ...change }), false);
    }
  });

  it('preserves retry for empty data and requires complete city/family counts', () => {
    const key = venueCatalogCacheKey(locations);
    assert.equal(canReuseInitialVenueCatalogPage({ ...page, venues: [] }, key, locations), false);
    assert.equal(canReuseInitialVenueCatalogPage({ ...page, page: 2 }, key, locations), false);
    assert.equal(canReuseInitialVenueCatalogPage({ ...page, limit: 48 }, key, locations), false);
    assert.equal(canReuseInitialVenueCatalogPage(page, '', locations), false);
    const pending = { ...page, countsPending: true };
    assert.equal(canReuseInitialVenueCatalogPage(pending, key, locations), false);
    assert.equal(canReuseInitialVenueCatalogPage(pending, venueCatalogCacheKey(base), base, true), true);
  });
  it('accepts an explicitly confirmed empty city response only for the matching URL', () => {
    const payload = {
      generatedAt: '2026-12-15T00:00:00Z',
      page: 1, limit: 24, total: 0, venues: [], hasMore: false, nextCursor: null,
      stats: { venues: 0, venuesWithEvents: 0, events: 0, cities: {}, types: {} },
    };
    assert.equal(isConfirmedEmptyVenueCatalogPayload(payload), true);
    assert.equal(isConfirmedEmptyVenueCatalogPayload({ ...payload, stats: undefined }), false);
    assert.equal(isConfirmedEmptyVenueCatalogPayload({ ...payload, total: 5 }), false);
    assert.equal(isConfirmedEmptyVenueCatalogPayload({ ...payload, hasMore: true }), false);
    const page = { ...payload, countsPending: true };
    const key = venueCatalogCacheKey(locations);
    assert.equal(canReuseInitialVenueCatalogPage(page, key, locations, false, true), true);
    assert.equal(canReuseInitialVenueCatalogPage(page, key, locations, false, false), false);
    assert.equal(canReuseInitialVenueCatalogPage(page, key, { ...locations, type: 'museum' }, false, true), false);
  });

});

describe('opt-in strict Places city requests', () => {
  it('reuses a complete exact-city SSR page 2, without reusing it for page 1 or a legacy feed', () => {
    const exact: VenueCatalogFeedQuery = { city: 'moskva', geoScope: 'city', page: 2, limit: 24 };
    const second = { page: 2, limit: 24, total: 48, venues: [{ id: 'second' }] as VenueCatalogFeedPage['venues'] };
    const key = venueCatalogCacheKey(exact);
    assert.equal(canReuseInitialVenueCatalogPage(second, key, exact), true);
    assert.equal(canReuseInitialVenueCatalogPage(second, key, { ...exact, page: 1 }), false);
    assert.equal(canReuseInitialVenueCatalogPage(second, key, { ...exact, geoScope: undefined }), false);
  });

  it('keeps the exact city cutoff when sorting, filtering or requesting the next page', () => {
    const strict: VenueCatalogFeedQuery = { city: 'moskva', geoScope: 'city', page: 2, family: 'institution', sort: 'asc', q: 'museum', limit: 24 };
    const params = buildVenueCatalogSearchParams(strict);
    assert.equal(params.get('city'), 'moskva');
    assert.equal(params.get('geoScope'), 'city');
    assert.equal(params.get('exactPlacesCity'), '1');
    assert.equal(params.get('page'), '2');
    assert.equal(params.get('sort'), 'asc');
    const ordinary = { ...strict, geoScope: undefined };
    assert.equal(buildVenueCatalogSearchParams(ordinary).get('exactPlacesCity'), null);
    assert.notEqual(venueCatalogCacheKey(ordinary), venueCatalogCacheKey(strict));
  });
});
