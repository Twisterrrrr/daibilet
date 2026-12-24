const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { createRequire } = require("module");

const rootDir = path.resolve(__dirname, "..");
loadRootEnv(rootDir);

const { syncProviderLinksForSource } = require("./lib/provider-link-sync");
const { EVENT_UPSERT_STATUS, EVENT_UPSERT_SLUG } = require("./lib/event-import-guard");
const { normalizeImportEventTitle } = require("./lib/event-title-normalize");
const { ENTERTAINMENT_DISCO_TAXONOMY, isDiscoOrPartyEvent } = require("./lib/event-taxonomy");
const { applyVenueAddressCanon } = require("./lib/venue-address-overrides");
const { deactivateMissingTicketscloudEvents } = require("./lib/tc-deactivate-missing");
const { resolveTicketscloudCityId } = require("./lib/tc-city-resolve");
const { ensureEventPageShells } = require("./lib/event-page-provision");
const { scheduleEditorialRegistryRefresh } = require("./lib/editorial-registry-refresh");

const requireFromDbPackage = createRequire(path.join(rootDir, "packages", "db", "package.json"));

const catalogPath = path.join(rootDir, "data", "ticketscloud", "catalog.public.json");
const summaryPath = path.join(rootDir, "data", "ticketscloud", "summary.public.json");
const providerMetadataPath = path.join(rootDir, "data", "ticketscloud", "provider-metadata.private.json");
const connectionString = process.env.DATABASE_URL || "postgresql://daibilet:daibilet@127.0.0.1:5437/daibilet";
let pool;

function getPool() {
  if (!pool) {
    const { Pool } = requireFromDbPackage("pg");
    pool = new Pool({ connectionString, max: 3 });
  }
  return pool;
}

const TICKETSCLOUD_SOURCE_ID = "src_ticketscloud";

class CatalogRowError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "CatalogRowError";
    this.rowError = true;
    this.details = details;
  }
}

function normalizeExternalId(value) {
  return String(value ?? "").trim();
}

const CATEGORIES = [
  ["cat_excursions", "ekskursii", "Экскурсии", 10],
  ["cat_museums_art", "muzei-i-art", "Музеи и арт", 20],
  ["cat_events", "meropriyatiya", "Мероприятия", 30],
  ["cat_active", "aktivnyy-otdyh", "Активный отдых", 40],
  ["cat_entertainment", "razvlecheniya", "Развлечения", 50],
];

const SOURCE_CATEGORY_TO_CATEGORY = new Map([
  ["Экскурсии", "cat_excursions"],
  ["Музеи", "cat_museums_art"],
  ["Развитие", "cat_museums_art"],
  ["Концерты", "cat_events"],
  ["Шоу", "cat_events"],
  ["Театры", "cat_events"],
  ["Фестивали", "cat_events"],
  ["Вечеринки", "cat_events"],
  ["Спорт", "cat_active"],
  ["Детям", "cat_entertainment"],
]);

async function main() {
  if (!fs.existsSync(catalogPath)) {
    throw new Error(`Missing catalog file: ${catalogPath}. Run npm run tc:full-sync first.`);
  }

  const catalogSnapshot = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
  const catalog = catalogSnapshot.events || [];
  if (!fs.existsSync(providerMetadataPath)) {
    throw new Error(`Missing private Ticketscloud metadata file: ${providerMetadataPath}. Run npm run tc:full-sync first.`);
  }
  const providerMetadataSnapshot = JSON.parse(fs.readFileSync(providerMetadataPath, "utf8"));
  const providerMetadata = providerMetadataSnapshot.events || [];
  const summary = fs.existsSync(summaryPath) ? JSON.parse(fs.readFileSync(summaryPath, "utf8")) : null;
  assertCatalogSnapshot(catalog, summary);
  assertProviderMetadataSnapshot(catalog, providerMetadata, catalogSnapshot.snapshotId, providerMetadataSnapshot.snapshotId);
  const stats = await importCatalogEvents(catalog, {
    mode: "catalog JSON upsert import",
    summary,
    providerMetadata,
    skipMissingFromCatalog: false,
    endPool: true,
  });
  scheduleEditorialRegistryRefresh(rootDir, 'Ticketscloud full catalog import');
  console.log(JSON.stringify(stats, null, 2));
  if (stats.partial) process.exitCode = 1;
}

function assertProviderMetadataSnapshot(catalog, providerMetadata, catalogSnapshotId, metadataSnapshotId) {
  if (!catalogSnapshotId || catalogSnapshotId !== metadataSnapshotId) {
    throw new Error("Ticketscloud catalog/private metadata snapshot IDs differ; import aborted");
  }
  if (!Array.isArray(providerMetadata) || providerMetadata.length !== catalog.length) {
    throw new Error(
      `Ticketscloud provider metadata count mismatch: catalog=${catalog.length}, metadata=${providerMetadata?.length ?? "invalid"}`,
    );
  }
  const catalogIds = new Set(catalog.map((event) => normalizeExternalId(event.externalId)));
  const metadataIds = providerMetadata.map((item) => normalizeExternalId(item?.externalId));
  const uniqueMetadataIds = new Set(metadataIds.filter(Boolean));
  if (
    metadataIds.some((id) => !id || !catalogIds.has(id)) ||
    uniqueMetadataIds.size !== providerMetadata.length ||
    uniqueMetadataIds.size !== catalogIds.size
  ) {
    throw new Error("Ticketscloud provider metadata identity check failed; import aborted");
  }
}

