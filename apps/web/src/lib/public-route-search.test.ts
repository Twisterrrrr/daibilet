import assert from 'node:assert/strict';
import test from 'node:test';

import { searchReadyRoutes } from './public-route-search.ts';

test('searchReadyRoutes links a curated city route into My Day', () => {
  const matches = searchReadyRoutes('золотой треугольник', 'sankt-peterburg');

  assert.equal(matches[0]?.type, 'route');
  assert.equal(matches[0]?.label, 'Золотой треугольник / парадный центр');
  assert.match(matches[0]?.href || '', /^\/my-day\?route=spb-1&city=saint-petersburg$/);
  assert.match(matches[0]?.sublabel || '', /Санкт-Петербург/);
});

test('searchReadyRoutes scopes city queries and ignores short terms', () => {
  assert.deepEqual(searchReadyRoutes('з', 'sankt-peterburg'), []);
  assert.deepEqual(searchReadyRoutes('золотой треугольник', 'kazan'), []);
});
