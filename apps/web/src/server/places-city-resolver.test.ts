import assert from 'node:assert/strict';
import test from 'node:test';

import type { PublicDestinationDto } from '@daibilet/contracts/public';
import { resolvePlacesCity } from './places-city-resolver';

const moscow: PublicDestinationDto = {
  id: 'city-moskva',
  slug: 'moskva',
  name: 'Москва',
  type: 'city',
  events: 1,
  venues: 1,
  categories: [],
};

test('city SSR resolves a healthy destination response', async () => {
  const result = await resolvePlacesCity('moskva', async () => ({ destinations: [moscow] }));
  assert.deepEqual(result, { kind: 'found', city: moscow, destinations: [moscow] });
});

test('an authoritative healthy list without the requested city is a real miss', async () => {
  const result = await resolvePlacesCity('unknown-city', async () => ({ destinations: [moscow] }));
  assert.deepEqual(result, { kind: 'missing' });
});

test('API failure is unavailable, never a city 404', async () => {
  const result = await resolvePlacesCity('moskva', async () => {
    throw new DOMException('request timed out', 'TimeoutError');
  });
  assert.equal(result.kind, 'unavailable');
  if (result.kind === 'unavailable') assert.equal((result.cause as Error).name, 'TimeoutError');
});

test('an invalid successful API payload is unavailable, not an empty city list', async () => {
  const result = await resolvePlacesCity('moskva', async () => ({ destinations: null }));
  assert.equal(result.kind, 'unavailable');
});

test('malformed destination entries are unavailable, never authoritative missing cities', async () => {
  for (const destinations of [[{}], [null], [{ ...moscow, type: 'planet' }]]) {
    const result = await resolvePlacesCity('moskva', async () => ({
      destinations: destinations as unknown as PublicDestinationDto[],
    }));
    assert.equal(result.kind, 'unavailable');
  }
});

test('city matching never substitutes another city when the requested slug is absent', async () => {
  const perm: PublicDestinationDto = {
    ...moscow,
    id: 'city-perm',
    slug: 'perm',
    name: 'Пермь',
  };
  const result = await resolvePlacesCity('moskva', async () => ({ destinations: [perm] }));
  assert.deepEqual(result, { kind: 'missing' });
});