function assertCatalogSnapshot(catalog, summary) {
  if (!Array.isArray(catalog) || !catalog.length) {
    throw new Error("Ticketscloud snapshot is empty or malformed; import aborted");
  }

  const expectedCount = Number(summary?.counts?.events);
  if (Number.isFinite(expectedCount) && expectedCount !== catalog.length) {
    throw new Error(
      `Ticketscloud snapshot count mismatch: summary=${expectedCount}, catalog=${catalog.length}`,
    );
  }

  const ids = catalog.map((event) => normalizeExternalId(event?.externalId));
  const missingIds = ids.filter((id) => !id).length;
  const uniqueIds = new Set(ids.filter(Boolean));
  if (missingIds || uniqueIds.size !== catalog.length) {
    throw new Error(
      `Ticketscloud snapshot identity check failed: rows=${catalog.length}, unique=${uniqueIds.size}, missing=${missingIds}`,
    );
  }
}

function validateCatalogEvent(event) {
  const errors = [];
  if (!event || typeof event !== "object" || Array.isArray(event)) return ["event must be an object"];
  const externalId = normalizeExternalId(event.externalId);
  if (!externalId || externalId.length > 160) errors.push("externalId is required and must be <= 160 characters");
  if (typeof event.title !== "string" || !event.title.trim()) errors.push("title is required");
  if (event.description != null && typeof event.description !== "string") errors.push("description must be a string");
  if (!new Set(["PUBLIC", "STAND_BY"]).has(String(event.status || ""))) errors.push("status must be PUBLIC or STAND_BY");
  if (!new Set(["single", "recurring", "open_date"]).has(String(event.eventType || ""))) errors.push("eventType is unsupported");
  for (const field of ["tags", "ticketSets"]) {
    if (event[field] != null && !Array.isArray(event[field])) errors.push(`${field} must be an array`);
  }
  if (event.venue != null && (typeof event.venue !== "object" || Array.isArray(event.venue))) errors.push("venue must be an object");
  if (event.category != null && (typeof event.category !== "object" || Array.isArray(event.category))) errors.push("category must be an object");
  return errors;
}

/**
 * Upsert normalized catalog events into Postgres (same path as full import).
 * @param {object[]} catalog
 * @param {{ mode?: string, summary?: object|null, providerMetadata?: object[], skipMissingFromCatalog?: boolean, endPool?: boolean }} options
 */
