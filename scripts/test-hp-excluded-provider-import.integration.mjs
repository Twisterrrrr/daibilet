#!/usr/bin/env node
/**
 * Isolated PostgreSQL regression for the excluded TicketsCloud Harry Potter
 * supplier: the real import writer + repeat sync must keep excluded products
 * private and must not revive the linked EventPage or reactivate sessions/offers.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const connectionString = process.env.HP_EXCLUDED_TEST_DATABASE_URL;
if (!connectionString) {
  throw new Error('Set HP_EXCLUDED_TEST_DATABASE_URL to a disposable database');
}
const target = new URL(connectionString);
if (!['127.0.0.1', 'localhost'].includes(target.hostname) || target.pathname !== '/daibilet_hp_excluded_test') {
  throw new Error(`Refusing non-isolated target ${target.hostname}${target.pathname}`);
}
process.env.DATABASE_URL = connectionString;

const requireFromDb = createRequire(fileURLToPath(new URL('../packages/db/package.json', import.meta.url)));
const { Pool } = requireFromDb('pg');
const {
  importCatalogEvents,
  TICKETSCLOUD_SOURCE_ID,
} = createRequire(import.meta.url)('../scripts/tc-import-catalog.js');
const { ensureDraftEventPageForEvent } = await import('../apps/backend/src/event-pages.js');

const ORGANIZER = '683ddb43ac9d861c07494608';
const VENUE = 'venue_683e8e0935b8fc7a60f565d3';
const CITY = 'city_498817';
const PARENT = '6a568c1342dd22af7c657577';
const excludedNewExternal = 'ab'.repeat(12);
const excludedLegacyExternal = 'cd'.repeat(12);
const allowedExternal = 'ef'.repeat(12);
const future = new Date(Date.now() + 21 * 86_400_000).toISOString();
const pool = new Pool({ connectionString, max: 3, application_name: 'hp-excluded-import-test' });

const eventFixture = (externalId, title, venueId, cityId) => ({
  externalId,
  title,
  description: 'Isolated integration fixture',
  status: 'PUBLIC',
  eventType: 'single',
  tags: [],
  ticketSets: [{ id: 'set-1', name: 'Входной билет', prices: [1500] }],
  venue: {
    id: venueId,
    name: title.includes('Разрешённое') ? 'Разрешённая площадка' : 'Музей Гарри Поттера',
    address: 'Думская, 4',
    city: { id: cityId, name: 'Санкт-Петербург' },
    typeGuess: 'museum_art',
  },
  category: { id: 'cat_events', name: 'События' },
  imageUrl: 'https://example.com/hp-excluded-fixture.jpg',
  priceFrom: 1500,
  startsAt: future,
  endsAt: new Date(Date.now() + 22 * 86_400_000).toISOString(),
  metaExternalId: null,
});

try {
  const identity = await pool.query('SELECT current_database() AS database');
  assert.equal(identity.rows[0].database, 'daibilet_hp_excluded_test');

  await pool.query(`
    INSERT INTO "City" (id, slug, title, "isDestination")
    VALUES ($1, 'saint-petersburg', 'Санкт-Петербург', true)
    ON CONFLICT (id) DO NOTHING
  `, [CITY]);
  await pool.query(`
    INSERT INTO "Venue" (id, slug, title, "cityId", kind, "pageStatus", "isIndexable", address, "updatedAt")
    VALUES ($1, $2, 'Музей Гарри Поттера', $3, 'MUSEUM_ART_SPACE', 'HIDDEN', false, 'Думская, 4', now())
    ON CONFLICT (id) DO UPDATE SET "pageStatus" = 'HIDDEN', "isIndexable" = false
  `, [VENUE, `hp-museum-${VENUE}`, CITY]);

  // Pre-existing state: the old product is READY with an editorial override
  // (the override prevents the generic import guard from changing status), an
  // active session/offer and a published EventPage link.
  await pool.query(`
    INSERT INTO "Event" (id, title, slug, kind, status, "sourceStatus", "primaryCityId", "venueId", "isIndexable", "updatedAt")
    VALUES ($1, 'Комбо 1', 'hp210-import-existing', 'SINGLE', 'READY', 'PUBLIC', $2, $3, true, now())
    ON CONFLICT (id) DO UPDATE SET status = 'READY', "isIndexable" = true
  `, [`evt_${excludedLegacyExternal}`, CITY, VENUE]);
  await pool.query(`
    INSERT INTO "EventOverride" (id, "eventId", title, "mergeGroupKey", "updatedAt")
    VALUES ('hp210-import-override', $1, 'Музей Гарри Поттера', 'harry-potter-spb', now())
    ON CONFLICT ("eventId") DO UPDATE SET title = excluded.title, "mergeGroupKey" = excluded."mergeGroupKey"
  `, [`evt_${excludedLegacyExternal}`]);
  await pool.query(`
    INSERT INTO "EventSession" (id, "eventId", "startsAt", "sourceStatus", "priceFromRub", "ticketsVacant", "isActive", "externalId")
    VALUES ('hp210-import-session-old', $1, now() + interval '14 days', 'PUBLIC', 1500, 10, true, $2)
    ON CONFLICT (id) DO UPDATE SET "isActive" = true, "cancelledAt" = NULL, "sourceStatus" = 'PUBLIC'
  `, [`evt_${excludedLegacyExternal}`, excludedLegacyExternal]);
  await pool.query(`
    INSERT INTO "EventOffer" (id, "eventId", "sourceCode", title, "priceRub", active)
    VALUES ('hp210-import-offer-old', $1, 'TICKETSCLOUD', 'Входной билет', 1500, true)
    ON CONFLICT (id) DO UPDATE SET active = true
  `, [`evt_${excludedLegacyExternal}`]);
  await pool.query(`
    INSERT INTO "EventPage" (id, slug, title, content, status, "isIndexable", "publishedAt", "updatedAt")
    VALUES ('hp210-import-page', 'hp210-import-short-url', 'Музей Гарри Поттера', '{}'::jsonb, 'READY', true, now(), now())
    ON CONFLICT (id) DO UPDATE SET status = 'READY', "publishedAt" = COALESCE("EventPage"."publishedAt", now())
  `);
  await pool.query(`
    INSERT INTO "EventPageEvent" (id, "eventPageId", "eventId", position, role)
    VALUES ('hp210-import-link', 'hp210-import-page', $1, 0, 'PRIMARY')
    ON CONFLICT ("eventId") DO NOTHING
  `, [`evt_${excludedLegacyExternal}`]);

  const catalog = [
    eventFixture(excludedNewExternal, 'Магический квест', '683e8e0935b8fc7a60f565d3', '498817'),
    { ...eventFixture(excludedLegacyExternal, 'Комбо 1', '683e8e0935b8fc7a60f565d3', '498817'), metaExternalId: PARENT },
    eventFixture(allowedExternal, 'Разрешённое событие', 'aaaaaaaaaaaaaaaaaaaaaaaa', '498817'),
  ];
  const providerMetadata = [
    { externalId: excludedNewExternal, organizerId: ORGANIZER, seller: null, artistIds: [] },
    { externalId: excludedLegacyExternal, organizerId: null, seller: null, artistIds: [] },
    { externalId: allowedExternal, organizerId: 'organizer-other', seller: null, artistIds: [] },
  ];
  const readVenue = async () => {
    const row = await pool.query(
      `SELECT "pageStatus"::text AS status, "isIndexable" FROM "Venue" WHERE id = $1`,
      [VENUE],
    );
    return row.rows[0];
  };
  const assertVenueHidden = async (label) => {
    const venue = await readVenue();
    assert.equal(venue?.status, 'HIDDEN', `excluded venue must be HIDDEN: ${label}`);
    assert.equal(venue?.isIndexable, false, `excluded venue must stay noindex: ${label}`);
  };
  await assertVenueHidden('seed');

  const first = await importCatalogEvents(catalog, {
    mode: 'hp excluded provider integration test',
    providerMetadata,
    skipMissingFromCatalog: true,
    endPool: false,
  });
  assert.equal(first.excludedProviderEvents, 2);

  const checkExcluded = async (externalId) => {
    const event = await pool.query(
      `SELECT status::text AS status, "isIndexable" FROM "Event" WHERE id = $1`,
      [`evt_${externalId}`],
    );
    assert.equal(event.rows[0]?.status, 'HIDDEN', `excluded Event must be HIDDEN: ${externalId}`);
    assert.equal(event.rows[0]?.isIndexable, false);
    const sessions = await pool.query(
      `SELECT count(*) FILTER (WHERE "isActive" OR "cancelledAt" IS NULL OR coalesce("sourceStatus", '') <> 'hidden')::int AS active
         FROM "EventSession" WHERE "eventId" = $1`,
      [`evt_${externalId}`],
    );
    assert.equal(sessions.rows[0].active, 0, 'excluded sessions must stay inactive/cancelled');
    const offers = await pool.query(
      `SELECT count(*) FILTER (WHERE active)::int AS active FROM "EventOffer" WHERE "eventId" = $1`,
      [`evt_${externalId}`],
    );
    assert.equal(offers.rows[0].active, 0, 'excluded offers must stay inactive');
  };
  await checkExcluded(excludedNewExternal);
  await checkExcluded(excludedLegacyExternal);
  await assertVenueHidden('first sync');

  const allowed = await pool.query(
    `SELECT status::text AS status FROM "Event" WHERE id = $1`,
    [`evt_${allowedExternal}`],
  );
  assert.equal(allowed.rows[0]?.status, 'READY', 'other provider event must stay active');
  const allowedOffers = await pool.query(
    `SELECT count(*) FILTER (WHERE active)::int AS active FROM "EventOffer" WHERE "eventId" = $1`,
    [`evt_${allowedExternal}`],
  );
  assert.equal(allowedOffers.rows[0].active, 1);

  // Repeat sync: reactivate the old product/offer/session by hand, then rerun
  // the same import. It must be forced private again and create no new link.
  await pool.query(`UPDATE "Event" SET status = 'READY', "isIndexable" = true WHERE id = $1`, [`evt_${excludedLegacyExternal}`]);
  await pool.query(`UPDATE "EventSession" SET "isActive" = true, "cancelledAt" = NULL, "sourceStatus" = 'PUBLIC' WHERE "eventId" = $1`, [`evt_${excludedLegacyExternal}`]);
  await pool.query(`UPDATE "EventOffer" SET active = true WHERE "eventId" = $1`, [`evt_${excludedLegacyExternal}`]);
  await pool.query(`UPDATE "Venue" SET "pageStatus" = 'PUBLISHED', "isIndexable" = true WHERE id = $1`, [VENUE]);
  const pageLinksBefore = await pool.query(`SELECT count(*)::int AS count FROM "EventPageEvent" WHERE "eventId" IN ($1, $2)`,
    [`evt_${excludedLegacyExternal}`, `evt_${excludedNewExternal}`]);
  const second = await importCatalogEvents(catalog, {
    mode: 'hp excluded provider repeat sync test',
    providerMetadata,
    skipMissingFromCatalog: true,
    endPool: true,
  });
  assert.equal(second.excludedProviderEvents, 2);
  await checkExcluded(excludedLegacyExternal);
  await checkExcluded(excludedNewExternal);
  await assertVenueHidden('repeat sync');
  const pageLinksAfter = await pool.query(`SELECT count(*)::int AS count FROM "EventPageEvent" WHERE "eventId" IN ($1, $2)`,
    [`evt_${excludedLegacyExternal}`, `evt_${excludedNewExternal}`]);
  assert.equal(pageLinksAfter.rows[0].count, pageLinksBefore.rows[0].count, 'repeat sync must not add excluded products to EventPages');

  const reviewClient = await pool.connect();
  assert.equal(
    await ensureDraftEventPageForEvent(reviewClient, `evt_${excludedNewExternal}`),
    null,
    'excluded event must not receive a new EventPage',
  );
  reviewClient.release();

  console.log(JSON.stringify({
    ok: true,
    database: identity.rows[0].database,
    excludedOrganizer: ORGANIZER,
    source: TICKETSCLOUD_SOURCE_ID,
    excludedEvents: second.excludedProviderEvents,
    allowedEventStatus: allowed.rows[0].status,
    repeatedSync: 'PASS',
  }, null, 2));
} finally {
  await pool.end().catch(() => undefined);
}

