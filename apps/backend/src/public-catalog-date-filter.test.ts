import assert from 'node:assert/strict';
import test from 'node:test';
import type { Prisma } from '@daibilet/db';

import {
  filterEventGroupsByDateRange,
  matchesCatalogDayRange,
  sessionMatchesCatalogDayRange,
  sessionMatchesCatalogPresetDate,
} from './public-catalog-date-filter.js';
import type { PublicSessionDto } from './types/public.js';

type SessionFixture = { eventId: string; startsAt: Date; sourceStatus: string; isActive: boolean; cancelledAt: Date | null };

function fixtureQuery(rows: SessionFixture[]) {
  return async (args: Prisma.EventSessionFindManyArgs): Promise<Array<{ eventId: string }>> => {
    const where = args.where as {
      eventId?: { in?: string[] };
      isActive?: boolean;
      cancelledAt?: Date | null;
      sourceStatus?: { notIn?: string[] };
      startsAt?: { gte?: Date; lt?: Date };
    };
    const ids = new Set(where.eventId?.in || []);
    return [...new Set(rows.filter((row) =>
      ids.has(row.eventId) &&
      (where.isActive === undefined || row.isActive === where.isActive) &&
      (where.cancelledAt !== null || row.cancelledAt === null) &&
      !where.sourceStatus?.notIn?.includes(row.sourceStatus) &&
      (!where.startsAt?.gte || row.startsAt >= where.startsAt.gte) &&
      (!where.startsAt?.lt || row.startsAt < where.startsAt.lt),
    ).map((row) => row.eventId))].map((eventId) => ({ eventId }));
  };
}

const activeFixture = (eventId: string, startsAt: string, sourceStatus = 'active'): SessionFixture => ({
  eventId,
  startsAt: new Date(startsAt),
  sourceStatus,
  isActive: true,
  cancelledAt: null,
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
  const y = todayIso.getFullYear();
  const m = String(todayIso.getMonth() + 1).padStart(2, '0');
  const d = String(todayIso.getDate()).padStart(2, '0');
  const startsAt = `${y}-${m}-${d}T15:00:00.000Z`;
  assert.equal(sessionMatchesCatalogPresetDate(baseSession({ startsAt }), 'today'), true);
});

// --- filterEventGroupsByDateRange ---

test('filterEventGroupsByDateRange: empty input returns empty set', async () => {
  const result = await filterEventGroupsByDateRange([], { from: '2026-12-20', to: '2026-12-31' });
  assert.equal(result.size, 0);
});

test('filterEventGroupsByDateRange: no date filter returns all ids', async () => {
  const result = await filterEventGroupsByDateRange(['evt-1', 'evt-2', 'evt-3'], {});
  assert.equal(result.size, 3);
  assert.ok(result.has('evt-1'));
  assert.ok(result.has('evt-2'));
  assert.ok(result.has('evt-3'));
});

test('filterEventGroupsByDateRange: date range filters correctly', async () => {
  const result = await filterEventGroupsByDateRange(
    ['evt-dec25', 'evt-jan01', 'evt-dec30'],
    { from: '2026-12-20', to: '2026-12-31' },
    fixtureQuery([
      activeFixture('evt-dec25', '2026-12-25T12:00:00Z'),
      activeFixture('evt-jan01', '2027-01-01T00:00:00Z'),
      activeFixture('evt-dec30', '2026-12-31T23:59:59Z'),
    ]),
  );
  assert.ok(result.has('evt-dec25'), 'evt-dec25 should match Dec 20-31 range');
  assert.ok(result.has('evt-dec30'), 'evt-dec30 should match Dec 20-31 range');
  assert.equal(result.has('evt-jan01'), false, 'evt-jan01 should NOT match Dec 20-31 range');
});

test('filterEventGroupsByDateRange: only from filter', async () => {
  const result = await filterEventGroupsByDateRange(
    ['evt-dec25', 'evt-jan01', 'evt-dec15'],
    { from: '2026-12-20' },
    fixtureQuery([
      activeFixture('evt-dec25', '2026-12-25T12:00:00Z'),
      activeFixture('evt-jan01', '2027-01-01T00:00:00Z'),
      activeFixture('evt-dec15', '2026-12-15T12:00:00Z'),
    ]),
  );
  assert.ok(result.has('evt-dec25'));
  assert.ok(result.has('evt-jan01'));
  assert.equal(result.has('evt-dec15'), false, 'evt-dec15 should NOT match from Dec 20');
});

test('filterEventGroupsByDateRange: only to filter', async () => {
  const result = await filterEventGroupsByDateRange(
    ['evt-dec25', 'evt-jan01', 'evt-jan15'],
    { to: '2027-01-05' },
    fixtureQuery([
      activeFixture('evt-dec25', '2026-12-25T12:00:00Z'),
      activeFixture('evt-jan01', '2027-01-01T00:00:00Z'),
      activeFixture('evt-jan15', '2027-01-15T00:00:00Z'),
    ]),
  );
  assert.ok(result.has('evt-dec25'));
  assert.ok(result.has('evt-jan01'));
  assert.equal(result.has('evt-jan15'), false, 'evt-jan15 should NOT match to Jan 05');
});

test('filterEventGroupsByDateRange: excludes blocked sales status', async () => {
  const result = await filterEventGroupsByDateRange(
    ['evt-ok', 'evt-blocked'],
    { from: '2026-12-20', to: '2026-12-31' },
    fixtureQuery([
      activeFixture('evt-ok', '2026-12-25T12:00:00Z'),
      activeFixture('evt-blocked', '2026-12-25T12:00:00Z', 'paused'),
    ]),
  );
  assert.ok(result.has('evt-ok'), 'evt-ok should match');
  assert.equal(result.has('evt-blocked'), false, 'evt-blocked should NOT match due to blocked status');
});