async function importCatalogEvents(catalog, options = {}) {
  getPool();
  const startedAt = new Date();
  const client = await pool.connect();
  const syncId = `sync_tc_${Date.now()}`;
  const importedExternalIds = new Set();
  const skipMissingFromCatalog = Boolean(options.skipMissingFromCatalog);
  const summary = options.summary ?? null;
  const metadataByExternalId = new Map(
    (options.providerMetadata || []).map((item) => [normalizeExternalId(item.externalId), { ...item, externalId: normalizeExternalId(item.externalId) }]),
  );
  // Keep the excluded-provider decision in one shared policy module (plain
  // ESM so the backend read paths and the CJS import script can both use it).
  const excludedProviderScope = await import('../apps/backend/src/excluded-provider-scope.js');

  const stats = {
    sourceEvents: catalog.length,
    importedEvents: 0,
    excludedProviderEvents: 0,
    sessions: 0,
    offers: 0,
    tags: 0,
    venues: 0,
    cities: 0,
    offersWithWidgetUrl: 0,
    eventsWithoutWidgetUrl: 0,
    missingFromCatalog: 0,
    missingDeactivatedEvents: 0,
    missingDeactivatedSessions: 0,
    missingDeactivatedOffers: 0,
    providerLinks: 0,
    snapshotLinkedEvents: 0,
    snapshotMissingLinks: 0,
    eventPagesCreated: 0,
    eventPagesExisting: 0,
    eventPagesSkipped: 0,
    eventPageSchemaAvailable: null,
    providerMetadataRows: 0,
    rejectedEvents: [],
  };

  let transactionStarted = false;
  try {
    // Keep the run marker outside the catalog transaction so a later rollback
    // does not erase the failure record along with the imported catalog rows.
    await ensureSource(pool);
    await pool.query(
      `
        insert into "SourceSyncRun" (id, "sourceId", status, mode, "startedAt", stats)
        values ($1, $2, 'RUNNING', $3, $4, $5::jsonb)
      `,
      [
        syncId,
        TICKETSCLOUD_SOURCE_ID,
        options.mode || "catalog JSON upsert import",
        startedAt.toISOString(),
        JSON.stringify({ summaryCounts: summary?.counts || null, skipMissingFromCatalog }),
      ],
    );

    await client.query("BEGIN");
    transactionStarted = true;
    await ensureCategories(client);

    const beforeResult = await client.query(
      `select count(*)::int as count from "EventSourceLink" where "sourceId" = $1`,
      [TICKETSCLOUD_SOURCE_ID],
    );
    stats.eventsBefore = beforeResult.rows[0]?.count ?? 0;

    const rowResults = await processCatalogEventRows(client, catalog, {
      summary,
      metadataByExternalId,
      isExcludedHpProviderEvent: excludedProviderScope.isExcludedHpProviderEvent,
      isExcludedHpVenueId: excludedProviderScope.isExcludedHpVenueId,
      persistEvent: (event, cityIdCache, context) => importCatalogEvent(client, event, summary, cityIdCache, context),
      persistMetadata: (metadata) => upsertTicketscloudProviderMetadata(client, metadata),
    });
    const importedEventIds = rowResults.importedEventIds;
    const importedExternalIds = new Set(rowResults.importedExternalIds);
    stats.excludedProviderEvents = rowResults.excludedProviderEvents || 0;
    stats.rejectedEvents = rowResults.rejectedEvents;
    stats.providerMetadataRows = rowResults.providerMetadataRows;
    stats.importedEvents = rowResults.importedEvents;
    stats.sessions = rowResults.sessions;
    stats.offers = rowResults.offers;
    stats.tags = rowResults.tags;
    stats.venues = rowResults.venues;
    stats.cities = rowResults.cities;
    stats.offersWithWidgetUrl = rowResults.offersWithWidgetUrl;
    stats.eventsWithoutWidgetUrl = rowResults.eventsWithoutWidgetUrl;
    stats.partial = stats.rejectedEvents.length > 0;
    stats.rejectedCount = stats.rejectedEvents.length;
    stats.rejectedExternalIds = [...new Set(stats.rejectedEvents.map((item) => item.externalId || `row:${item.row}`))];

    const snapshotCoverageResult = await client.query(
      `
        select count(distinct "externalId")::int as count
        from "EventSourceLink"
        where "sourceId" = $1
          and "externalId" = any($2::text[])
      `,
      [TICKETSCLOUD_SOURCE_ID, [...importedExternalIds]],
    );
    stats.snapshotLinkedEvents = snapshotCoverageResult.rows[0]?.count ?? 0;
    stats.snapshotMissingLinks = importedExternalIds.size - stats.snapshotLinkedEvents;
    assertCatalogCoverage([...importedExternalIds], stats.snapshotLinkedEvents);

    if (shouldReconcileMissingCatalogRows({ partial: stats.partial, skipMissingFromCatalog })) {
      const missingResult = await client.query(
        `
          select count(*)::int as count
          from "EventSourceLink"
          where "sourceId" = $1
            and "externalId" <> all($2::text[])
        `,
        [TICKETSCLOUD_SOURCE_ID, [...importedExternalIds]],
      );
      stats.missingFromCatalog = missingResult.rows[0]?.count ?? 0;

      const deactivated = await deactivateMissingTicketscloudEvents(client, importedExternalIds);
      stats.missingDeactivatedEvents = deactivated.eventsMarked;
      stats.missingDeactivatedSessions = deactivated.sessionsMarked;
      stats.missingDeactivatedOffers = deactivated.offersMarked;
    }

    const eventPageStats = await ensureEventPageShells(client, importedEventIds);
    stats.eventPageSchemaAvailable = eventPageStats.available;
    stats.eventPagesCreated = eventPageStats.created;
    stats.eventPagesExisting = eventPageStats.existing;
    stats.eventPagesSkipped = eventPageStats.skipped;

    const providerLinkStats = await syncProviderLinksForSource(
      client,
      TICKETSCLOUD_SOURCE_ID,
      skipMissingFromCatalog ? { eventIds: importedEventIds } : undefined,
    );
    stats.providerLinks = providerLinkStats.total;
    stats.providerLinksFiltered = Boolean(skipMissingFromCatalog);

    const afterResult = await client.query(
      `select count(*)::int as count from "EventSourceLink" where "sourceId" = $1`,
      [TICKETSCLOUD_SOURCE_ID],
    );
    stats.eventsAfter = afterResult.rows[0]?.count ?? 0;
    stats.newEvents = Math.max(0, stats.eventsAfter - stats.eventsBefore);
    stats.durationMs = Date.now() - startedAt.getTime();

    await client.query(
      `
        update "SourceSyncRun"
        set status = $4::"SyncStatus", "finishedAt" = $2, stats = $3::jsonb,
            error = CASE WHEN $4::text = 'FAILED' THEN 'Partial catalog import; rejected rows are recorded in stats' ELSE NULL END
        where id = $1
      `,
      [syncId, new Date().toISOString(), JSON.stringify(stats), catalogSyncRunStatus(stats.partial)],
    );
    await client.query("COMMIT");
    return stats;
  } catch (error) {
    if (transactionStarted) await client.query("ROLLBACK");
    try {
      await pool.query(
        `
          update "SourceSyncRun"
          set status = 'FAILED', "finishedAt" = $2, error = $3
          where id = $1
        `,
        [syncId, new Date().toISOString(), error instanceof Error ? error.stack || error.message : String(error)],
      );
    } catch {
      // Ignore sync status write failures after rollback.
    }
    throw error;
  } finally {
    client.release();
    if (options.endPool !== false) {
      await pool.end();
    }
  }
}

