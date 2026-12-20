import assert from 'node:assert/strict';
import test from 'node:test';

import { buildCatalogApiSearchParams } from '../server/catalog-query';
import { buildCatalogHref, setNewYearCatalogFilter } from './catalog-url';

test('New Year uses the shared landing filter and preserves city, sorting and dates', () => {
  const selected = setNewYearCatalogFilter({
    city: 'kazan', date: 'evening', category: 'SHOW', sort: 'price_asc', page: 3,
    excludeLanding: ['new-year', 'river-cruises'],
  }, true);
  const query = new URL(buildCatalogHref(selected), 'https://daibilet.ru').searchParams;
  assert.equal(query.get('landing'), 'new-year');
  assert.equal(query.get('city'), 'kazan');
  assert.equal(query.get('date'), 'evening');
  assert.equal(query.get('category'), 'SHOW');
  assert.equal(query.get('excludeLanding'), 'river-cruises');
  assert.equal(query.has('page'), false);
  assert.equal(query.get('sort'), 'price_asc');
  const api = buildCatalogApiSearchParams(selected, 1);
  assert.equal(api.get('landing'), 'new-year');
  assert.equal(api.get('city'), 'kazan');
});

test('clearing New Year preserves independent filters and does not clear another theme', () => {
  const other = { landing: 'standup', page: 2 };
  assert.equal(setNewYearCatalogFilter(other, false), other);
  assert.deepEqual(setNewYearCatalogFilter({ city: 'kazan', landing: 'new-year', minPrice: 100 }, false), {
    city: 'kazan', landing: undefined, minPrice: 100, page: undefined, excludeLanding: undefined,
  });
});
