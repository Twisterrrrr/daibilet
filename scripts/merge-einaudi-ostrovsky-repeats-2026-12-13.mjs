#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const apply = process.argv.includes('--apply');
const targetPageId = '13669749-970f-4361-9d65-0434024ef359';
const pageEvents = new Map([
  ['13669749-970f-4361-9d65-0434024ef359', 'evt_6ae2777d4e5c0eeaa99ca5a5'],
  ['a70d6802-493c-4420-9b92-10e9dfb88149', 'evt_6b1bdb8b6d0ecc1db36fc350'],
  ['700ff604-9313-4b2f-9a5b-baad1a60967f', 'evt_6b1bdb738b6c90ede79c360b'],
  ['7ad164f3-bdbb-4ab0-933e-23c9b86d81e2', 'evt_6b1bdb57985475512fec27d6'],
  ['27813e77-49e3-4aad-8b27-1c92b6291381', 'evt_6b1bdb4c8b6c90ede79c356d'],
  ['b377ebad-dabf-4e4f-bd7d-7a5fca294f7d', 'evt_6b1bdb3f40b39589d5eb823f'],
  ['8e378eff-f17f-4b50-b85a-7126435beec2', 'evt_6b1bdb3036d05d372bd1b26f'],
  ['670b1e50-48f5-4ea7-b735-4c3bafb0e53f', 'evt_6b1bdb22ce9b6f24e2d31296'],
  ['cca4e25f-ecc2-45be-8a34-8c3024cd88eb', 'evt_6b1bdaa7005af90e4e2ac669'],
]);
const pageIds = [...pageEvents.keys()].sort();
const eventIds = [...pageEvents.values()].sort();
const mergeGroupKey = 'einaudi-hans-zimmer-ostrovsky-moscow';
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('Set DATABASE_URL through the approved production SSH tunnel');
const parsedUrl = new URL(databaseUrl);
if (parsedUrl.hostname !== '127.0.0.1' || parsedUrl.port !== '5433' || parsedUrl.pathname !== '/daibilet') {
  throw new Error('Refusing connection outside the confirmed daibilet SSH tunnel at 127.0.0.1:5433');
}

const dbModulePath = pathToFileURL(path.join(root, 'apps/backend/src/db.js')).href;
const helperModulePath = pathToFileURL(path.join(root, 'apps/backend/src/event-pages.js')).href;
const { createDb } = await import(dbModulePath);
const { mergeAdminEventPages } = await import(helperModulePath);
const { editorialSourceHash } = await import(pathToFileURL(path.join(root, 'apps/backend/src/editorial-text.js')).href);
const db = createDb(root);