async function processCatalogEventRows(client, catalog, { summary, metadataByExternalId = new Map(), persistEvent, persistMetadata, isExcludedHpProviderEvent = null, isExcludedHpVenueId = null }) {
  const result = {
    importedExternalIds: [], importedEventIds: [], rejectedEvents: [], providerMetadataRows: 0,
    importedEvents: 0, excludedProviderEvents: 0, sessions: 0, offers: 0, tags: 0, venues: 0, cities: 0,
    offersWithWidgetUrl: 0, eventsWithoutWidgetUrl: 0,
  };
  const cityIdCache = new Map();
  for (let index = 0; index < catalog.length; index += 1) {
    const event = catalog[index];
    const externalId = normalizeExternalId(event?.externalId);
    const validationErrors = validateCatalogEvent(event);
    if (validationErrors.length) {
      result.rejectedEvents.push({ externalId: externalId || null, row: index + 1, stage: "validation", reasons: validationErrors });
      continue;
    }
    const metadata = metadataByExternalId.get(externalId);
    const providerExcluded = Boolean(isExcludedHpProviderEvent?.({
      eventId: `evt_${externalId}`,
      venueId: event?.venue?.id ? `venue_${String(event.venue.id).replace(/[^a-zA-Z0-9_]+/g, '_').slice(0, 80)}` : null,
      cityId: event?.venue?.city?.id ? `city_${String(event.venue.city.id).replace(/[^a-zA-Z0-9_]+/g, '_').slice(0, 80)}` : null,
      sourceLinks: [{
        sourceId: TICKETSCLOUD_SOURCE_ID,
        sourceCode: 'TICKETSCLOUD',
        externalId,
        metaExternalId: event?.metaExternalId || null,
        organizerId: metadata?.organizerId || null,
      }],
    }));
    const normalizedEvent = { ...event, externalId };
    await client.query("SAVEPOINT tc_event_import");
    let rowStats;
    let metadataRows = 0;
    const cityCacheBeforeRow = new Map(cityIdCache);
    try {
      rowStats = await persistEvent(normalizedEvent, cityIdCache, {
        excludedProvider: providerExcluded,
        ...(isExcludedHpVenueId ? { isExcludedHpVenueId } : {}),
      });
      if (metadata) {
        await persistMetadata(metadata);
        metadataRows = 1;
      }
      await client.query("RELEASE SAVEPOINT tc_event_import");
    } catch (error) {
      await client.query("ROLLBACK TO SAVEPOINT tc_event_import");
      await client.query("RELEASE SAVEPOINT tc_event_import");
      cityIdCache.clear();
      for (const [key, value] of cityCacheBeforeRow) cityIdCache.set(key, value);
      // Only errors explicitly marked as row-level input problems are isolated.
      if (!(error instanceof CatalogRowError) && error?.rowError !== true) throw error;
      result.rejectedEvents.push({ externalId, row: index + 1, stage: "normalization_or_write", reasons: [error instanceof Error ? error.message : String(error)] });
      continue;
    }
    result.importedExternalIds.push(externalId);
    result.importedEvents += 1;
    if (providerExcluded) result.excludedProviderEvents += 1;
    result.providerMetadataRows += metadataRows;
    if (rowStats.eventId) result.importedEventIds.push(rowStats.eventId);
    result.sessions += rowStats.sessions;
    result.offers += rowStats.offers;
    result.tags += rowStats.tags;
    if (rowStats.venue) result.venues += 1;
    if (rowStats.city) result.cities += 1;
    if (rowStats.hasWidgetUrl) result.offersWithWidgetUrl += 1;
    else result.eventsWithoutWidgetUrl += 1;
  }
  return result;
}

function shouldReconcileMissingCatalogRows({ partial, skipMissingFromCatalog }) {
  return !partial && !skipMissingFromCatalog;
}

function assertCatalogCoverage(importedExternalIds, linkedCount) {
  const missing = importedExternalIds.length - Number(linkedCount || 0);
  if (missing !== 0) {
    throw new Error(`Ticketscloud import coverage check failed: snapshot=${importedExternalIds.length}, linked=${linkedCount}`);
  }
}

function catalogSyncRunStatus(partial) {
  return partial ? "FAILED" : "SUCCESS";
}

