import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildVenueCatalogSearchParams, canReuseInitialVenueCatalogPage, venueCatalogCacheKey } from './venue-catalog-feed.ts';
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
});
