import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { prisma } from '@daibilet/db';

import { evaluateVenueDetailContentGate } from './public-venue-hub-gate.js';
import { markVenueSitemapCanonicalSlugs, markVenueSitemapDetailAvailability } from './public-venue-read.js';
import { buildPublicVenuePage, clearPublicDataCaches } from './dto.js';
import { createDb } from './db.js';
import { buildPublicVenueDto, clearPublicVenueDtoCache } from './public-venue.dto.js';
import { resolveProjectRoot } from './project-root.js';

const legacyDb = createDb(resolveProjectRoot(import.meta.url));

test('detail content gate matches the no-session venue branches', () => {
  const base = { title: 'Зал', kind: 'CONCERT_HALL', pageStatus: 'CANDIDATE', address: 'ул. 1' };
  assert.deepEqual(evaluateVenueDetailContentGate(base, 'concert_hall', 'institution'), { available: true, reason: 'candidate_basic_page' });
  assert.equal(evaluateVenueDetailContentGate({ ...base, shortDescription: 'О зале' }, 'concert_hall', 'institution').available, true);
  assert.equal(evaluateVenueDetailContentGate({ ...base, kind: 'PIER', address: '', shortDescription: 'Причал' }, 'pier', 'location').reason, 'candidate_basic_page');
  assert.equal(evaluateVenueDetailContentGate({ ...base, pageStatus: 'NONE', shortDescription: 'О зале' }, 'concert_hall', 'institution').reason, 'none_status');
  assert.equal(evaluateVenueDetailContentGate({ ...base, pageStatus: 'PUBLISHED', shortDescription: 'О зале' }, 'concert_hall', 'institution').available, true);
});

test('candidate venue detail stays available without sessions or editorial copy', () => {
  const rows = [
    { id: 'bad', slug: 'empty-hall', title: 'Пустой зал', kind: 'CONCERT_HALL', pageStatus: 'CANDIDATE', address: 'ул. 1', city: 'Москва' },
    { id: 'live', slug: 'live-hall', title: 'Живой зал', kind: 'CONCERT_HALL', pageStatus: 'CANDIDATE', address: 'ул. 2', city: 'Москва' },
    { id: 'editorial', slug: 'museum', title: 'Музей', kind: 'MUSEUM_ART_SPACE', pageStatus: 'CANDIDATE', shortDescription: 'Описание', city: 'Москва' },
  ];
  const pageItems = rows.map((row) => ({ id: row.id, slug: row.slug, events: 2 }));
  const session = { id: 's1', venueId: 'live', city: 'Москва', startsAt: '2026-10-02T12:00:00Z' };
  const catalog = { resolveCatalogSessionsByVenueKeys: (keys: string[]) => keys.includes('live') ? [session] : [] };
  const result = markVenueSitemapDetailAvailability(pageItems, rows, [session], catalog);
  assert.equal(result[0].isIndexable, false);
  assert.equal(result[0].detailAvailable, true);
  assert.equal(result[0].isIndexable, false);
  assert.equal(result[1].detailAvailable, true);
  assert.equal(result[2].detailAvailable, true);
});

test('sitemap batch follows editorial venue status regardless of sales counts', () => {
  const rows = [
    { id: 'weak', slug: 'weak-club', title: 'Weak club', kind: 'CLUB_BAR_RESTAURANT', pageStatus: 'CANDIDATE', address: 'ул. 1', shortDescription: 'О клубе', city: 'Москва', isIndexable: true },
    { id: 'strong', slug: 'strong-club', title: 'Strong club', kind: 'CLUB_BAR_RESTAURANT', pageStatus: 'PUBLISHED', address: 'ул. 2', shortDescription: 'О клубе', city: 'Москва', isIndexable: true },
    { id: 'blocked', slug: 'blocked-club', title: 'Blocked club', kind: 'CLUB_BAR_RESTAURANT', pageStatus: 'CANDIDATE', address: 'ул. 3', shortDescription: 'О клубе', city: 'Москва', isIndexable: false },
  ];
  const pageItems = rows.map((row) => ({ id: row.id, slug: row.slug, events: 3 }));
  const sessions = [
    ...['a', 'b'].map((id) => ({ id, venueId: 'weak', city: 'Москва' })),
    ...['c', 'd', 'e'].map((id) => ({ id, venueId: 'strong', city: 'Москва' })),
    ...['f', 'g', 'h'].map((id) => ({ id, venueId: 'blocked', city: 'Москва' })),
  ];
  const catalog = { resolveCatalogSessionsByVenueKeys: (keys: string[]) => sessions.filter((session) => keys.includes(session.venueId)) };
  const result = markVenueSitemapDetailAvailability(pageItems, rows, sessions, catalog);
  assert.deepEqual(result.map((item: { detailAvailable?: boolean; isIndexable?: boolean }) => [item.detailAvailable, item.isIndexable]), [
    [true, false], [true, true], [true, false],
  ]);
});