async function importProviderMetadata(providerMetadata, options = {}) {
  getPool();
  if (!Array.isArray(providerMetadata) || !providerMetadata.length) {
    throw new Error("Ticketscloud provider metadata is empty or malformed; import aborted");
  }
  const client = await pool.connect();
  const batchSize = 500;
  let imported = 0;
  try {
    await client.query("BEGIN");
    const source = await client.query(`select id from "Source" where id = $1`, [TICKETSCLOUD_SOURCE_ID]);
    if (!source.rowCount) {
      throw new Error("Ticketscloud source is missing; run the catalog import before metadata-only import");
    }

    for (let offset = 0; offset < providerMetadata.length; offset += batchSize) {
      const batch = providerMetadata.slice(offset, offset + batchSize).map((metadata) => {
        const payload = {
          organizerId: metadata.organizerId || null,
          seller: metadata.seller || null,
          artistIds: Array.isArray(metadata.artistIds) ? metadata.artistIds : [],
        };
        const payloadText = JSON.stringify(payload);
        return {
          externalId: normalizeExternalId(metadata.externalId),
          payload,
          payloadHash: sha256(payloadText),
        };
      });
      await client.query(
        `
          with batch as (
            select *
            from jsonb_to_recordset($2::jsonb) as item("externalId" text, payload jsonb, "payloadHash" text)
          )
          insert into "RawImportRecord" (id, "sourceId", "entityType", "externalId", payload, "payloadHash", "importedAt")
          select 'raw_tc_provider_meta_' || batch."externalId", $1, 'event_provider_metadata', batch."externalId",
            batch.payload, batch."payloadHash", now()
          from batch
          on conflict ("sourceId", "entityType", "externalId") do update set
            payload = excluded.payload,
            "payloadHash" = excluded."payloadHash",
            "importedAt" = excluded."importedAt"
          where "RawImportRecord"."payloadHash" is distinct from excluded."payloadHash"
        `,
        [TICKETSCLOUD_SOURCE_ID, JSON.stringify(batch)],
      );
      imported += batch.length;
    }
    await client.query("COMMIT");
    return { source: TICKETSCLOUD_SOURCE_ID, providerMetadataRows: imported, batchSize };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    if (options.endPool !== false) await pool.end();
  }
}

