#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { importAdminEventPageEditorialBatch } from '../apps/backend/src/event-pages.js';
import { editorialSourceHash } from '../apps/backend/src/editorial-text.js';

const databaseUrl = process.env.EVENTPAGE_EDITORIAL_TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('Set EVENTPAGE_EDITORIAL_TEST_DATABASE_URL to a disposable PostgreSQL database');
const { Pool } = createRequire(new URL('../packages/db/package.json', import.meta.url))('pg');
const pool = new Pool({ connectionString: databaseUrl, max: 1, application_name: 'eventpage-editorial-import-integration-test' });
const db = {
  queryCount: 0,
  query(text, params) { this.queryCount += 1; return pool.query(text, params); },
  async transaction(callback) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const value = await callback({ query: (text, params) => { this.queryCount += 1; return client.query(text, params); } });
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  },
};

function hash(value) {
  return editorialSourceHash(value);
}

async function setup() {
  await pool.query(`
    DROP FUNCTION IF EXISTS reject_second_active_revision() CASCADE;
    DROP TABLE IF EXISTS "EventPageRevision", "EventPageRoute", "EventPageEvent", "EventOffer", "EventSession", "EventOverride", "EventPage", "Event" CASCADE;
    CREATE TABLE "EventPage" (id text primary key, slug text unique not null, title text not null, content jsonb not null default '{}',
      "canonicalPath" text, status text not null default 'DRAFT', "isIndexable" boolean not null default false, "publishedAt" timestamptz,
      "tourGroupId" text, "updatedAt" timestamptz not null default now());
    CREATE TABLE "Event" (id text primary key, title text not null, description text, status text not null, "sourceStatus" text,
      "primaryCityId" text, "venueId" text, "openDateValidFrom" timestamptz, "openDateValidTo" timestamptz, "openDateValidDays" int);
    CREATE TABLE "EventOverride" ("eventId" text primary key, description text, "mergeGroupKey" text);
    CREATE TABLE "EventPageEvent" ("eventPageId" text not null, "eventId" text not null, position int not null default 0, role text not null default 'PRIMARY', "sourceSnapshot" jsonb);
    CREATE TABLE "EventOffer" ("eventId" text not null, active boolean not null);
    CREATE TABLE "EventSession" ("eventId" text not null, "startsAt" timestamptz, "isActive" boolean, "cancelledAt" timestamptz, "archivedAt" timestamptz, "sourceStatus" text);
    CREATE TABLE "EventPageRoute" ("eventPageId" text not null, path text not null, kind text not null, source text, "createdAt" timestamptz default now());
    CREATE TABLE "EventPageRevision" (id text primary key, "eventPageId" text not null, version int not null, content jsonb not null,
      "sourceSnapshot" jsonb, "changeNote" text, "createdBy" text, "createdAt" timestamptz default now(), unique("eventPageId", version));
    INSERT INTO "EventPage" (id, slug, title, content) VALUES
      ('page-1','test-one','Test one','{"sections":[],"retained":"keep"}'),
      ('page-2','test-two','Test two','{"sections":[],"retained":"keep"}');
    INSERT INTO "Event" (id,title,description,status,"primaryCityId","venueId") VALUES
      ('event-1','Test one','<p>Source &amp; description</p>','PUBLISHED','city-1','venue-1'),
      ('event-1b','Test one second slot','<p>Source &amp; description</p>','PUBLISHED','city-1','venue-1'),
      ('event-2','Test two','Source two','PUBLISHED','city-2','venue-2');
    INSERT INTO "EventPageEvent" ("eventPageId","eventId") VALUES ('page-1','event-1'),('page-1','event-1b'),('page-2','event-2');
    INSERT INTO "EventOffer" ("eventId",active) VALUES ('event-1',true),('event-1b',true),('event-2',true);
    INSERT INTO "EventSession" ("eventId","startsAt","isActive") VALUES
      ('event-1',now()+interval '10 days',true),('event-1b',now()+interval '11 days',true),('event-2',now()+interval '10 days',true);
    INSERT INTO "EventPageRoute" ("eventPageId",path,kind) VALUES
      ('page-1','/events/test-one','CURRENT'),('page-2','/events/test-two','CURRENT');
    INSERT INTO "EventPage" (id, slug, title) SELECT 'page-'||n, 'test-'||n, 'Test '||n FROM generate_series(3,100) n;
    INSERT INTO "Event" (id,title,description,status,"primaryCityId","venueId")
      SELECT 'event-'||n, 'Test '||n, 'Source '||n, 'PUBLISHED', 'city-'||n, 'venue-'||n FROM generate_series(3,100) n;
    INSERT INTO "EventPageEvent" ("eventPageId","eventId") SELECT 'page-'||n, 'event-'||n FROM generate_series(3,100) n;
    INSERT INTO "EventOffer" ("eventId",active) SELECT 'event-'||n,true FROM generate_series(3,100) n;
    INSERT INTO "EventSession" ("eventId","startsAt","isActive") SELECT 'event-'||n,now()+interval '10 days',true FROM generate_series(3,100) n;
    INSERT INTO "EventPageRoute" ("eventPageId",path,kind) SELECT 'page-'||n, '/events/test-'||n, 'CURRENT' FROM generate_series(3,100) n;
  `);
}

