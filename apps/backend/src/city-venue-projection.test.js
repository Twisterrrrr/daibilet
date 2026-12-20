import assert from 'node:assert/strict';
import test from 'node:test';
import { createCityVenueProjection } from './city-venue-projection.js';

test('scope keeps canonical order across merged IDs, aliases and overlapping matches', () => {
  const rows = [
    {id:'a', keys:['id:a','id:b','slug:shared']},
    {id:'c', keys:['id:c','slug:c']},
    {id:'x', keys:['id:x']},
    {id:'d', keys:['id:d','slug:shared']},
  ];
  const scope = createCityVenueProjection(rows, row=>row.keys);
  assert.deepEqual(scope.select(['id:d','slug:c','id:b','slug:shared','id:b']).map(row=>row.id), ['a','c','d']);
  assert.deepEqual(scope.select(['id:absent']), []);
});
