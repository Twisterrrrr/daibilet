import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicReadStackWarmer } from './public-warmup.js';

test('always warms typed catalog and venue list handlers, plus enabled city read model', async () => {
  const calls: string[] = [];
  const warm = createPublicReadStackWarmer({
    flags: { catalog: true, city: true, event: true, venue: false },
    buildCatalog: async () => {
      calls.push('catalog');
      return { total: 2 };
    },
    buildDestinations: async () => calls.push('destinations'),
    buildVenues: async () => calls.push('venues'),
  });

  const result = await warm('test');

  assert.deepEqual(calls, ['catalog', 'venues', 'destinations']);
  assert.equal(result?.catalogWarmed, true);
  assert.equal(result?.events, 2);
  assert.equal(result?.destinationsWarmed, true);
  assert.equal(result?.venuesWarmed, true);
});

test('warms mandatory public list handlers even when all PDP feature flags are disabled', async () => {
  const calls: string[] = [];
  const warm = createPublicReadStackWarmer({
    flags: { catalog: false, city: false, event: false, venue: false },
    buildCatalog: async () => { calls.push('catalog'); },
    buildDestinations: async () => { calls.push('destinations'); },
    buildVenues: async () => { calls.push('venues'); },
  });

  const result = await warm('disabled-pdps');
  assert.deepEqual(calls, ['catalog', 'venues']);
  assert.equal(result?.catalogWarmed, true);
  assert.equal(result?.venuesWarmed, true);
  assert.equal(result?.destinationsWarmed, false);
});
