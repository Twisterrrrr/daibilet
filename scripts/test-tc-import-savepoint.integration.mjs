#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const connectionString = process.env.TC_IMPORT_TEST_DATABASE_URL;
if (!connectionString) throw new Error('Set TC_IMPORT_TEST_DATABASE_URL to a disposable PostgreSQL database');
const requireFromDb = createRequire(fileURLToPath(new URL('../packages/db/package.json', import.meta.url)));
const require = createRequire(import.meta.url);
const { Pool } = requireFromDb('pg');
const { CatalogRowError, assertCatalogCoverage, catalogSyncRunStatus, normalizeExternalId, processCatalogEventRows, shouldReconcileMissingCatalogRows } =
  require('../scripts/tc-import-catalog.js');
const { resolveTicketscloudCityId } = require('../scripts/lib/tc-city-resolve.js');
const pool = new Pool({ connectionString, max: 1, application_name: 'ticketscloud-savepoint-integration-test' });

const fixture = (externalId, title, controls = {}) => ({
  externalId, title, description: 'Integration source description', status: 'PUBLIC', eventType: 'single',
  tags: [], ticketSets: [], venue: { city: { id: 'city-savepoint-new', name: 'Savepoint City' } }, category: {}, ...controls,
});

try {
  const identity = await pool.query('SELECT current_database() AS database');
  if (!/^daibilet_tc_import_test/u.test(identity.rows[0].database)) {
    throw new Error(`Refusing to run destructive test DDL against ${identity.rows[0].database}`);
  }
  await pool.query(`
    DROP TABLE IF EXISTS "EventSourceLink", "TestCatalogEvent", "SourceSyncRun", "City" CASCADE;
    CREATE TABLE "City" (id text PRIMARY KEY, slug text UNIQUE NOT NULL, title text NOT NULL, "sourceTitle" text, "isDestination" boolean NOT NULL);
    CREATE TABLE "TestCatalogEvent" (id text PRIMARY KEY, "externalId" text UNIQUE NOT NULL, title text NOT NULL, "cityId" text NOT NULL REFERENCES "City"(id));
    CREATE TABLE "EventSourceLink" (id text PRIMARY KEY, "externalId" text UNIQUE NOT NULL, "eventId" text NOT NULL REFERENCES "TestCatalogEvent"(id));
    CREATE TABLE "SourceSyncRun" (id text PRIMARY KEY, status text NOT NULL, stats jsonb NOT NULL DEFAULT '{}');
    INSERT INTO "City" (id,slug,title,"sourceTitle","isDestination") VALUES ('city-existing','old-city','Existing','Existing',true);
    INSERT INTO "TestCatalogEvent" (id,"externalId",title,"cityId") VALUES ('event-existing','old-id','Existing event','city-existing');
    INSERT INTO "EventSourceLink" (id,"externalId","eventId") VALUES ('link-existing','old-id','event-existing');
    INSERT INTO "SourceSyncRun" (id,status) VALUES ('sync-partial-test','RUNNING');
  `);

  const client = await pool.connect();
  const cacheObservations = [];
  let deactivationRan = false;
  let rowStats;
  try {
    await client.query('BEGIN');
    rowStats = await processCatalogEventRows(client, [
      fixture('  tc-bad  ', 'Fails after city insert', { failAfterCityInsert: true }),
      fixture('tc-good', 'Uses same new city'),
    ], {
      persistEvent: async (event, cityCache) => {
        const hadCacheEntry = cityCache.has('city-savepoint-new');
        const cityId = await resolveTicketscloudCityId(client, {
          cityId: event.venue.city.id,
          citySlug: 'savepoint-city',
          cityName: event.venue.city.name,
        }, cityCache);
        if (event.failAfterCityInsert) throw new CatalogRowError('controlled fixture failure after city resolution');
        cacheObservations.push({ hadCacheEntry, cityId });
        const eventId = `event-${normalizeExternalId(event.externalId)}`;
        await client.query('INSERT INTO "TestCatalogEvent" (id,"externalId",title,"cityId") VALUES ($1,$2,$3,$4)',
          [eventId, event.externalId, event.title, cityId]);
        await client.query('INSERT INTO "EventSourceLink" (id,"externalId","eventId") VALUES ($1,$2,$3)',
          [`link-${event.externalId}`, event.externalId, eventId]);
        return { eventId, sessions: 0, offers: 0, tags: 0, venue: false, city: true, hasWidgetUrl: true };
      },
    });

    assert.equal(rowStats.rejectedEvents.length, 1);
    assert.deepEqual(rowStats.importedExternalIds, ['tc-good']);
    assert.deepEqual(cacheObservations, [{ hadCacheEntry: false, cityId: 'city-savepoint-new' }]);
    const city = await client.query('SELECT id FROM "City" WHERE id=$1', ['city-savepoint-new']);
    assert.equal(city.rowCount, 1, 'the successful second row creates the city after the first row rolls back');
    const event = await client.query('SELECT "cityId" FROM "TestCatalogEvent" WHERE "externalId"=$1', ['tc-good']);
    assert.deepEqual(event.rows, [{ cityId: 'city-savepoint-new' }], 'the surviving event keeps a valid city FK');
    assertCatalogCoverage(rowStats.importedExternalIds, Number((await client.query(
      'SELECT count(DISTINCT "externalId")::int AS count FROM "EventSourceLink" WHERE "externalId"=ANY($1::text[])',
      [rowStats.importedExternalIds],
    )).rows[0].count));

    const isPartial = rowStats.rejectedEvents.length > 0;
    if (shouldReconcileMissingCatalogRows({ partial: isPartial, skipMissingFromCatalog: false })) {
      deactivationRan = true;
      await client.query('DELETE FROM "EventSourceLink" WHERE "externalId" <> ALL($1::text[])', [rowStats.importedExternalIds]);
    }
    assert.equal(deactivationRan, false, 'a partial snapshot must not deactivate records missing from that partial response');
    await client.query('UPDATE "SourceSyncRun" SET status=$2, stats=$3::jsonb WHERE id=$1',
      ['sync-partial-test', catalogSyncRunStatus(isPartial), JSON.stringify({ rejectedEvents: rowStats.rejectedEvents })]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  assert.deepEqual((await pool.query('SELECT status FROM "SourceSyncRun" WHERE id=$1', ['sync-partial-test'])).rows, [{ status: 'FAILED' }]);
  assert.deepEqual((await pool.query('SELECT "externalId" FROM "EventSourceLink" ORDER BY "externalId"')).rows,
    [{ externalId: 'old-id' }, { externalId: 'tc-good' }], 'neither the existing nor successfully imported link is removed');
  console.log(JSON.stringify({ ok: true, database: identity.rows[0].database, rejectedRows: rowStats.rejectedEvents.length,
    importedExternalIds: rowStats.importedExternalIds, cityCacheRestoredAfterRollback: true, foreignKeysValid: true,
    successfulRowsStillRequireCoverage: true, partialSyncStatus: 'FAILED', missingRowsDeactivated: false }, null, 2));
} finally {
  await pool.end();
}