async function importCatalogEvent(client, event, summary, cityIdCache, { excludedProvider = false, isExcludedHpVenueId = null } = {}) {
  const rowStats = { eventId: null, sessions: 0, offers: 0, tags: 0, venue: false, city: false, hasWidgetUrl: false };
  const externalId = normalizeExternalId(event.externalId);
  event = { ...event, externalId };
  const eventId = id("evt", externalId);
  rowStats.eventId = eventId;
  const venue = event.venue || {};
  const city = venue.city || {};
  const cityId = city.id ? id("city", city.id) : null;
  const venueId = venue.id ? id("venue", venue.id) : null;
  const categoryId = resolveCatalogCategoryId(event);
  const kind = eventKind(event.eventType);
  const priceFromRub = money(event.priceFrom);
  const ticketsVacant = intOrNull(event.ticketsAmountVacant);
  const status = excludedProvider
    ? "HIDDEN"
    : event.imageUrl && (priceFromRub || priceFromRub === 0) && (event.startsAt || kind === "OPEN_DATE") ? "READY" : "REVIEW";
  const widgetUrl = buildTicketscloudWidgetUrl(externalId);

  let resolvedCityId = cityId;
  if (cityId && city.name) {
    resolvedCityId = await resolveTicketscloudCityId(client, {
      cityId,
      citySlug: slugify(city.name),
      cityName: city.name,
    }, cityIdCache);
    rowStats.city = true;
  }

  let resolvedVenueId = venueId;
  if (venueId) {
    const venueEvents =
      summary?.topVenues?.find((item) => item.id === venue.id)?.events || 0;
    const venueSlug = slugify(`${venue.name || "venue"}-${venue.id}`);
    const existingBySlug = await client.query(`select id from "Venue" where slug = $1 limit 1`, [venueSlug]);
    const targetVenueId = existingBySlug.rows[0]?.id || venueId;
    const excludedVenue = Boolean(excludedProvider && isExcludedHpVenueId?.(targetVenueId));
    const canon = applyVenueAddressCanon({
      id: targetVenueId,
      title: venue.name || "Площадка без названия",
      name: venue.name || "Площадка без названия",
      address: venue.address || null,
      city: city?.name || null,
      slug: venueSlug,
    });
    const venueResult = await client.query(
      `
        insert into "Venue" (
          id, slug, title, description, "cityId", address, latitude, longitude, kind, "pageStatus", "isIndexable", "createdAt", "updatedAt"
        )
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, false, now(), now())
        on conflict (id) do update set
          title = excluded.title,
          description = case
            when "Venue"."descriptionOverridden" then "Venue".description
            else coalesce(excluded.description, "Venue".description)
          end,
          "cityId" = excluded."cityId",
          address = excluded.address,
          latitude = excluded.latitude,
          longitude = excluded.longitude,
          kind = case
            when "Venue".kind in ('MUSEUM_ART_SPACE', 'THEATER', 'CONCERT_HALL', 'CLUB_BAR_RESTAURANT', 'ATTRACTION')
            then "Venue".kind
            else excluded.kind
          end,
          "pageStatus" = case
            when $11 then 'HIDDEN'::"VenuePageStatus"
            when "Venue"."pageStatus" in ('PUBLISHED', 'HIDDEN') then "Venue"."pageStatus"
            else 'CANDIDATE'::"VenuePageStatus"
          end,
          "isIndexable" = case
            when $11 then false
            when "Venue"."pageStatus" = 'PUBLISHED' then "Venue"."isIndexable"
            else false
          end,
          "updatedAt" = now()
        returning id
      `,
      [
        targetVenueId,
        venueSlug,
        canon.title || "Площадка без названия",
        venue.description || null,
        resolvedCityId,
        canon.address || null,
        venue.coordinates?.latitude ?? null,
        venue.coordinates?.longitude ?? null,
        venueKind(venue.typeGuess),
        excludedVenue ? "HIDDEN" : venuePageStatus(venue.typeGuess, venueEvents),
        excludedVenue,
      ],
    );
    resolvedVenueId = venueResult.rows[0]?.id || targetVenueId;
    rowStats.venue = true;
  }

  const tagLinks = [];
  for (const tag of event.tags || []) {
    if (!tag.id || !tag.name) continue;
    const tagId = id("tag", tag.id);
    await client.query(
      `
        insert into "Tag" (id, slug, title)
        values ($1, $2, $3)
        on conflict (id) do update set title = excluded.title
      `,
      [tagId, slugify(`${tag.name}-${tag.id}`), tag.name],
    );
    tagLinks.push({ eventId, tagId });
  }

  await client.query(
    `
      insert into "Event" (
        id, title, slug, description, kind, status, "sourceStatus", "ageLimit", "imageUrl",
        "priceFromRub", "ticketsVacant", "primaryCityId", "venueId", "categoryId", "seoImportPending", "createdAt", "updatedAt"
      )
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, true, now(), now())
      on conflict (id) do update set
        title = excluded.title,
        ${EVENT_UPSERT_SLUG},
        description = excluded.description,
        kind = excluded.kind,
        ${EVENT_UPSERT_STATUS},
        "sourceStatus" = excluded."sourceStatus",
        "ageLimit" = excluded."ageLimit",
        "imageUrl" = excluded."imageUrl",
        "priceFromRub" = excluded."priceFromRub",
        "ticketsVacant" = excluded."ticketsVacant",
        "primaryCityId" = excluded."primaryCityId",
        "venueId" = excluded."venueId",
        "categoryId" = excluded."categoryId",
        "updatedAt" = now()
    `,
    [
      eventId,
      normalizeImportEventTitle(event.title) || "Событие без названия",
      buildEventSlug(event.title || "event", externalId),
      event.description || null,
      kind,
      status,
      event.status || null,
      event.ageLimit || null,
      event.imageUrl || null,
      priceFromRub,
      ticketsVacant,
      resolvedCityId,
      resolvedVenueId,
      categoryId,
    ],
  );
  if (excludedProvider) {
    // Existing editorial overrides must not keep an excluded supplier READY:
    // force the public status and indexability back to private on every sync.
    await client.query(
      `update "Event"
          set status = 'HIDDEN'::"PublishStatus", "isIndexable" = false, "updatedAt" = now()
        where id = $1`,
      [eventId],
    );
  }

  for (const link of tagLinks) {
    await client.query(
      `
        insert into "EventTag" ("eventId", "tagId")
        values ($1, $2)
        on conflict ("eventId", "tagId") do nothing
      `,
      [link.eventId, link.tagId],
    );
    rowStats.tags += 1;
  }

  const payloadText = JSON.stringify(event.raw || event);
  await client.query(
    `
      insert into "RawImportRecord" (id, "sourceId", "entityType", "externalId", payload, "payloadHash", "importedAt")
      values ($1, $2, 'event', $3, $4::jsonb, $5, now())
      on conflict ("sourceId", "entityType", "externalId") do update set
        payload = excluded.payload,
        "payloadHash" = excluded."payloadHash",
        "importedAt" = excluded."importedAt"
      where "RawImportRecord"."payloadHash" is distinct from excluded."payloadHash"
    `,
    [`raw_tc_event_${externalId}`, TICKETSCLOUD_SOURCE_ID, externalId, payloadText, sha256(payloadText)],
  );

  await client.query(
    `
      insert into "EventSourceLink" (id, "eventId", "sourceId", "externalId", "metaExternalId", "sourceUrl", "updatedAt")
      values ($1, $2, $3, $4, $5, $6, now())
      on conflict ("sourceId", "externalId") do update set
        "eventId" = excluded."eventId",
        "metaExternalId" = excluded."metaExternalId",
        "sourceUrl" = excluded."sourceUrl",
        "updatedAt" = excluded."updatedAt"
    `,
    [
      id("link", externalId),
      eventId,
      TICKETSCLOUD_SOURCE_ID,
      externalId,
      event.metaExternalId || null,
      buildTicketscloudWidgetUrl(externalId),
    ],
  );

  if (event.startsAt || event.endsAt) {
    await client.query(
      `
        insert into "EventSession" (
          id, "eventId", "startsAt", "endsAt", "sourceStatus", "priceFromRub", "ticketsVacant", "externalId"
        )
        values ($1, $2, $3, $4, $5, $6, $7, $8)
        on conflict (id) do update set
          "startsAt" = excluded."startsAt",
          "endsAt" = excluded."endsAt",
          "sourceStatus" = excluded."sourceStatus",
          "priceFromRub" = excluded."priceFromRub",
          "ticketsVacant" = excluded."ticketsVacant",
          "externalId" = excluded."externalId",
          "isActive" = case
            when "EventSession"."archivedAt" is not null
              and excluded."startsAt" >= now()
              and excluded."sourceStatus" in ('PUBLIC', 'STAND_BY')
              and "EventSession"."cancelledAt" is null
            then true
            else "EventSession"."isActive"
          end,
          "archivedAt" = case
            when "EventSession"."archivedAt" is not null
              and excluded."startsAt" >= now()
              and excluded."sourceStatus" in ('PUBLIC', 'STAND_BY')
              and "EventSession"."cancelledAt" is null
            then null
            else "EventSession"."archivedAt"
          end,
          "archiveReason" = case
            when "EventSession"."archivedAt" is not null
              and excluded."startsAt" >= now()
              and excluded."sourceStatus" in ('PUBLIC', 'STAND_BY')
              and "EventSession"."cancelledAt" is null
            then null
            else "EventSession"."archiveReason"
          end
      `,
      [
        id("sess", externalId),
        eventId,
        event.startsAt || null,
        event.endsAt || null,
        event.status || null,
        priceFromRub,
        ticketsVacant,
        externalId,
      ],
    );
    rowStats.sessions += 1;
  }

  await upsertTicketscloudOffers(client, {
    eventId,
    externalId,
    event,
    priceFromRub,
    widgetUrl,
    rowStats,
  });

  if (excludedProvider) {
    await client.query(
      `update "EventSession"
          set "isActive" = false,
              "sourceStatus" = 'hidden',
              "cancelledAt" = coalesce("cancelledAt", now())
        where "eventId" = $1
          and ("isActive" is distinct from false
            or "cancelledAt" is null
            or lower(coalesce("sourceStatus", '')) <> 'hidden')`,
      [eventId],
    );
    await client.query(
      `update "EventOffer"
          set active = false
        where "eventId" = $1
          and "sourceCode" = 'TICKETSCLOUD'
          and active is distinct from false`,
      [eventId],
    );
  }

  return rowStats;
}

