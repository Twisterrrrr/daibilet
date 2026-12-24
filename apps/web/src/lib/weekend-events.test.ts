import assert from 'node:assert/strict';
import test from 'node:test';

import { mergeWeekendCatalogRows, splitCatalogItemsByWeekend, type WeekendCatalogLike } from './weekend-events.ts';
import { resolveWeekendWindows } from './weekend-window.ts';

/**
 * «На выходных» block split: membership is decided in the city time zone from
 * each session start, not from the server-side catalog day filter.
 */

const NOW = new Date('2026-12-22T10:00:00+03:00');
const windows = resolveWeekendWindows(NOW, 'Europe/Moscow');

function item(partial: Partial<WeekendCatalogLike> & { id: string }): WeekendCatalogLike {
  return {
    startsAt: null,
    vacant: null,
    upcomingSlots: null,
    eventPageSlug: null,
    // Production list rows always carry a purchase link and readiness flag; the
    // shared purchase rules treat a row without them as blocked.
    purchaseReady: true,
    purchaseUrl: 'https://widget.example/event',
    ...partial,
  };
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

// ---------------------------------------------------------------------------
// QA 2026-12-23 (PR-4): false card date, sold-out slot, twin pages
// ---------------------------------------------------------------------------

test('QA: the card is re-pointed at the weekend slot instead of the weekday representative', () => {
  const result = splitCatalogItemsByWeekend(
    [
      item({
        id: 'weekday-primary',
        eventPageSlug: 'vysotka',
        startsAt: '2026-12-24T15:30:00+03:00',
        dateLabel: 'чт, 24 дек.',
        timeLabel: '18:30',
        vacant: 12,
        upcomingSlots: [{ startsAt: '2026-12-26T17:00:00+03:00' }],
      }),
    ],
    windows,
    NOW,
  );
  assert.equal(result.current.length, 1);
  const card = result.current[0];
  assert.equal(card.startsAt, '2026-12-26T17:00:00+03:00');
  assert.ok(String(card.dateLabel).includes('26'), `dateLabel must name the weekend day, got ${card.dateLabel}`);
  assert.equal(card.timeLabel, '17:00');
  assert.deepEqual(
    (card.upcomingSlots || []).map((slot) => slot.startsAt),
    ['2026-12-26T17:00:00+03:00'],
    'only window slots stay on the card',
  );
});

test('QA: a sold-out representative slot does not hide a live weekend slot', () => {
  const result = splitCatalogItemsByWeekend(
    [
      item({
        id: 'sold-out-primary',
        eventPageSlug: 'shikarnyi-novyj-god',
        startsAt: '2026-12-25T10:00:00+03:00',
        vacant: 0,
        upcomingSlots: [{ startsAt: '2026-12-26T10:00:00+03:00' }],
      }),
    ],
    windows,
    NOW,
  );
  assert.deepEqual(result.current.map((row) => row.id), ['sold-out-primary']);
  assert.equal(result.current[0].startsAt, '2026-12-26T10:00:00+03:00');
  assert.equal(result.current[0].vacant, null, 'slot-level availability is unknown, not «sold out»');
});

test('QA: a Teplohod row with vacant = 0 stays visible (its widget does not report availability)', () => {
  const result = splitCatalogItemsByWeekend(
    [
      item({
        id: 'evt_tep_1580',
        eventPageSlug: 'diskotetka-mix',
        startsAt: '2026-12-27T18:00:00+03:00',
        vacant: 0,
        purchaseUrl: 'https://teplohod.info/widget/1580',
      }),
    ],
    windows,
    NOW,
  );
  assert.deepEqual(result.current.map((row) => row.id), ['evt_tep_1580']);
});

test('QA: twin EventPages for the same show at the same place and time collapse into one card', () => {
  const result = splitCatalogItemsByWeekend(
    [
      item({
        id: 'twin-a',
        title: 'Твоя Москва',
        venue: 'Творческое пространство "Театр+кино"',
        eventPageSlug: 'tvoya-moskva-2',
        startsAt: '2026-12-26T19:00:00+03:00',
      }),
      item({
        id: 'twin-b',
        title: 'Твоя Москва',
        venue: 'Творческое пространство "Театр+кино"',
        eventPageSlug: 'tvoya-moskva-3',
        startsAt: '2026-12-26T19:00:00+03:00',
      }),
    ],
    windows,
    NOW,
  );
  assert.equal(result.current.length, 1, 'one card for one show, not two');
});

test('QA: different shows with the same title at the same time stay separate', () => {
  const result = splitCatalogItemsByWeekend(
    [
      item({
        id: 'moscow-a',
        title: 'Твоя Москва',
        venueSlug: 'venue-a',
        eventPageSlug: 'page-a',
        startsAt: '2026-12-26T19:00:00+03:00',
      }),
      item({
        id: 'moscow-b',
        title: 'Твоя Москва',
        venueSlug: 'venue-b',
        eventPageSlug: 'page-b',
        startsAt: '2026-12-26T19:00:00+03:00',
      }),
    ],
    windows,
    NOW,
  );
  assert.equal(result.current.length, 2);
});

// ---------------------------------------------------------------------------
// QA 2026-12-24 (PR-4): the same row id from both padded window ranges
// ---------------------------------------------------------------------------

test('QA: rows with the same id from both window ranges are merged, not first-wins', () => {
  const merged = mergeWeekendCatalogRows([
    // Current-window response: the buffered Friday slot only.
    item({
      id: 'shared',
      eventPageSlug: 'shared-event',
      startsAt: '2026-12-25T19:00:00+03:00',
      vacant: 5,
      upcomingSlots: [{ startsAt: '2026-12-25T19:00:00+03:00' }],
    }),
    // Next-window response: the real next-Saturday slot.
    item({
      id: 'shared',
      eventPageSlug: 'shared-event',
      startsAt: '2026-12-25T19:00:00+03:00',
      vacant: 5,
      upcomingSlots: [{ startsAt: '2027-01-02T19:00:00+03:00' }],
    }),
  ]);
  assert.equal(merged.length, 1);
  assert.deepEqual(
    merged[0].upcomingSlots?.map((slot) => slot.startsAt),
    ['2026-12-25T19:00:00+03:00', '2027-01-02T19:00:00+03:00'],
    'slot previews from both responses are unioned and sorted',
  );
});

test('QA: an event whose only weekend-valid slot came from the second range still lands in the next block', () => {
  const merged = mergeWeekendCatalogRows([
    item({
      id: 'shared',
      eventPageSlug: 'shared-event',
      startsAt: '2026-12-25T19:00:00+03:00',
      upcomingSlots: [{ startsAt: '2026-12-25T19:00:00+03:00' }],
    }),
    item({
      id: 'shared',
      eventPageSlug: 'shared-event',
      startsAt: '2026-12-25T19:00:00+03:00',
      upcomingSlots: [{ startsAt: '2027-01-02T19:00:00+03:00' }],
    }),
  ]);
  const result = splitCatalogItemsByWeekend(merged, windows, NOW);
  assert.equal(result.current.length, 0, 'Friday 25 Dec is outside the current window');
  assert.deepEqual(result.next.map((row) => row.id), ['shared']);
  assert.equal(result.next[0].startsAt, '2027-01-02T19:00:00+03:00');
});

test('QA: merging keeps different rows apart', () => {
  const merged = mergeWeekendCatalogRows([
    item({ id: 'a', eventPageSlug: 'page-a', startsAt: '2026-12-26T10:00:00+03:00' }),
    item({ id: 'b', eventPageSlug: 'page-b', startsAt: '2026-12-26T11:00:00+03:00' }),
  ]);
  assert.deepEqual(merged.map((row) => row.id).sort(), ['a', 'b']);
});

test('QA: the card buys the matched slot, not the representative purchaseUrl', () => {
  const result = splitCatalogItemsByWeekend(
    [
      item({
        id: 'slot-url',
        eventPageSlug: 'slot-url',
        startsAt: '2026-12-24T19:00:00+03:00',
        purchaseUrl: 'https://widget.example/rep-slot',
        upcomingSlots: [
          { startsAt: '2026-12-26T19:00:00+03:00', purchaseUrl: 'https://widget.example/sat-slot' },
        ],
      }),
    ],
    windows,
    NOW,
  );
  assert.equal(result.current.length, 1);
  const card = result.current[0];
  assert.equal(card.startsAt, '2026-12-26T19:00:00+03:00');
  assert.equal(card.purchaseUrl, 'https://widget.example/sat-slot');
  assert.equal(card.upcomingSlots?.[0]?.purchaseUrl, 'https://widget.example/sat-slot');
});

test('QA: a matched slot without its own link never borrows the representative session link', () => {
  const result = splitCatalogItemsByWeekend(
    [
      item({
        id: 'plain-url',
        eventPageSlug: 'plain-url',
        startsAt: '2026-12-24T19:00:00+03:00',
        purchaseUrl: 'https://widget.example/rep',
        upcomingSlots: [{ startsAt: '2026-12-26T19:00:00+03:00' }],
      }),
    ],
    windows,
    NOW,
  );
  assert.equal(result.current[0].startsAt, '2026-12-26T19:00:00+03:00');
  assert.equal(
    result.current[0].purchaseUrl,
    null,
    'the representative session link would open the wrong show',
  );
});

test('QA: a weekend slot that IS the representative keeps its own link', () => {
  const result = splitCatalogItemsByWeekend(
    [
      item({
        id: 'primary-slot',
        eventPageSlug: 'primary-slot',
        startsAt: '2026-12-26T19:00:00+03:00',
        purchaseUrl: 'https://widget.example/sat',
      }),
    ],
    windows,
    NOW,
  );
  assert.equal(result.current[0].purchaseUrl, 'https://widget.example/sat');
});