test('published venue without future sessions remains eligible for sitemap slug verification', async () => {
  let duplicateLookupCalls = 0;
  const db = {
    query: async (sql: string) => {
      if (sql.includes('group by slug')) duplicateLookupCalls += 1;
      return { rows: [] };
    },
  };
  const items = [{ id: 'museum-published', slug: 'museum-published', pageStatus: 'PUBLISHED', isIndexable: true, futureSessionCount: 0 }];
  const result = await markVenueSitemapCanonicalSlugs(items, db);
  assert.equal(duplicateLookupCalls, 1);
  assert.equal(result[0]?.isIndexable, true);
});

test('sitemap excludes a duplicate slug that resolves to another venue ID', async () => {
  const items = [
    { id: 'venue_a', slug: 'same-hall', isIndexable: true, futureSessionCount: 3 },
    { id: 'venue_b', slug: 'same-hall', isIndexable: true, futureSessionCount: 3 },
    { id: 'venue_c', slug: 'unique-hall', isIndexable: true, futureSessionCount: 3 },
  ];
  const db = {
    query: async (sql: string) =>
      sql.includes('group by slug')
        ? { rows: [{ slug: 'same-hall' }] }
        : sql.includes('from "Venue" venue')
          ? { rows: [{ id: 'venue_b', slug: 'same-hall', city: 'Москва' }] }
          : { rows: [{ id: 'venue_b', slug: 'same-hall' }] },
  };
  const result = await markVenueSitemapCanonicalSlugs(items, db);
  assert.equal(result[0]?.isIndexable, false);
  assert.equal(result[2]?.isIndexable, true);
});

test('sitemap excludes a computed slug that does not resolve to its venue ID', async () => {
  const items = [{ id: 'venue_cyr', slug: 'harat-s-pub', isIndexable: true, futureSessionCount: 3 }];
  const hubRows = [{ id: 'venue_cyr', slug: 'харат-с-паб' }];
  const db = {
    query: async (sql: string) => sql.includes('group by slug')
      ? { rows: [] }
      : { rows: [{ id: 'venue_other', slug: 'harat-s-pub' }] },
  };
  const result = await markVenueSitemapCanonicalSlugs(items, db, hubRows);
  assert.equal(result[0]?.isIndexable, false);
});

test('typed Venue PDP preserves legacy semantic fields for a zero-event candidate location', async () => {
  const cityId = `venue-parity-city-${randomUUID()}`;
  const venueId = `venue-parity-${randomUUID()}`;
  const slug = `venue-parity-${randomUUID()}`;

  try {
    await prisma.city.create({ data: { id: cityId, slug: cityId, title: 'Москва', isDestination: true } });
    await prisma.venue.create({
      data: {
        id: venueId,
        slug,
        title: 'Тестовая локация без событий',
        cityId,
        kind: 'ATTRACTION',
        pageStatus: 'CANDIDATE',
        shortDescription: 'Изолированная fixture для проверки публичной страницы.',
      },
    });

    clearPublicDataCaches();
    clearPublicVenueDtoCache();
    const [legacy, typed] = await Promise.all([
      buildPublicVenuePage(legacyDb, slug),
      buildPublicVenueDto(slug, true),
    ]);
    assert.ok(legacy, 'legacy venue page is available');
    assert.ok(typed, 'typed venue page is available');
    assert.deepEqual(
      {
        id: typed.venue.id,
        slug: typed.venue.slug,
        name: typed.venue.name,
        city: typed.venue.city,
        type: typed.venue.type,
        pageStatus: typed.venue.pageStatus,
        description: typed.venue.description,
        canonicalPath: typed.venue.canonicalPath,
        events: typed.venue.events,
        sessions: typed.sessions.map((session: { id: string }) => session.id),
        stats: typed.stats,
      },
      {
        id: legacy.venue.id,
        slug: legacy.venue.slug,
        name: legacy.venue.name,
        city: legacy.venue.city,
        type: legacy.venue.type,
        pageStatus: legacy.venue.pageStatus,
        description: legacy.venue.description,
        canonicalPath: legacy.venue.canonicalPath,
        events: legacy.venue.events,
        sessions: legacy.sessions.map((session: { id: string }) => session.id),
        stats: legacy.stats,
      },
    );
  } finally {
    clearPublicDataCaches();
    clearPublicVenueDtoCache();
    await prisma.venue.deleteMany({ where: { id: venueId } });
    await prisma.city.deleteMany({ where: { id: cityId } });
  }
});