async function upsertTicketscloudOffers(client, { eventId, externalId, event, priceFromRub, widgetUrl, rowStats }) {
  const ticketSets = Array.isArray(event.ticketSets) ? event.ticketSets : [];
  const namedSets = ticketSets
    .map((set, index) => {
      const prices = (set.prices || []).filter((price) => Number.isFinite(price) && price >= 100);
      if (!prices.length) return null;
      const setId = set.id != null ? String(set.id) : String(index);
      return {
        setId,
        title: String(set.name || "Билет").trim() || "Билет",
        priceRub: Math.min(...prices),
        sortOrder: index,
      };
    })
    .filter(Boolean);

  // A set can disappear or change id while the event remains in the snapshot.
  // Disable the previous per-event snapshot first, then reactivate only current rows.
  await client.query(
    `
      update "EventOffer"
      set active = false
      where "eventId" = $1
        and "sourceCode" = 'TICKETSCLOUD'
        and active is not false
    `,
    [eventId],
  );

  if (namedSets.length) {
    for (const set of namedSets) {
      await client.query(
        `
          insert into "EventOffer" (
            id, "eventId", "sourceCode", title, "priceRub", "widgetUrl", payload, active
          )
          values ($1, $2, 'TICKETSCLOUD', $3, $4, $5, $6::jsonb, true)
          on conflict (id) do update set
            title = excluded.title,
            "priceRub" = excluded."priceRub",
            "widgetUrl" = excluded."widgetUrl",
            payload = excluded.payload,
            active = excluded.active
        `,
        [
          id("offer", `${externalId}_${set.setId}`),
          eventId,
          set.title,
          set.priceRub,
          widgetUrl,
          JSON.stringify({
            source: "ticketscloud",
            externalId,
            setId: set.setId,
            sortOrder: set.sortOrder,
          }),
        ],
      );
      rowStats.offers += 1;
    }

    rowStats.hasWidgetUrl = Boolean(widgetUrl);
    return;
  }

  if (priceFromRub == null) return;

  await client.query(
    `
      insert into "EventOffer" (
        id, "eventId", "sourceCode", title, "priceRub", "widgetUrl", payload, active
      )
      values ($1, $2, 'TICKETSCLOUD', $3, $4, $5, $6::jsonb, true)
      on conflict (id) do update set
        title = excluded.title,
        "priceRub" = excluded."priceRub",
        "widgetUrl" = excluded."widgetUrl",
        payload = excluded.payload,
        active = excluded.active
    `,
    [
      id("offer", externalId),
      eventId,
      "Ticketscloud widget",
      priceFromRub,
      widgetUrl,
      JSON.stringify({ source: "ticketscloud", externalId }),
    ],
  );
  rowStats.offers += 1;
  rowStats.hasWidgetUrl = Boolean(widgetUrl);
}

async function ensureSource(client) {
  await client.query(
    `
      insert into "Source" (id, code, name, enabled, "createdAt", "updatedAt")
      values ($1, 'TICKETSCLOUD', 'Ticketscloud', true, now(), now())
      on conflict (code) do update set
        name = excluded.name,
        enabled = excluded.enabled,
        "updatedAt" = excluded."updatedAt"
    `,
    [TICKETSCLOUD_SOURCE_ID],
  );
}

