#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { importAdminEventPageEditorialBatch } from '../apps/backend/src/event-pages.js';
import { eventPageDraftEditorialRouteSql } from '../apps/backend/src/event-page-editorial-route-contract.js';
import { EDITORIAL_SOURCE_HASH_VERSION, editorialPageSourceHash, editorialSourceHash } from '../apps/backend/src/editorial-text.js';

const databaseUrl = process.env.EVENTPAGE_EDITORIAL_TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('Set EVENTPAGE_EDITORIAL_TEST_DATABASE_URL to a disposable PostgreSQL database');
const { Pool } = createRequire(new URL('../packages/db/package.json', import.meta.url))('pg');
const pool = new Pool({ connectionString: databaseUrl, max: 1, application_name: 'eventpage-editorial-import-integration-test' });
const db = {
  queryCount: 0,
  transactionSettings: [],
  query(text, params) { this.queryCount += 1; return pool.query(text, params); },
  async transaction(callback) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const value = await callback({ query: (text, params) => {
        this.queryCount += 1;
        if (/^SET TRANSACTION/u.test(text)) this.transactionSettings.push(text);
        return client.query(text, params);
      } });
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

async function registryRouteEligibility(pageId) {
  const routeSql = eventPageDraftEditorialRouteSql('page');
  const result = await pool.query(`SELECT page.status='DRAFT' AND page."isIndexable" IS FALSE
    AND page."publishedAt" IS NULL AND (${routeSql.eligible}) AS eligible
    FROM "EventPage" page WHERE page.id=$1`, [pageId]);
  return result.rows[0]?.eligible === true;
}

async function setup() {
  await pool.query(`
    DROP FUNCTION IF EXISTS reject_second_active_revision() CASCADE;
    DROP TABLE IF EXISTS "EventPageRevision", "EventPageRoute", "EventPageEvent", "EventOffer", "EventSession", "EventOverride", "EventPage", "Event" CASCADE;
    CREATE TABLE "EventPage" (id text primary key, slug text unique not null, title text not null, content jsonb not null default '{}',
      "canonicalPath" text, status text not null default 'DRAFT', "isIndexable" boolean not null default false, "publishedAt" timestamptz,
      "tourGroupId" text, "updatedAt" timestamptz not null default now());
    CREATE TABLE "Event" (id text primary key, title text not null, description text, "ageLimit" text, status text not null, "sourceStatus" text,
      "primaryCityId" text, "venueId" text, "openDateValidFrom" timestamptz, "openDateValidTo" timestamptz, "openDateValidDays" int);
    CREATE TABLE "EventOverride" ("eventId" text primary key, title text, description text, "mergeGroupKey" text);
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
      ('page-1','/events/test-one','CANDIDATE'),('page-2','/events/test-two','CANDIDATE');
    UPDATE "EventPageRoute" SET source='event-page-draft' WHERE kind='CANDIDATE';
    INSERT INTO "EventPage" (id, slug, title) SELECT 'page-'||n, 'test-'||n, 'Test '||n FROM generate_series(3,100) n;
    INSERT INTO "Event" (id,title,description,status,"primaryCityId","venueId")
      SELECT 'event-'||n, 'Test '||n, 'Source '||n, 'PUBLISHED', 'city-'||n, 'venue-'||n FROM generate_series(3,100) n;
    INSERT INTO "EventPageEvent" ("eventPageId","eventId") SELECT 'page-'||n, 'event-'||n FROM generate_series(3,100) n;
    INSERT INTO "EventOffer" ("eventId",active) SELECT 'event-'||n,true FROM generate_series(3,100) n;
    INSERT INTO "EventSession" ("eventId","startsAt","isActive") SELECT 'event-'||n,now()+interval '10 days',true FROM generate_series(3,100) n;
    INSERT INTO "EventPageRoute" ("eventPageId",path,kind,source)
      SELECT 'page-'||n, '/events/test-'||n, 'CANDIDATE', 'event-page-draft' FROM generate_series(3,100) n;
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
  assert.equal(await registryRouteEligibility('page-1'), true, 'registry contract accepts a grouped DRAFT/noindex page with its owned CANDIDATE route');
  // CI regression at the normal operational chunk size, using the same native importer.
  const thirtyItems = Array.from({ length: 30 }, (_, index) => item(index + 1, index + 1));
  const thirtyBatch = { packageId: 'integration-thirty', importable: thirtyItems };
  const thirtyDry = await importAdminEventPageEditorialBatch(db, thirtyBatch, 'test', { dryRun: true });
  assert.equal(thirtyDry.checked, 30);
  assert.equal(thirtyDry.written, 0);
  assert.equal(Number((await pool.query('SELECT count(*) FROM "EventPageRevision"')).rows[0].count), 0);
  await assert.rejects(() => importAdminEventPageEditorialBatch(db,
    { packageId: 'integration-duplicate', importable: [thirtyItems[0], thirtyItems[0]] }, 'test'), /duplicate EventPage or Event IDs/u);
  const duplicateEvent = { ...thirtyItems[1], sourceEventIds: ['event-1'] };
  await assert.rejects(() => importAdminEventPageEditorialBatch(db,
    { packageId: 'integration-duplicate-event', importable: [thirtyItems[0], duplicateEvent] }, 'test'), /duplicate EventPage or Event IDs/u);
  const staleThirty = { ...thirtyBatch, importable: [...thirtyItems.slice(0,29), item(30,30,'Stale synthetic source')] };
  await assert.rejects(() => importAdminEventPageEditorialBatch(db, staleThirty, 'test'), /Effective source changed/u);
  assert.equal(Number((await pool.query('SELECT count(*) FROM "EventPageRevision"')).rows[0].count), 0);
  const thirtyApplied = await importAdminEventPageEditorialBatch(db, thirtyBatch, 'test');
  assert.equal(thirtyApplied.written, 30);
  const state30 = async () => (await pool.query(`SELECT
    (SELECT count(*) FROM "EventPageRevision")::int AS revisions,
    (SELECT count(*) FROM "EventPage" WHERE content->'activeEditorialText'->>'status'='ACTIVE_EDITORIAL_REWRITE')::int AS rewritten,
    (SELECT count(*) FROM "EventPage" WHERE status <> 'DRAFT' OR "isIndexable" OR "publishedAt" IS NOT NULL)::int AS published,
    (SELECT count(*) FROM "EventPageRoute" WHERE kind <> 'CANDIDATE')::int AS routes_promoted`)).rows[0];
  assert.deepEqual(await state30(), { revisions: 60, rewritten: 30, published: 0, routes_promoted: 0 });
  await assert.rejects(() => importAdminEventPageEditorialBatch(db, thirtyBatch, 'test'), /Active editorial rewrite changed since review/u);
  assert.deepEqual(await state30(), { revisions: 60, rewritten: 30, published: 0, routes_promoted: 0 });
  await setup();


  const hundredItems = Array.from({ length: 100 }, (_, index) => item(index + 1, index + 1));
  db.queryCount = 0;
  const dryRun = await importAdminEventPageEditorialBatch(db, { packageId: 'integration-test', importable: hundredItems }, 'test', { dryRun: true });
  assert.equal(dryRun.checked, 100);
  assert.equal(dryRun.written, 0);
  assert.equal(db.queryCount, 2, 'a 100-page dry-run uses a constant query count (SET + one bulk preflight)');
  assert.equal(db.transactionSettings.at(-1), 'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE, READ ONLY',
    'dry-run preflight must be enforced as a read-only PostgreSQL transaction');
  assert.equal(Number((await pool.query('SELECT count(*) FROM "EventPageRevision"')).rows[0].count), 0, 'dry-run must not create revisions');
  assert.deepEqual((await pool.query('SELECT kind FROM "EventPageRoute" WHERE "eventPageId"=$1', ['page-1'])).rows, [{ kind: 'CANDIDATE' }],
    'grouped DRAFT route stays CANDIDATE after dry-run');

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
  assert.equal(imported.content.activeEditorialText.sourceHashVersion, EDITORIAL_SOURCE_HASH_VERSION);
  assert.equal(imported.content.activeEditorialText.sourceHash, editorialPageSourceHash([
    { title: 'Test one', description: '<p>Source &amp; description</p>', ageLimit: null },
    { title: 'Test one second slot', description: '<p>Source &amp; description</p>', ageLimit: null },
  ]));
  assert.equal(imported.content.sourceArchive.usedAsEditorialContent, false);
  assert.equal(imported.content.sourceArchive.sources[0].description, '<p>Source &amp; description</p>');
  assert.equal(imported.status, 'DRAFT', 'editorial import must not publish a draft page');
  assert.equal(imported.isIndexable, false, 'editorial import must not enable indexing');
  assert.deepEqual(imported.content.sourceArchive.sources.map((source) => source.eventId), ['event-1', 'event-1b']);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM "EventPageEvent" WHERE "eventPageId"=$1', ['page-1'])).rows[0].count, 2,
    'a grouped product keeps its full EventPage ↔ Event mapping');
  assert.equal(Number((await pool.query('SELECT count(*) FROM "EventPageRevision" WHERE "eventPageId"=$1', ['page-1'])).rows[0].count), 2, 'archive and active revision must both be audited');
  assert.deepEqual((await pool.query('SELECT path,kind,source FROM "EventPageRoute" WHERE "eventPageId"=$1', ['page-1'])).rows,
    [{ path: '/events/test-one', kind: 'CANDIDATE', source: 'event-page-draft' }], 'import must preserve the candidate route without promotion');

  await setup();
  await assert.rejects(() => importAdminEventPageEditorialBatch(db,
    { packageId: 'legacy-batch-description-changed', importable: [item(1, 1, 'Changed source description')] }, 'test'),
  /Effective source changed/u, 'description-only legacy batches still detect a substantive source-description change');
  assert.equal(Number((await pool.query('SELECT count(*) FROM "EventPageRevision"')).rows[0].count), 0,
    'a stale legacy batch writes no content or revisions');

  await setup();
  const oldApprovedHash = hash('Old approved source description');
  await pool.query(`UPDATE "EventPage" SET content = jsonb_set(content, '{activeEditorialText}', $1::jsonb) WHERE id='page-1'`,
    [JSON.stringify({ status: 'ACTIVE_EDITORIAL_REWRITE', sourceHash: oldApprovedHash })]);
  const reviewItem = item(1, 1, 'Source & description');
  reviewItem.sourceHash = editorialPageSourceHash([
    { title: 'Test one', description: '<p>Source &amp; description</p>', ageLimit: null },
    { title: 'Test one second slot', description: '<p>Source &amp; description</p>', ageLimit: null },
  ]);
  reviewItem.sourceHashVersion = EDITORIAL_SOURCE_HASH_VERSION;
  reviewItem.hasActiveRewriteMarker = true;
  reviewItem.rewriteSourceHash = oldApprovedHash;
  reviewItem.rewriteSourceHashVersion = 1;
  reviewItem.rewriteStatus = 'NEEDS_REVIEW';
  const reviewed = await importAdminEventPageEditorialBatch(db,
    { packageId: 'legacy-approved-rewrite-review', sourceHashVersion: EDITORIAL_SOURCE_HASH_VERSION, importable: [reviewItem] }, 'test');
  assert.equal(reviewed.written, 1, 'an explicitly selected NEEDS_REVIEW row can be revised');
  const reviewedPage = (await pool.query('SELECT content FROM "EventPage" WHERE id=$1', ['page-1'])).rows[0];
  assert.equal(reviewedPage.content.activeEditorialText.sourceHashVersion, EDITORIAL_SOURCE_HASH_VERSION);
  assert.equal(reviewedPage.content.activeEditorialText.sourceHash, reviewItem.sourceHash,
    'accepting a review stores the new canonical hash instead of the legacy input hash');
  assert.equal(reviewedPage.content.activeEditorialText.status, 'ACTIVE_EDITORIAL_REWRITE');

  await setup();
  await pool.query(`INSERT INTO "EventPageRoute" ("eventPageId",path,kind,source) VALUES ('page-2','/events/test-one','CANDIDATE','event-page-draft')`);
  assert.equal(await registryRouteEligibility('page-1'), false, 'registry contract rejects a canonical route claimed by another page');
  await assert.rejects(() => importAdminEventPageEditorialBatch(db,
    { packageId: 'integration-route-owner-conflict', importable: [item(1, 1, 'Source & description')] }, 'test', { dryRun: true }),
  /Canonical route is owned by another EventPage/u, 'route owned by a different page must fail preflight');
  assert.equal(Number((await pool.query('SELECT count(*) FROM "EventPageRevision"')).rows[0].count), 0, 'route conflict dry-run writes no revisions');

  await setup();
  await pool.query(`DELETE FROM "EventPageRoute" WHERE "eventPageId"='page-2'`);
  assert.equal(await registryRouteEligibility('page-2'), false, 'registry contract rejects a draft page without a canonical candidate');
  await assert.rejects(() => importAdminEventPageEditorialBatch(db,
    { packageId: 'integration-missing-candidate-route', importable: [item(2, 2)] }, 'test', { dryRun: true }),
  /Canonical CANDIDATE route is missing/u, 'DRAFT page without its candidate route must fail preflight');

  await setup();
  await pool.query(`INSERT INTO "EventPageRoute" ("eventPageId",path,kind,source) VALUES ('page-1','/events/old-test-one','CANDIDATE','event-page-draft')`);
  assert.equal(await registryRouteEligibility('page-1'), false, 'registry contract rejects non-canonical candidate routes');
  await assert.rejects(() => importAdminEventPageEditorialBatch(db,
    { packageId: 'integration-noncanonical-candidate-route', importable: [item(1, 1, 'Source & description')] }, 'test', { dryRun: true }),
  /conflicting CANDIDATE route/u, 'non-canonical candidate route must fail preflight');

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
  console.log(JSON.stringify({ ok: true, database: identity.rows[0].database, batchSize: 100, batch30Verified: true, duplicatesRejected: true, staleThirtyAtomic: true, replayRejectedNoExtraRevision: true, noPublicationOrRoutePromotion: true,
    dryRun: true, dryRunTransactionReadOnly: true, contentOnlyImport: true, revisionAudit: true, groupedDraftCandidateRoute: true,
    candidateRoutePreserved: true, routeOwnerConflictRejected: true, missingCandidateRejected: true,
    noncanonicalCandidateRejected: true, legacyHashBatchAccepted: true, canonicalHashStoredAfterLegacyBatch: true,
    staleLegacyDescriptionRejected: true, needsReviewRevisionAccepted: true,
    constantRoundTrips: { dryRun: 2, import: 4 }, transactionRollback: true }, null, 2));
} finally {
  await pool.end();
}