async function readAndValidate(query) {
  const identity = (await query(`SELECT current_database() AS database, now() AS checked_at,
    current_setting('transaction_read_only') AS read_only, current_setting('server_version') AS server_version`)).rows[0];
  if (identity.database !== 'daibilet') throw new Error('Connected database is not daibilet');
  const pageResult = await query(`
    SELECT p.id,p.slug,p.title,p.status,p."isIndexable",p."publishedAt",p."canonicalPath",p."tourGroupId",p.content,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',r.id,'path',r.path,'kind',r.kind,'source',r.source) ORDER BY r.path)
        FROM "EventPageRoute" r WHERE r."eventPageId"=p.id),'[]'::jsonb) AS routes,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('eventId',e.id,'title',e.title,'cityId',e."primaryCityId",'city',c.title,
        'venueId',e."venueId",'venue',v.title,'address',v.address,'supplierId',e."supplierId",'description',COALESCE(NULLIF(BTRIM(ov.description),''),e.description),
        'eventStatus',e.status,'sourceStatus',e."sourceStatus",'mergeGroupKey',ov."mergeGroupKey",
        'sessions',(SELECT COALESCE(jsonb_agg(jsonb_build_object('startsAt',s."startsAt") ORDER BY s."startsAt"),'[]'::jsonb)
          FROM "EventSession" s WHERE s."eventId"=e.id AND s."startsAt">=now() AND s."isActive" IS NOT FALSE AND s."cancelledAt" IS NULL AND s."archivedAt" IS NULL
          AND lower(coalesce(s."sourceStatus",'')) NOT IN ('widget_blocked','paused','suspended','stopped','cancelled','canceled','draft','hidden','stand_by','closed','sales_closed','sale_closed','not_for_sale')),
        'activeOffers',(SELECT count(*)::int FROM "EventOffer" o WHERE o."eventId"=e.id AND o.active IS TRUE),
        'sources',(SELECT COALESCE(jsonb_agg(jsonb_build_object('provider',src.code::text,'externalId',l."externalId",'metaExternalId',l."metaExternalId") ORDER BY src.code::text,l."externalId"),'[]'::jsonb)
          FROM "EventSourceLink" l JOIN "Source" src ON src.id=l."sourceId" WHERE l."eventId"=e.id)
      ) ORDER BY e.id) FROM "EventPageEvent" pe JOIN "Event" e ON e.id=pe."eventId"
        LEFT JOIN "City" c ON c.id=e."primaryCityId" LEFT JOIN "Venue" v ON v.id=e."venueId" LEFT JOIN "EventOverride" ov ON ov."eventId"=e.id
        WHERE pe."eventPageId"=p.id),'[]'::jsonb) AS events
    FROM "EventPage" p WHERE p.id=ANY($1::text[]) ORDER BY p.id
  `, [pageIds]);
  if (pageResult.rows.length !== pageIds.length) throw new Error(`Expected ${pageIds.length} EventPages; found ${pageResult.rows.length}`);
  const pages = pageResult.rows;
  const linkedEvents = pages.flatMap((page) => page.events.map((event) => ({ ...event, eventPageId: page.id })));
  const actualEventIds = linkedEvents.map((event) => event.eventId).sort();
  if (actualEventIds.length !== eventIds.length || actualEventIds.some((id, i) => id !== eventIds[i])) throw new Error('The live EventPage ↔ Event links differ from the reviewed manifest');
  if (pages.some((page) => page.events.length !== 1)) throw new Error('Expected one source Event per EventPage');
  if (pages.some((page) => page.status !== 'DRAFT' || page.isIndexable !== false || page.publishedAt != null || page.tourGroupId != null)) {
    throw new Error('Every source page must remain an unpublished DRAFT/noindex page outside a TourGroup');
  }
  if (pages.some((page) => page.content?.activeEditorialText?.status === 'ACTIVE_EDITORIAL_REWRITE')) throw new Error('An active rewrite already exists on a source page');
  const cities = new Set(linkedEvents.map((event) => event.cityId));
  const cityNames = new Set(linkedEvents.map((event) => event.city));
  const venues = new Set(linkedEvents.map((event) => event.venueId));
  const titles = new Set(linkedEvents.map((event) => event.title));
  const descriptions = new Set(linkedEvents.map((event) => editorialSourceHash(event.description || '')));
  const suppliers = new Set(linkedEvents.map((event) => event.supplierId || null));
  const addresses = new Set(linkedEvents.map((event) => event.address || null));
  if (cities.size !== 1 || cityNames.size !== 1 || !cityNames.has('Москва')) throw new Error('Program pages do not resolve to one known city');
  if (venues.size !== 1 || !venues.has('venue_5d61087e6be9adfb0dd8425b')) throw new Error('Program pages do not resolve to the reviewed Ostrovsky Museum venue');
  if (addresses.size !== 1 || ![...addresses][0]) throw new Error('Program pages do not resolve to one known address');
  if (titles.size !== 1 || ![...titles][0].includes('Людовико Эйнауди')) throw new Error('Event titles no longer identify the reviewed concert program');
  if (descriptions.size !== 1) throw new Error('Effective source descriptions diverged; stop and re-review');
  if (suppliers.size !== 1) throw new Error('Organizer/supplier identity differs across the pages');
  if (linkedEvents.some((event) => event.sources.length !== 1 || event.sources[0].provider !== 'TICKETSCLOUD')) throw new Error('One or more Events do not have the expected single Ticketscloud source identity');
  if (linkedEvents.some((event) => !event.description || event.eventStatus !== 'READY')) throw new Error('One or more linked Events is no longer a ready source record');
  const saleableEventCount = linkedEvents.filter((event) => event.sessions.length > 0 && event.activeOffers > 0).length;
  if (saleableEventCount === 0) throw new Error('No linked Event currently has a saleable future session and offer');
  const groupKeys = new Set(linkedEvents.map((event) => event.mergeGroupKey || null));
  if (groupKeys.size !== 1 || (![null, mergeGroupKey].includes([...groupKeys][0]))) throw new Error('One or more Events is already assigned to another product merge group');
  const providers = new Set(linkedEvents.flatMap((event) => event.sources.map((source) => source.provider)));
  if (providers.size !== 1 || !providers.has('TICKETSCLOUD')) throw new Error('The group must contain only the reviewed Ticketscloud source');
  const pagesWithoutCurrent = pages.map((page) => ({ id: page.id, slug: page.slug, title: page.title, status: page.status,
    isIndexable: page.isIndexable, publishedAt: page.publishedAt, canonicalPath: page.canonicalPath,
    tourGroupId: page.tourGroupId, contentHasActiveRewrite: false, routes: page.routes,
    eventIds: page.events.map((event) => event.eventId) }));
  return {
    identity,
    pages: pagesWithoutCurrent,
    cityId: [...cities][0], cityName: [...cityNames][0],
    venueId: [...venues][0], venueName: linkedEvents[0].venue,
    venueAddress: linkedEvents[0].address,
    eventIds: actualEventIds,
    eventTitle: [...titles][0],
    provider: [...providers][0],
    supplierIds: [...suppliers],
    sourceDescriptionHash: [...descriptions][0],
    sessionCount: linkedEvents.reduce((sum, event) => sum + event.sessions.length, 0),
    saleableEventCount,
    sessions: linkedEvents.flatMap((event) => event.sessions.map((session) => ({ eventId: event.eventId, startsAt: session.startsAt }))).sort((a, b) => String(a.startsAt).localeCompare(String(b.startsAt))),
    activeOfferCount: linkedEvents.reduce((sum, event) => sum + event.activeOffers, 0),
    sourceRecords: linkedEvents.flatMap((event) => event.sources.map((source) => ({ eventId: event.eventId, ...source }))),
  };
}