function item(pageNo, eventNo, source = pageNo === 1 ? 'Source & description' : pageNo === 2 ? 'Source two' : `Source ${pageNo}`) {
  return {
    eventPageId: `page-${pageNo}`, eventId: `event-${eventNo}`,
    ...(pageNo === 1 ? { sourceEventIds: ['event-1', 'event-1b'] } : {}),
    slug: `/events/${pageNo === 1 ? 'test-one' : pageNo === 2 ? 'test-two' : `test-${pageNo}`}`,
    sourceHash: hash(source), activeEditorialText: 'Первый содержательный абзац описывает формат события, его основную тему и детали, подтверждённые исходным анонсом.\n\nВторой содержательный абзац помогает понять, чего ждать посетителю, и не добавляет непроверенных обещаний организатора.',
    practicalInformation: '- **Возрастное ограничение:** 6+\n- **Билеты:** указаны в билетном блоке', qualityScore: 95,
  };
}

try {
  const identity = await pool.query('SELECT current_database() AS database');
  if (!/^daibilet_editorial_test/u.test(identity.rows[0].database)) throw new Error('Refusing to run integration tests against a non-test database');
  await setup();
  const hundredItems = Array.from({ length: 100 }, (_, index) => item(index + 1, index + 1));
  db.queryCount = 0;
  const dryRun = await importAdminEventPageEditorialBatch(db, { packageId: 'integration-test', importable: hundredItems }, 'test', { dryRun: true });
  assert.equal(dryRun.checked, 100);
  assert.equal(dryRun.written, 0);
  assert.equal(db.queryCount, 2, 'a 100-page dry-run uses a constant query count (SET + one bulk preflight)');
  assert.equal(Number((await pool.query('SELECT count(*) FROM "EventPageRevision"')).rows[0].count), 0, 'dry-run must not create revisions');

  db.queryCount = 0;
  const applied100 = await importAdminEventPageEditorialBatch(db, { packageId: 'integration-test', importable: hundredItems }, 'test');
  assert.equal(applied100.written, 100);
  assert.equal(db.queryCount, 4, 'a 100-page import uses constant query count, with no N+1 queries');
  const imported = (await pool.query('SELECT * FROM "EventPage" WHERE id=$1', ['page-1'])).rows[0];
  assert.equal(imported.status, 'DRAFT');
  assert.equal(imported.isIndexable, false);
  assert.equal(imported.slug, 'test-one');
  assert.equal(imported.content.retained, 'keep');
  assert.equal(imported.content.activeEditorialText.status, 'ACTIVE_EDITORIAL_REWRITE');
  assert.equal(imported.content.sourceArchive.usedAsEditorialContent, false);
  assert.equal(imported.content.sourceArchive.sources[0].description, '<p>Source &amp; description</p>');
  assert.deepEqual(imported.content.sourceArchive.sources.map((source) => source.eventId), ['event-1', 'event-1b']);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM "EventPageEvent" WHERE "eventPageId"=$1', ['page-1'])).rows[0].count, 2,
    'a grouped product keeps its full EventPage ↔ Event mapping');
  assert.equal(Number((await pool.query('SELECT count(*) FROM "EventPageRevision" WHERE "eventPageId"=$1', ['page-1'])).rows[0].count), 2, 'archive and active revision must both be audited');

  await setup();
  const firstRollback = item(1, 1, 'Source & description');
  const secondRollback = item(2, 2, 'Source two');
  await pool.query(`CREATE FUNCTION reject_second_active_revision() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW."eventPageId"='page-2' AND NEW.version=2 THEN RAISE EXCEPTION 'forced integration rollback'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER reject_second_active_revision BEFORE INSERT ON "EventPageRevision" FOR EACH ROW EXECUTE FUNCTION reject_second_active_revision();`);
  await assert.rejects(() => importAdminEventPageEditorialBatch(db,
    { packageId: 'integration-rollback', importable: [firstRollback, secondRollback] }, 'test'), /forced integration rollback/u);
  const rollbackCheck = await pool.query(`SELECT (SELECT count(*) FROM "EventPageRevision")::int AS revisions,
    (SELECT count(*) FROM "EventPage" WHERE content->'activeEditorialText'->>'status'='ACTIVE_EDITORIAL_REWRITE')::int AS rewritten`);
  assert.deepEqual(rollbackCheck.rows[0], { revisions: 0, rewritten: 0 }, 'all pages and revisions must roll back together');
  console.log(JSON.stringify({ ok: true, database: identity.rows[0].database, assertions: 18, batchSize: 100,
    dryRun: true, contentOnlyImport: true, revisionAudit: true, constantRoundTrips: { dryRun: 2, import: 4 }, transactionRollback: true }, null, 2));
} finally {
  await pool.end();
}
