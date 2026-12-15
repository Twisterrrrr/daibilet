import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { applyPendingPlaceTypeCompatibility, verifyPendingPlaceTypeManifest } from './public-place-type-compat.js';

function fixture() {
  const assign = [
    { id: 'place-a', type: 'MUSEUM', sub: null },
    { id: 'place-b', type: 'ENTERTAINMENT', sub: 'planetarium' },
  ];
  const digest = createHash('sha256').update(JSON.stringify(assign)).digest('hex');
  return { schema: 1, scope: 'typeOnlyNoPublicationNoUrlChanges', digest, assign };
}

test('a verified Places manifest masks only exact staged values', () => {
  const pending = verifyPendingPlaceTypeManifest(fixture());
  const staged = { id: 'place-a', placeType: 'MUSEUM', placeSubtype: null, marker: true };
  const edited = { ...staged, placeType: 'THEATRE' };
  assert.deepEqual(applyPendingPlaceTypeCompatibility(staged, pending), {
    ...staged, placeType: null, placeSubtype: null,
  });
  assert.equal(applyPendingPlaceTypeCompatibility(edited, pending), edited);
});

test('a changed or truncated Places manifest is rejected even when structurally valid', () => {
  const original = fixture();
  const changed = structuredClone(original);
  changed.assign[0].type = 'THEATRE';
  assert.throws(() => verifyPendingPlaceTypeManifest(changed), /digest does not match/);
  assert.throws(() => verifyPendingPlaceTypeManifest({ ...original, assign: original.assign.slice(0, 1) }), /digest does not match/);
  assert.throws(() => verifyPendingPlaceTypeManifest({ ...original, digest: undefined }), /digest does not match/);
});
