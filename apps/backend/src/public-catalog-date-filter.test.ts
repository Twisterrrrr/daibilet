import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { prisma } from '@daibilet/db';
import { getLocalDateParts } from './city-timezone.js';
import { buildConditionalCatalogFacets, loadPublicCatalogDateRangeSlots } from './public-catalog.dto.js';

import {
  findCatalogGroupsWithDateRangeSlots,
  matchesCatalogDayRange,
  sessionMatchesCatalogDayRange,
  sessionMatchesCatalogPresetDate,
} from './public-catalog-date-filter.js';
import type { PublicSessionDto } from './types/public.js';

test('date-range SQL finds matching slots attached to the 13th and 100th Event IDs', async () => {
  const prefix = `date-range-${randomUUID()}`;
  const eventIds = Array.from({ length: 100 }, (_, index) => `${prefix}-${index + 1}`);
  const matchingStartsAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const otherDayStartsAt = new Date(matchingStartsAt.getTime() + 48 * 60 * 60 * 1000);
  const date = getLocalDateParts(matchingStartsAt, 'Asia/Vladivostok');
  assert.ok(date);
  const day = `${date.year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;

  try {
    await prisma.event.createMany({
      data: eventIds.map((id, index) => ({
        id,
        title: `Range fixture ${index + 1}`,
        slug: `${prefix}-${index + 1}`,
        kind: 'RECURRING',
      })),
    });
    await prisma.eventSession.createMany({
      data: [
        { id: `${prefix}-session-1`, eventId: eventIds[0]!, startsAt: otherDayStartsAt, sourceStatus: 'PUBLIC' },
        { id: `${prefix}-session-13`, eventId: eventIds[12]!, startsAt: matchingStartsAt, sourceStatus: 'PUBLIC' },
        { id: `${prefix}-session-100`, eventId: eventIds[99]!, startsAt: matchingStartsAt, sourceStatus: 'PUBLIC' },
      ],
    });

    const rows = await loadPublicCatalogDateRangeSlots(
      [{ id: eventIds[0]!, groupEventIds: eventIds, city: 'Владивосток', destination: 'Владивосток', timeZone: 'Asia/Vladivostok' }],
      eventIds,
      day,
      day,
    );

    assert.deepEqual(rows.map((row) => row.eventId).sort(), [eventIds[12]!, eventIds[99]!].sort());
  } finally {
    await prisma.eventSession.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.event.deleteMany({ where: { id: { in: eventIds } } });
  }
});

function baseSession(overrides: Partial<PublicSessionDto> = {}): PublicSessionDto {
  return {
    id: 'e1',
    title: 'Test',
    city: 'Москва',
    destination: 'Москва',
    destinationType: 'city',
    venue: 'Зал',
    venueKind: 'hall',
    category: 'Концерты',
    tags: [],
    startsAt: '2026-08-27T16:00:00.000Z',
    dateLabel: '27 авг',
    timeLabel: '19:00',
    timeBucket: 'evening',
    ...overrides,
  } as PublicSessionDto;
}

test('matchesCatalogDayRange: evening event matches same ISO day', () => {
  assert.equal(matchesCatalogDayRange('2026-08-27T16:00:00.000Z', '2026-08-27', '2026-08-27'), true);
});

test('matchesCatalogDayRange: rejects wrong day', () => {
  assert.equal(matchesCatalogDayRange('2026-08-27T16:00:00.000Z', '2026-08-28', '2026-08-28'), false);
});

test('matchesCatalogDayRange uses city local day without changing the UTC instant', () => {
  const startsAt = '2026-12-31T16:00:00.000Z';
  assert.equal(matchesCatalogDayRange(startsAt, '2027-01-01', '2027-01-01', 'Asia/Vladivostok'), true);
  assert.equal(matchesCatalogDayRange(startsAt, '2026-12-31', '2026-12-31', 'Asia/Vladivostok'), false);
});

test('findCatalogGroupsWithDateRangeSlots uses all related Event IDs, including the 100th', async () => {
  const groupEventIds = Array.from({ length: 100 }, (_, index) => `event-${index + 1}`);
  let queriedIds: string[] = [];
  const matches = await findCatalogGroupsWithDateRangeSlots(
    [{ id: 'event-1', groupEventIds, timeZone: 'Asia/Vladivostok' }],
    { from: '2027-01-01', to: '2027-01-01' },
    async (ids) => {
      queriedIds = ids;
      return [{ eventId: 'event-100', startsAt: '2026-12-31T16:00:00.000Z' }];
    },
  );

  assert.equal(queriedIds.length, 100);
  assert.equal(queriedIds[12], 'event-13');
  assert.equal(matches.get('event-1')?.[0]?.eventId, 'event-100');
});

test('findCatalogGroupsWithDateRangeSlots skips the repository without explicit dates', async () => {
  let queried = false;
  const matches = await findCatalogGroupsWithDateRangeSlots(
    [{ id: 'page-group', groupEventIds: ['event-1'] }],
    {},
    async () => {
      queried = true;
      return [];
    },
  );
  assert.equal(queried, false);
  assert.equal(matches.size, 0);
});

test('facets trust full SQL date availability instead of rechecking compact slot previews', () => {
  const candidate = {
    id: 'dated-event',
    title: 'Dated event',
    city: 'Москва',
    destination: 'Москва',
    category: 'Театр',
    tags: [],
    startsAt: '2026-12-01T10:00:00.000Z',
    timeBucket: 'day' as const,
    upcomingSlots: [{ startsAt: '2026-12-01T10:00:00.000Z' }],
  };
  const query = { from: '2027-01-01', to: '2027-01-31' };

  assert.deepEqual(buildConditionalCatalogFacets([candidate], query).cities, []);
  assert.deepEqual(buildConditionalCatalogFacets([candidate], query, { dateRangeAlreadyApplied: true }).cities, [
    { name: 'Москва', events: 1 },
  ]);
});

test('sessionMatchesCatalogDayRange: grouped slot on picked day counts', () => {
  const session = baseSession({
    startsAt: '2026-08-26T10:00:00.000Z',
    upcomingSlots: [{ id: 's2', eventId: 'e1', startsAt: '2026-08-27T18:00:00.000Z', dateLabel: '', timeLabel: '' }],
  });
  assert.equal(sessionMatchesCatalogDayRange(session, '2026-08-27', '2026-08-27'), true);
});

test('sessionMatchesCatalogDayRange: open-date excluded on explicit day', () => {
  const session = baseSession({ kind: 'OPEN_DATE', sourceStatus: 'open_date', startsAt: null as unknown as string });
  assert.equal(sessionMatchesCatalogDayRange(session, '2026-08-27', '2026-08-27'), false);
});

test('sessionMatchesCatalogPresetDate: today preset', () => {
  const todayIso = new Date();
  const today = getLocalDateParts(todayIso, 'Europe/Moscow');
  assert.ok(today);
  const y = today.year;
  const m = String(today.month).padStart(2, '0');
  const d = String(today.day).padStart(2, '0');
  const startsAt = `${y}-${m}-${d}T15:00:00.000Z`;
  assert.equal(sessionMatchesCatalogPresetDate(baseSession({ startsAt }), 'today'), true);
});
