import assert from 'node:assert/strict';
import test from 'node:test';

import { splitCatalogItemsByWeekend, type WeekendCatalogLike } from './weekend-events.ts';
import { resolveWeekendWindows } from './weekend-window.ts';

/**
 * «На выходных» block split: membership is decided in the city time zone from
 * each session start, not from the server-side catalog day filter.
 */

const NOW = new Date('2026-12-22T10:00:00+03:00');
const windows = resolveWeekendWindows(NOW, 'Europe/Moscow');

function item(partial: Partial<WeekendCatalogLike> & { id: string }): WeekendCatalogLike {
  return { startsAt: null, vacant: null, upcomingSlots: null, eventPageSlug: null, ...partial };
}

test('sessions land in the matching weekend bucket and are sorted by start', () => {
  const result = splitCatalogItemsByWeekend(
    [
      item({ id: 'sun', startsAt: '2026-12-27T17:00:00+03:00' }),
      item({ id: 'sat', startsAt: '2026-12-26T12:00:00+03:00' }),
      item({ id: 'midweek', startsAt: '2026-12-28T12:00:00+03:00' }),
      item({ id: 'next-sat', startsAt: '2027-01-02T14:00:00+03:00' }),
    ],
    windows,
    NOW,
  );
  assert.deepEqual(result.current.map((row) => row.id), ['sat', 'sun']);
  assert.deepEqual(result.next.map((row) => row.id), ['next-sat']);
});

test('a row with slots in both weekends is shown once, in the nearest weekend', () => {
  const result = splitCatalogItemsByWeekend(
    [
      item({
        id: 'both',
        startsAt: '2027-01-02T14:00:00+03:00',
        upcomingSlots: [
          { startsAt: '2026-12-26T12:00:00+03:00', vacant: 4 },
          { startsAt: '2027-01-02T14:00:00+03:00', vacant: 4 },
        ],
      }),
    ],
    windows,
    NOW,
  );
  assert.deepEqual(result.current.map((row) => row.id), ['both']);
  assert.deepEqual(result.next, []);
});

test('duplicate catalog rows for one event collapse into a single card', () => {
  const result = splitCatalogItemsByWeekend(
    [
      item({ id: 'row-b', eventPageSlug: 'same-event', startsAt: '2026-12-26T18:00:00+03:00' }),
      item({ id: 'row-a', eventPageSlug: 'same-event', startsAt: '2026-12-26T10:00:00+03:00' }),
    ],
    windows,
    NOW,
  );
  assert.equal(result.current.length, 1);
  assert.equal(result.current[0].id, 'row-a');
});

test('open-date rows without a concrete start do not belong to a weekend', () => {
  const result = splitCatalogItemsByWeekend([item({ id: 'open-date', startsAt: null })], windows, NOW);
  assert.deepEqual(result.current, []);
  assert.deepEqual(result.next, []);
});

test('sold-out rows are dropped and a live slot keeps the row', () => {
  const result = splitCatalogItemsByWeekend(
    [
      item({ id: 'sold-out', startsAt: '2026-12-26T12:00:00+03:00', vacant: 0 }),
      item({
        id: 'one-live-slot',
        startsAt: '2026-12-26T10:00:00+03:00',
        upcomingSlots: [
          { startsAt: '2026-12-26T10:00:00+03:00', vacant: 0 },
          { startsAt: '2026-12-27T10:00:00+03:00', vacant: 3 },
        ],
      }),
    ],
    windows,
    NOW,
  );
  assert.deepEqual(result.current.map((row) => row.id), ['one-live-slot']);
});

test('a session that already started on Saturday is not shown again', () => {
  const saturdayEvening = new Date('2026-12-26T15:00:00+03:00');
  const saturdayWindows = resolveWeekendWindows(saturdayEvening, 'Europe/Moscow');
  const result = splitCatalogItemsByWeekend(
    [
      item({ id: 'past-today', startsAt: '2026-12-26T12:00:00+03:00' }),
      item({ id: 'later-today', startsAt: '2026-12-26T18:00:00+03:00' }),
    ],
    saturdayWindows,
    saturdayEvening,
  );
  assert.deepEqual(result.current.map((row) => row.id), ['later-today']);
});

test('the same instant is placed by the city time zone', () => {
  const instant = new Date('2026-12-27T14:00:00Z');
  const moscowWindows = resolveWeekendWindows(instant, 'Europe/Moscow');
  const vladivostokWindows = resolveWeekendWindows(instant, 'Asia/Vladivostok');
  const row = item({ id: 'row', startsAt: instant.toISOString() });

  assert.equal(splitCatalogItemsByWeekend([row], moscowWindows, instant).current.length, 1);
  const vladivostok = splitCatalogItemsByWeekend([row], vladivostokWindows, instant);
  assert.equal(vladivostok.current.length, 0);
  assert.equal(vladivostok.next.length, 0);
});

test('a session that starts after midnight in its own zone stays in its own weekend', () => {
  // 2026-12-26 21:30 UTC = Sunday 27 Dec in Kaliningrad (UTC+2) and Moscow (UTC+3).
  const instant = new Date('2026-12-26T21:30:00Z');
  const kaliningrad = resolveWeekendWindows(instant, 'Europe/Kaliningrad');
  const row = item({ id: 'late', startsAt: instant.toISOString() });
  const result = splitCatalogItemsByWeekend([row], kaliningrad, instant);
  assert.equal(result.current.length, 1);
});
