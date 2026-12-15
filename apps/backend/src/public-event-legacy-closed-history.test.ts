import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeLegacyClosedEventHistory } from './public-event.dto.js';

const proof = {
  slug: 'published-page',
  primary: 'event-primary',
  lastSessionAt: '2026-12-14T17:00:00.000Z',
  purchaseUrlSource: 'offer',
};

test('closed history preserves only historical timestamp and offer provenance', () => {
  assert.deepEqual(decodeLegacyClosedEventHistory({
    ...proof, externalUrl: 'not returned', eventIds: ['not returned'],
  }, proof.slug, proof.primary), {
    lastSessionAt: new Date(proof.lastSessionAt), purchaseUrlSource: 'offer',
  });
  assert.equal(decodeLegacyClosedEventHistory({
    ...proof, purchaseUrlSource: null,
  }, proof.slug, proof.primary)?.purchaseUrlSource, null);
});

test('closed history rejects stale owner identity and malformed values', () => {
  assert.equal(decodeLegacyClosedEventHistory(proof, 'different-page', proof.primary), null);
  assert.equal(decodeLegacyClosedEventHistory(proof, proof.slug, 'different-primary'), null);
  for (const value of [null, [], { ...proof, lastSessionAt: '2026' }, {
    ...proof, purchaseUrlSource: 'http://invalid.invalid',
  }]) assert.equal(decodeLegacyClosedEventHistory(value, proof.slug, proof.primary), null);
});