const targetSlug = 'lyudoviko-einaudi-i-hans-cimmer-magiya-neoklassiki-i-romantika-svechei-moskva-13';
let result;
try {
  result = await db.transaction(async ({ query }) => {
    await query(apply ? 'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE' : 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const before = await readAndValidate(query);
    const target = before.pages.find((page) => page.id === targetPageId);
    if (!target || target.slug !== targetSlug) throw new Error('Reviewed target route changed');
    if (!apply) return { mode: 'dry-run', database: 'daibilet', checkedAt: before.identity.checked_at, pageCount: before.pages.length,
      eventCount: before.eventIds.length, sessionCount: before.sessionCount, saleableEventCount: before.saleableEventCount, activeOfferCount: before.activeOfferCount,
      city: before.cityName, venue: before.venueName, venueAddress: before.venueAddress,
      sourceDescriptionHash: before.sourceDescriptionHash, sourceRecords: before.sourceRecords,
      sessions: before.sessions, targetPageId, targetSlug, pages: before.pages };
    const txDb = { query, transaction: async (callback) => callback({ query }) };
    const review = { reviewed: true, targetPageId, mergeGroupKey,
      rationale: 'Одна концертная программа Сергея Арцибашева по одному идентичному исходному описанию в одном московском музее; различаются только даты и сеансы.',
      pageIds, eventIds, cityId: before.cityId, cityName: before.cityName,
      venueIds: [before.venueId], venuePolicy: { type: 'same-id' } };
    const merged = await mergeAdminEventPages(txDb, targetPageId, pageIds.filter((id) => id !== targetPageId), mergeGroupKey, null, review);
    const after = await readAndValidateMerged(query);
    if (after.targetEventIds.length !== eventIds.length || after.targetEventIds.some((id, i) => id !== eventIds[i])) throw new Error('Post-merge target membership does not match the exact reviewed Event ID set');
    if (after.sourcesStillLinked.length) throw new Error('One or more source pages still owns Event links after merge');
    if (after.targetStatus !== 'DRAFT' || after.targetIndexable !== false || after.targetCanonicalPath !== null) throw new Error('Target SEO/state changed during merge');
    return { mode: 'applied', database: 'daibilet', checkedAt: before.identity.checked_at, mergedAt: new Date().toISOString(),
      pageCountBefore: before.pages.length, eventCount: before.eventIds.length, sessionCount: before.sessionCount, saleableEventCount: before.saleableEventCount,
      activeOfferCount: before.activeOfferCount, city: before.cityName, venue: before.venueName,
      targetPageId, targetSlug, movedEventCount: merged.movedEventCount, retainedRouteCount: merged.retainedRouteCount,
      resultingEventIds: after.targetEventIds, sourceDescriptionHash: before.sourceDescriptionHash,
      sourceRecords: before.sourceRecords, sessions: before.sessions, pageAliases: after.aliases };
  });
  const reportDir = path.join(root, 'data/editorial/review');
  fs.mkdirSync(reportDir, { recursive: true });
  const reportPath = path.join(reportDir, 'einaudi-ostrovsky-repeat-session-merge-2026-12-13.json');
  fs.writeFileSync(reportPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ ...result, reportPath }, null, 2));
} finally {
  await db.close();
}

async function readAndValidateMerged(query) {
  const result = await query(`SELECT p.id,p.status,p."isIndexable",p."canonicalPath",
    ARRAY(SELECT pe."eventId" FROM "EventPageEvent" pe WHERE pe."eventPageId"=p.id ORDER BY pe."eventId") AS "targetEventIds",
    ARRAY(SELECT route.path FROM "EventPageRoute" route WHERE route."eventPageId"=p.id AND route.source LIKE 'eventpage-merge:%' ORDER BY route.path) AS aliases,
    ARRAY(SELECT id FROM "EventPage" source WHERE source.id=ANY($1::text[])
      AND source.id<>$2 AND EXISTS(SELECT 1 FROM "EventPageEvent" pe WHERE pe."eventPageId"=source.id)) AS "sourcesStillLinked"
    FROM "EventPage" p WHERE p.id=$2`, [pageIds, targetPageId]);
  if (!result.rowCount) throw new Error('Merged target disappeared');
  const row = result.rows[0];
  return { targetEventIds: row.targetEventIds.sort(), aliases: row.aliases, sourcesStillLinked: row.sourcesStillLinked,
    targetStatus: row.status, targetIndexable: row.isIndexable, targetCanonicalPath: row.canonicalPath };
}
