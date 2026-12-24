import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { requireUsableDestinations } from './usable-destinations.ts';
import { matchDestination } from './selected-city.ts';

const city = { id: 'kazan', slug: 'kazan', name: 'Казань', type: 'city', events: 2, venues: 1, categories: [] };

test('cold HTTP 200 with an unconfirmed empty index cannot produce a missing city', () => {
  assert.throws(() => requireUsableDestinations({ destinations: [] }), /temporarily unavailable/);
});

test('rejects partial or malformed API data before the city lookup', () => {
  for (const data of [null, {}, { destinations: {}, complete: true },
    { destinations: [city], complete: false }, { destinations: [null], complete: true },
    { destinations: [{ ...city, slug: [] }] }, { destinations: [city], complete: 'yes' }]) {
    assert.throws(() => requireUsableDestinations(data), /incomplete/);
  }
});

test('valid data recovers the same city and preserves a true missing-city result', () => {
  const data = { destinations: [city] };
  const verified = requireUsableDestinations(data);
  assert.equal(verified, data);
  assert.equal(matchDestination(verified.destinations, 'kazan')?.slug, 'kazan');
  assert.equal(matchDestination(verified.destinations, 'definitely-not-a-city-z1'), null);
  assert.deepEqual(requireUsableDestinations({ complete: true, destinations: [] }).destinations, []);
});

test('the shared cache validates inside the producer, not after committing the result', () => {
  const source = readFileSync(new URL('../server/cached-public-surfaces.ts', import.meta.url), 'utf8');
  const start = source.indexOf('export const getCachedDestinations =');
  const end = source.indexOf('export async function getCachedVenuesCatalog', start);
  assert.ok(start >= 0 && end > start, 'shared directory reader declaration must exist');
  const reader = source.slice(start, end);
  assert.match(reader, /^export const getCachedDestinations = memoizeSuccessfulPublicRead\(async function getCachedDestinations\(\)\s*\{/);
  assert.match(reader, /return unstable_cache\(\s*async \(\)\s*=>\s*requireUsableDestinations\(\s*await fetchPublicApiJson<unknown>/);
  assert.match(reader, /\['public-destinations-v5-http',\s*apiBase\]/);
  assert.match(reader, /\)\(\);\s*\}\);\s*$/);
  assert.doesNotMatch(reader, /public-destinations-v4-http/);
  assert.match(reader, /revalidate:\s*86_400/);
});
