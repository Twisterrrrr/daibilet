import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePlacesReadParity } from './check-places-persisted-read-parity.mjs';

const baseline = ['places:list', 'venues:list', 'locations:list', 'places:pdp', 'venues:pdp', 'locations:pdp', 'places:sitemap'].map((context, i) => ({
  context, id: i === 2 || i === 5 ? 'park' : 'museum',
  kind: i === 2 || i === 5 ? 'park' : 'museum', family: i === 2 || i === 5 ? 'location' : 'institution',
  canonical: i === 2 || i === 5 ? '/locations/park' : '/venues/museum',
  placeType: null, placeSubtype: null, hubEligible: true, scale: null, logistics: null,
}));
const candidate = () => baseline.map(row => ({ ...row, classifiedBy: 'persisted' }));

test('accepts unchanged legacy cards without editorial placeType', () => {
  assert.equal(validatePlacesReadParity(baseline, candidate()).status, 'GO');
});

test('blocks URL/type drift, incomplete route coverage and unproven read source', () => {
  const after = candidate();
  after[0] = { ...after[0], canonical: '/places/museums/museum', classifiedBy: 'derived', kind: 'attraction' };
  after.pop();
  const result = validatePlacesReadParity(baseline.slice(0,-1), after);
  assert.equal(result.status, 'HOLD');
  assert.deepEqual(new Set(result.failures.map(row => row.problem)), new Set(['missing-route', 'field-drift', 'unproven-persisted-read']));
});

test('one persisted kind cannot cover divergent old contexts silently', () => {
  const rows = baseline.map(row => ({ ...row }));
  rows[0].kind = 'attraction';
  const result = validatePlacesReadParity(rows, candidate());
  assert.ok(result.failures.some(row => row.problem === 'unresolved-effective-kind'));
});