async function ensureCategories(client) {
  for (const [categoryId, slug, title, position] of CATEGORIES) {
    await client.query(
      `
        insert into "Category" (id, slug, title, position)
        values ($1, $2, $3, $4)
        on conflict (slug) do update set
          title = excluded.title,
          position = excluded.position
      `,
      [categoryId, slug, title, position],
    );
  }
}

function buildTicketscloudWidgetUrl(eventExternalId) {
  const token = process.env.TICKETSCLOUD_WIDGET_TOKEN || process.env.TC_WIDGET_TOKEN;
  if (!token || !eventExternalId) return null;
  // Bare JWT in query - `r:` prefix → TicketsCloud HTTPForbidden/bad token on direct open.
  const normalizedToken = token.startsWith("r:") ? token.slice(2) : token;
  const url = new URL(process.env.TICKETSCLOUD_WIDGET_BASE_URL || "https://ticketscloud.com/v1/widgets/common");
  url.searchParams.set("token", normalizedToken);
  url.searchParams.set("event", eventExternalId);
  return url.toString();
}

function loadRootEnv(projectRoot) {
  const envPath = path.join(projectRoot, ".env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex <= 0) continue;
    const key = trimmed.slice(0, separatorIndex).trim();
    const value = trimmed.slice(separatorIndex + 1).trim().replace(/^['"]|['"]$/g, "");
    if (key && process.env[key] == null) process.env[key] = value;
  }
}

function id(prefix, raw) {
  return `${prefix}_${String(raw).replace(/[^a-zA-Z0-9_]+/g, "_").slice(0, 80)}`;
}

function money(input) {
  const value = Number(input);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value);
}

function intOrNull(input) {
  const value = Number(input);
  if (!Number.isFinite(value)) return null;
  return Math.trunc(value);
}

function eventKind(input) {
  if (input === "single") return "SINGLE";
  if (input === "open_date") return "OPEN_DATE";
  return "RECURRING";
}

function venueKind(input) {
  return (
    {
      club_restaurant: "CLUB_BAR_RESTAURANT",
      pier_water: "PIER",
      museum_art: "MUSEUM_ART_SPACE",
      theater: "THEATER",
      concert_hall: "CONCERT_HALL",
      sport_outdoor: "SPORT_ACTIVITY_SPACE",
      park: "PARK",
      monument: "MONUMENT",
      generic_location: "MEETING_POINT",
    }[input] || "OTHER"
  );
}

function venuePageStatus(input, events) {
  // Imported venue rows start as candidates; publication and indexing are editorial decisions.
  return "CANDIDATE";
}

function resolveCatalogCategoryId(event) {
  if (isDiscoOrPartyEvent(event)) return ENTERTAINMENT_DISCO_TAXONOMY.categoryId;
  return SOURCE_CATEGORY_TO_CATEGORY.get(event.category?.name) || "cat_events";
}

function slugify(input) {
  return (
    String(input || "item")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/ё/g, "e")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zа-я0-9]+/gi, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 120) || "item"
  );
}

/** Keep externalId suffix inside 120-char slug budget (plain slugify can truncate it away). */
function buildEventSlug(title, externalId) {
  const idPart = slugify(externalId).slice(0, 40) || "event";
  const maxTitle = Math.max(16, 120 - idPart.length - 1);
  const titlePart = slugify(title || "event").slice(0, maxTitle) || "event";
  return `${titlePart}-${idPart}`.slice(0, 120);
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

async function upsertTicketscloudProviderMetadata(client, metadata) {
  const externalId = normalizeExternalId(metadata.externalId);
  const payloadText = JSON.stringify({
    organizerId: metadata.organizerId || null,
    seller: metadata.seller || null,
    artistIds: Array.isArray(metadata.artistIds) ? metadata.artistIds : [],
  });
  await client.query(
    `
      insert into "RawImportRecord" (id, "sourceId", "entityType", "externalId", payload, "payloadHash", "importedAt")
      values ($1, $2, 'event_provider_metadata', $3, $4::jsonb, $5, now())
      on conflict ("sourceId", "entityType", "externalId") do update set
        payload = excluded.payload,
        "payloadHash" = excluded."payloadHash",
        "importedAt" = excluded."importedAt"
      where "RawImportRecord"."payloadHash" is distinct from excluded."payloadHash"
    `,
    [`raw_tc_provider_meta_${externalId}`, TICKETSCLOUD_SOURCE_ID, externalId, payloadText, sha256(payloadText)],
  );
}

module.exports = {
  assertCatalogSnapshot,
  validateCatalogEvent,
  CatalogRowError,
  normalizeExternalId,
  shouldReconcileMissingCatalogRows,
  assertCatalogCoverage,
  catalogSyncRunStatus,
  processCatalogEventRows,
  assertProviderMetadataSnapshot,
  importCatalogEvent,
  importCatalogEvents,
  importProviderMetadata,
  upsertTicketscloudOffers,
  TICKETSCLOUD_SOURCE_ID,
};

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
