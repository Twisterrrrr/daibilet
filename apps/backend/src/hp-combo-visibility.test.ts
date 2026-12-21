
import assert from 'node:assert/strict';
import test from 'node:test';
import { isTemporaryHpComboListingExcluded } from './public-catalog-exclusions.ts';

const flag = 'DAIBILET_TEMP_HIDE_HP_COMBO';
const target = {
  groupKey: 'merge|harry-potter-spb|saint-petersburg|museum',
  venueId: 'venue_683e8e0935b8fc7a60f565d3',
};
test('temporary museum suppression is opt-in and only matches the grouped card at the exact venue', () => {
  const before = process.env[flag];
  try {
    delete process.env[flag];
    assert.equal(isTemporaryHpComboListingExcluded(target), false);
    process.env[flag] = '1';
    assert.equal(isTemporaryHpComboListingExcluded(target), true);
    assert.equal(isTemporaryHpComboListingExcluded({ ...target, venueId: 'other' }), false);
    assert.equal(isTemporaryHpComboListingExcluded({ ...target, groupKey: 'merge|another-combo|spb|museum' }), false);
    assert.equal(isTemporaryHpComboListingExcluded({ ...target, groupKey: 'harry-potter-spb' }), false);
    assert.equal(isTemporaryHpComboListingExcluded({ title: 'Harry Potter' }), false);
    process.env[flag] = '0';
    assert.equal(isTemporaryHpComboListingExcluded(target), false);
  } finally {
    if (before === undefined) delete process.env[flag]; else process.env[flag] = before;
  }
});
