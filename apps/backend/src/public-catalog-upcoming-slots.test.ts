import assert from 'node:assert/strict';
import test from 'node:test';

import {
  mergeUpcomingCatalogSlots,
  pruneStartedUpcomingSlots,
  type CatalogUpcomingSlot,
} from './public-catalog-upcoming-slots.js';

function slot(startsAt: string, extra: Partial<CatalogUpcomingSlot> = {}): CatalogUpcomingSlot {
  return {
    startsAt,
    dateLabel: extra.dateLabel ?? startsAt.slice(0, 10),
    timeLabel: extra.timeLabel ?? startsAt.slice(11, 16),
    ...extra,
  };
}

test('pruneStartedUpcomingSlots drops slots that already started', () => {
  const now = Date.parse('2026-12-21T19:00:00Z');
  const slots = [
    slot('2026-12-21T09:00:00Z'),
    slot('2026-12-21T17:00:00Z'),
    // 10 minutes ago is still inside the 15-minute start grace used by the SQL gate.
    slot('2026-12-21T18:50:00Z'),
    slot('2026-12-22T04:00:00Z'),
  ];
  assert.deepEqual(
    pruneStartedUpcomingSlots(slots, now).map((item) => item.startsAt),
    ['2026-12-21T18:50:00Z', '2026-12-22T04:00:00Z'],
  );
  assert.deepEqual(pruneStartedUpcomingSlots(undefined, now), []);
});

test('mergeUpcomingCatalogSlots keeps fresh DB slots and future cached ones', () => {
  const now = Date.parse('2026-12-21T19:00:00Z');
  const cachedFuture = pruneStartedUpcomingSlots(
    [
      slot('2026-12-21T09:00:00Z'),
      slot('2026-12-21T19:30:00Z'),
      slot('2026-12-23T11:30:00Z'),
    ],
    now,
  );
  const hydrated = [slot('2026-12-22T04:00:00Z'), slot('2026-12-21T19:30:00Z')];
  assert.deepEqual(
    mergeUpcomingCatalogSlots(hydrated, cachedFuture, 10).map((item) => item.startsAt),
    ['2026-12-21T19:30:00Z', '2026-12-22T04:00:00Z', '2026-12-23T11:30:00Z'],
  );
  assert.deepEqual(
    mergeUpcomingCatalogSlots([], cachedFuture, 1).map((item) => item.startsAt),
    ['2026-12-21T19:30:00Z'],
  );
});

test('mergeUpcomingCatalogSlots collapses slots sharing the same local clock label', () => {
  const hydrated = [slot('2026-12-22T04:00:00Z', { dateLabel: '22 дек', timeLabel: '07:00' })];
  const sameInstant = [slot('2026-12-22T04:00:00.000Z', { dateLabel: '22 дек', timeLabel: '07:00' })];
  const sameClock = [slot('2026-12-22T04:00:30Z', { dateLabel: '22 дек', timeLabel: '07:00' })];
  assert.equal(mergeUpcomingCatalogSlots(hydrated, sameInstant, 4).length, 1);
  assert.equal(mergeUpcomingCatalogSlots(hydrated, sameClock, 4).length, 1);
});