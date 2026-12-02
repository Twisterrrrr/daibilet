import assert from 'node:assert/strict';
import test from 'node:test';
import {
  seasonalSlots,
  slotsForDate,
  slotsForDateRange,
  groupEvents,
} from './preview-data';
import type { PreviewEvent, PreviewSlot } from './preview-data';

function makeEvent(overrides: Partial<PreviewEvent> = {}): PreviewEvent {
  return {
    id: 'evt-1',
    title: 'Тестовое мероприятие',
    city: 'Москва',
    timeZone: 'Europe/Moscow',
    venue: 'Тестовая площадка',
    purchaseReady: true,
    purchaseUrl: 'https://example.com/widget',
    startsAt: '',
    dateLabel: '',
    timeLabel: '',
    timeBucket: 'day',
    category: 'Концерты',
    tags: [],
    upcomingSlots: [],
    ...overrides,
  };
}

function slot(startsAt: string, purchaseUrl?: string): PreviewSlot {
  return {
    id: `slot-${startsAt}`,
    eventId: 'evt-1',
    startsAt,
    purchaseUrl,
    timeZone: 'Europe/Moscow',
  };
}

test('seasonalSlots returns all future slots, not just first 4', () => {
  const event = makeEvent({
    upcomingSlots: [
      slot('2026-12-20T10:00:00+03:00'),
      slot('2026-12-20T14:00:00+03:00'),
      slot('2026-12-21T10:00:00+03:00'),
      slot('2026-12-21T14:00:00+03:00'),
      slot('2026-12-22T10:00:00+03:00'), // 5th slot - beyond the old preview limit
      slot('2026-12-22T14:00:00+03:00'), // 6th slot
      slot('2026-12-23T10:00:00+03:00'), // 7th slot
      slot('2026-12-23T14:00:00+03:00'), // 8th slot
    ],
  });
  const slots = seasonalSlots(event, false);
  assert.equal(slots.length, 8, 'All 8 future slots should be returned for filtering');
});

test('slotsForDate finds a session beyond the first 4 slots', () => {
  const event = makeEvent({
    upcomingSlots: [
      slot('2026-12-20T10:00:00+03:00'),
      slot('2026-12-20T14:00:00+03:00'),
      slot('2026-12-21T10:00:00+03:00'),
      slot('2026-12-21T14:00:00+03:00'),
      slot('2026-12-22T18:00:00+03:00'), // 5th slot - on 22 Dec
    ],
  });
  const found = slotsForDate(event, '2026-12-22', false);
  assert.equal(found.length, 1, 'Should find the 5th slot on 2026-12-22');
  assert.equal(found[0]?.startsAt, '2026-12-22T18:00:00+03:00');
});

test('slotsForDateRange finds sessions beyond first 4', () => {
  const event = makeEvent({
    upcomingSlots: [
      slot('2026-12-20T10:00:00+03:00'),
      slot('2026-12-20T14:00:00+03:00'),
      slot('2026-12-21T10:00:00+03:00'),
      slot('2026-12-21T14:00:00+03:00'),
      slot('2026-12-22T18:00:00+03:00'),
    ],
  });
  const found = slotsForDateRange(event, '2026-12-22', '2026-12-22', false);
  assert.equal(found.length, 1, 'Should find the 5th slot in range');
  assert.equal(found[0]?.startsAt, '2026-12-22T18:00:00+03:00');
});

test('groupEvents preserves all slots for date-filtered groups', () => {
  const events = [
    makeEvent({
      id: 'evt-a',
      title: 'Концерт А',
      upcomingSlots: [
        slot('2026-12-20T10:00:00+03:00'),
        slot('2026-12-21T10:00:00+03:00'),
        slot('2026-12-22T10:00:00+03:00'),
        slot('2026-12-22T18:00:00+03:00'),
        slot('2026-12-23T10:00:00+03:00'),
      ],
    }),
  ];
  const grouped = groupEvents(events, { restrictToSeason: false, splitByDate: false });
  assert.equal(grouped.length, 1, 'Should produce one group');
  // The group should have all 5 slots, not just 4
  const singleGroup = grouped[0];
  assert.ok(singleGroup?.upcomingSlots);
  assert.ok(singleGroup.upcomingSlots.length >= 5, `Expected >=5 slots, got ${singleGroup.upcomingSlots.length}`);
});

test('groupEvents date-filtered group includes sessions beyond first 4', () => {
  const events = [
    makeEvent({
      id: 'evt-b',
      title: 'Концерт Б',
      upcomingSlots: [
        slot('2026-12-20T10:00:00+03:00'),
        slot('2026-12-20T14:00:00+03:00'),
        slot('2026-12-21T10:00:00+03:00'),
        slot('2026-12-21T14:00:00+03:00'),
        slot('2026-12-22T18:00:00+03:00'),
      ],
    }),
  ];
  const grouped = groupEvents(events, { restrictToSeason: false, splitByDate: true });
  const dec22Group = grouped.find((g) => g.groupKey?.includes('2026-12-22'));
  assert.ok(dec22Group?.upcomingSlots, 'Should have a group with slots for 2026-12-22');
  assert.ok(dec22Group.upcomingSlots.some((session) => session.startsAt === '2026-12-22T18:00:00+03:00'), 'Should include the 5th slot');
});
