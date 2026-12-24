import assert from 'node:assert/strict';
import test from 'node:test';

import {
  VENUE_DTO_MAX_STALE_MS,
  needsVenueDtoRecheck,
  venueDtoGeneratedAtMs,
} from './venue-dto-cache-policy.ts';

test('venue DTO freshness probe triggers only after the stale bound', () => {
  const now = Date.parse('2026-12-24T08:00:00.000Z');
  const fresh = { generatedAt: '2026-12-24T07:55:00.000Z' };
  const stale = { generatedAt: '2026-12-24T07:45:00.000Z' };
  assert.equal(needsVenueDtoRecheck(fresh, now), false);
  assert.equal(needsVenueDtoRecheck(stale, now), true);
  assert.equal(venueDtoGeneratedAtMs(fresh), Date.parse(fresh.generatedAt));
  assert.equal(venueDtoGeneratedAtMs({ generatedAt: 'not-a-date' }), null);
  assert.equal(needsVenueDtoRecheck({}, now), false);
  assert.equal(needsVenueDtoRecheck(null, now), false);
  assert.equal(needsVenueDtoRecheck(stale, now + VENUE_DTO_MAX_STALE_MS), true);
});
