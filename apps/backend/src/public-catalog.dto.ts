import { createHash, randomUUID } from 'node:crypto';
import { PublicCatalogUnavailableError } from './public-catalog-unavailable.js';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import { isApiProcessDiagnosticsActive } from './runtime-diagnostics.js';
import { CATALOG_PAGE_SIZE_DEFAULT, CATALOG_PAGE_SIZE_MAX } from '@daibilet/contracts/catalog';
import { prisma, type Prisma } from '@daibilet/db';
import { join, raw, sql } from '@daibilet/db/sql';
import {
  ACTIVE_SESSION_SQL,
  PUBLIC_SALES_BLOCKED_STATUS_SQL,
  isPublicSessionRowOnSale,
  isSaleableForPublicCatalog,
} from './catalog-availability.js';
import { resolveCityTimeZone, resolveCityTimeZoneSqlExpression } from './city-timezone.js';
import {
  loadPublicCatalogDiskCacheWithStat,
  resolveCatalogRebuildLockPath,
  resolveCatalogRebuildMode,
  resolveCatalogRebuildScriptPath,
  writePublicCatalogDiskCache,
  type PublicCatalogDiskIndexes,
} from './public-catalog-disk-cache.js';
import {
  dedupeCrossSourceCatalogSessions,
  regroupMappedPublicCatalogSessions,
  sessionHasCoverImage,
} from './public-catalog-grouping.js';
import { isPublicCatalogExcludedMuseumAdmission, isTemporaryHpComboListingExcluded } from './public-catalog-exclusions.js';
import { PhysicalProjectionReader } from './cityfirst-physical-projection.js';
import { prepareTypedCityProjection, serializeProjectionReferences, hydrateVerifiedTypedCityProjection, selectTypedProjection, supportsTypedProjection, type TypedCityProjection } from './cityfirst-typed-projection.js';
import { PublicCatalogRebuildLockBusyError, withPublicCatalogRebuildLock } from './public-catalog-rebuild-lock.js';
import { formatDate, formatTime, normalizeStartsAt, timeBucket } from './public-datetime.js';
import {
  mapGroupedPublicSession,
  collectSeparateCityHubNames,
  pickCatalogSubcategories,
} from './public-catalog.mapper.js';
import { findLandingRule } from './landing-rules.js';
import {
  findCatalogGroupsWithDateRangeSlots,
  isOpenDateCatalogSession,
  sessionMatchesCatalogDayRange,
  sessionMatchesCatalogPresetDate,
  type CatalogDateRangeSlot,
} from './public-catalog-date-filter.js';
import {
  dedupeCatalogNearDuplicates,
  seededNearBiasedShuffleSessions,
  spreadCatalogSessionsByCoverImage,
} from './public-catalog-spread.js';
import { LIST_SLOT_PREVIEW_LIMIT, toPublicCatalogListItem } from './public-catalog-list-item.js';
import { providerForSource } from './provider-purchase.js';
import { buildCatalogOfferIdentities, catalogOfferOrder, type CatalogOfferCaptureRow } from './catalog-offer-identity.js';
import { resolveEventPageSlugsForEventIds } from './public-event-page-links.ts';
import { resolveProjectRoot } from './project-root.js';
import { resolveEditorialEventGroupImage } from './event-cover-images.js';
import { serializePublicCatalogLegacyIndexes } from './public-catalog-legacy-indexes.js';
import { parseDeliveryPlacesScope, validatePlacesListExtension, valueHash } from './places-list-admission.mjs';
import { canonicalCitySlug } from './public-destination.js';
import { prepareEventPlaceSameCut, type EventPlacesPin } from './event-place-same-cut.js';
import type { PublicCatalogMappingRow } from './public-catalog.mapper.js';
import type { PublicCatalogDto, PublicCatalogListItemDto, PublicSessionDto, PublicVenueDto, PublicVenuesDto } from './types/public.js';
import type { PublicCatalogQuery } from './types/schemas.js';
import type { PurchaseProvider } from './types/common.js';

const MIN_DISPLAY_PRICE_RUB = 100;
const PUBLIC_CATALOG_CACHE_MS = 5 * 60 * 1000;
/** Read-only API checks for a worker publish independently of the snapshot TTL. */
const PUBLIC_CATALOG_DISK_PROBE_MS = 2_000;
/** Soft TTL for background refresh; past this we still serve memory/disk and refresh async (INC.504.4). */
const PUBLIC_CATALOG_STALE_MS = Number(process.env.PUBLIC_CATALOG_STALE_MS || 30 * 60 * 1000);
/** Max wait for cold/force rebuild before returning whatever cache exists. */
const PUBLIC_CATALOG_COLD_AWAIT_MS = Number(process.env.PUBLIC_CATALOG_COLD_AWAIT_MS || 8_000);
const PUBLIC_CATALOG_CHILD_WAIT_MS = Number(process.env.PUBLIC_CATALOG_CHILD_WAIT_MS || 190_000);
const PUBLIC_CATALOG_MAP_CHUNK = Math.max(20, Number(process.env.PUBLIC_CATALOG_MAP_CHUNK || 80));
/** Hydrate enough slots for EventCard 2×2 chips after primary is excluded from chips. */
const CATALOG_CARD_SLOT_TARGET = 5;
const CATALOG_HYDRATED_SLOT_LIMIT = 8;
/**
 * Venue/location PDP date rail needs many calendar days of departures, not card previews.
 * Dense piers can have 10+ slots/day; 96 covers ~1-2 weeks for typical water schedules.
 */
export const VENUE_PAGE_SLOT_LIMIT = 96;
const PROJECT_ROOT = resolveProjectRoot(import.meta.url);

function withDateRangePreviewSlots(
  session: PublicSessionDto,
  rows: CatalogDateRangeSlot[],
): PublicSessionDto {
  const timeZone = session.timeZone || resolveCityTimeZone(session.city, session.destination);
  const upcomingSlots = rows.slice(0, CATALOG_HYDRATED_SLOT_LIMIT).map((row) => {
    const startsAt = normalizeStartsAt(row.startsAt) || '';
    return {
      ...(row.id ? { id: row.id } : {}),
      eventId: row.eventId,
      startsAt,
      endsAt: normalizeStartsAt(row.endsAt),
      dateLabel: formatDate(startsAt, timeZone),
      timeLabel: formatTime(startsAt, timeZone),
      timeBucket: timeBucket(startsAt, timeZone),
      timeZone,
      purchaseUrl: session.purchaseUrl ?? null,
      sourceStatus: row.sourceStatus,
    };
  });
  const primary = upcomingSlots[0];
  return {
    ...session,
    upcomingSlots,
    ...(primary ? {
      startsAt: primary.startsAt,
      dateLabel: primary.dateLabel,
      timeLabel: primary.timeLabel,
      timeBucket: primary.timeBucket,
    } : {}),
  };
}

export async function loadPublicCatalogDateRangeSlots(
  sessions: Array<Pick<PublicSessionDto, 'id' | 'groupEventIds' | 'city' | 'destination' | 'timeZone'>>,
  eventIds: string[],
  from?: string | null,
  to?: string | null,
  options: { physicalHoliday?: boolean } = {},
): Promise<CatalogDateRangeSlot[]> {
  const wanted = new Set(eventIds);
  const targetsByKey = new Map<string, { eventId: string; timeZone: string }>();
  for (const session of sessions) {
    const timeZone = session.timeZone || resolveCityTimeZone(session.city, session.destination);
    for (const eventId of new Set([...(session.groupEventIds || []), session.id])) {
      if (wanted.has(eventId)) targetsByKey.set(`${eventId}|${timeZone}`, { eventId, timeZone });
    }
  }
  const targets = [...targetsByKey.values()];
  if (!targets.length) return [];

  const localDatePredicates = [];
  if (from) {
    localDatePredicates.push(sql`(slot."startsAt" at time zone 'UTC' at time zone target."timeZone")::date >= ${from}::date`);
  }
  if (to) {
    localDatePredicates.push(sql`(slot."startsAt" at time zone 'UTC' at time zone target."timeZone")::date <= ${to}::date`);
  }

  const physicalColumns = options.physicalHoliday ? sql`, "priceFromRub", "ticketsVacant"` : sql``;
  const rows = await prisma.$queryRaw<CatalogDateRangeSlot[]>(sql`
    with target as (
      select * from unnest(
        ${targets.map((target) => target.eventId)}::text[],
        ${targets.map((target) => target.timeZone)}::text[]
      ) as input("eventId", "timeZone")
    ),
    matching as (
      select
        slot.id,
        slot."eventId",
        slot."startsAt",
        slot."endsAt",
        slot."sourceStatus"
        ${options.physicalHoliday ? sql`, slot."priceFromRub", slot."ticketsVacant"` : sql``}
      from target
      join "EventSession" slot on slot."eventId" = target."eventId"
      where slot."isActive" = true
        ${options.physicalHoliday ? sql`and slot."archivedAt" is null and (slot."ticketsVacant" is null or slot."ticketsVacant" > 0)` : sql``}
        and slot."cancelledAt" is null
        and slot."startsAt" is not null
        and lower(coalesce(slot."sourceStatus", '')) not in (${raw(PUBLIC_SALES_BLOCKED_STATUS_SQL)})
        and (
          slot."startsAt" >= (now() at time zone 'UTC') - interval '15 minutes'
          or (
            slot."startsAt" < (now() at time zone 'UTC')
            and slot."endsAt" >= (now() at time zone 'UTC')
            and slot."endsAt" - slot."startsAt" < interval '36 hours'
          )
        )
        and ${join(localDatePredicates, ' and ')}
    )
    select id, "eventId", "startsAt", "endsAt", "sourceStatus" ${physicalColumns}
    from matching
    order by "startsAt" asc, id asc
  `);
  return [...new Map(rows.map((row) => [row.id || `${row.eventId}|${row.startsAt}`, row])).values()];
}

/** Keep in sync with catalogGroupTitleSqlExpression() in dto.js */
const CATALOG_GROUP_TITLE_SQL = `regexp_replace(
  regexp_replace(
    regexp_replace(
      trim(coalesce(nullif(trim("overrideTitle"), ''), title, '')),
      '^\\\\d{1,2}[./]\\\\d{1,2}(?:[./]\\\\d{2,4})?(?:\\\\s*(?:,\\\\s*|\\\\s+в\\\\s+))?\\\\d{1,2}:\\\\d{2}.*',
      '',
      'i'
    ),
    '\\\\s*\\\\([^)]+\\\\)\\\\s*$',
    '',
    'g'
  ),
  '\\\\s+', ' ', 'g'
)`;

type PublicCatalogRow = PublicCatalogMappingRow & CatalogOfferCaptureRow;

type CommittedPlaces = {
  cities: Record<string, {
    cards: Array<{ row: PublicVenueDto }>;
    generatedAt: string;
    total: number;
    countsPending: NonNullable<PublicVenuesDto['countsPending']>;
    stats: NonNullable<PublicVenuesDto['stats']>;
  }>;
};

interface CatalogCache {
  expiresAt: number;
  staleUntil: number;
  sessions: PublicSessionDto[];
  builtAt?: number;
  snapshotVersion?: 1 | 2 | 3;
  /** Disk v2/v3 id-pointer indexes (venue/destination/slug), kept in memory to avoid full scans. */
  indexes?: PublicCatalogDiskIndexes;
  /** Lazy session.id → row map for index hydration. */
  byId?: Map<string, PublicSessionDto>;
  committed?: { epoch: bigint; checksum: string; places?: CommittedPlaces };
  typedCityProjection?: TypedCityProjection;
  physicalCityProjection?: PhysicalProjectionReader;
  physicalLight?: true;
}

export interface PublicCatalogLegacyIndexState {
  builtAt: number;
  snapshotVersion: 1 | 2 | 3 | undefined;
  indexes: PublicCatalogDiskIndexes | undefined;
}

let catalogCache: CatalogCache | null = null;
let catalogBuildPromise: Promise<PublicSessionDto[]> | null = null;
let catalogChildSpawnedAt = 0;
let lastStaleCatalogUsageLogAt = 0;
let activeCatalogRebuildRunId: string | null = null;
/** Coalesce concurrent async disk promotes (INC.504.5c polish). */
let catalogDiskPromotePromise: Promise<void> | null = null;
/** Last disk mtime successfully considered by promote (stat-gate; skip re-parse). */
let catalogDiskKnownMtimeMs: number | null = null;

function catalogSessionsById(cache: CatalogCache): Map<string, PublicSessionDto> {
  if (cache.byId && cache.byId.size === cache.sessions.length) return cache.byId;
  cache.byId = new Map(cache.sessions.map((session) => [String(session.id), session]));
  return cache.byId;
}

type CatalogCacheInput = {
  sessions: PublicSessionDto[];
  expiresAt: number;
  staleUntil: number;
  builtAt: number;
  snapshotVersion?: 1 | 2 | 3;
  indexes?: PublicCatalogDiskIndexes;
  committed?: CatalogCache['committed'];
};
function prepareCatalogCache(next: CatalogCacheInput): CatalogCache {

  const sessions = next.sessions.map((session) => {
    const editorialGroupImage = next.committed?.places ? null : resolveEditorialEventGroupImage(session.groupKey);
    const publicPageSlug = session.eventPagePublishedSlug || session.eventPageIndexableSlug;
    // Older snapshots stored unverified associations in eventPageSlug.
    const needsPublicSlug = Boolean(session.eventPageSlug && session.eventPageSlug !== publicPageSlug);
    if (!needsPublicSlug && (!editorialGroupImage || session.imageUrl === editorialGroupImage)) return session;
    return {
      ...session,
      ...(editorialGroupImage ? { imageUrl: editorialGroupImage } : {}),
      ...(needsPublicSlug ? { eventPageSlug: publicPageSlug ?? null } : {}),
    };
  });
  // Prepare the inverse lookup at adoption whenever the snapshot carries the city
  // index, regardless of the feature flag: tilting DAIBILET_CITY_SCOPE_FIRST on a
  // warm process used to leave byId undefined until the next adopt (CityFirst 503s).
  const byId = next.indexes?.destinationIndex
    ? new Map(sessions.map((session) => [String(session.id), session] as const))
    : undefined;
  if (next.committed?.places) prepareEventPlaceSameCut(next.committed.places, sessions);
  const typedCityProjection = next.indexes?.typedCityV1 && process.env.DAIBILET_CITYFIRST_TYPED === '1'
    ? hydrateVerifiedTypedCityProjection(sessions, next.indexes.typedCityV1, matchesCatalogQuery)
    : undefined;
  let physicalCityProjection: PhysicalProjectionReader | undefined;
  // Local experiment only. The native approved-delivery producer does not yet supply
  // this descriptor. Do not enable the reader in production until that path is accepted.
  if (physicalSidecarEnabled() && next.committed) {
    const descriptor = next.indexes?.physicalCityV1;
    const root = physicalSidecarRoot();
    const sourceDigest = createHash('sha256').update(JSON.stringify(sessions)).digest('hex');
    if (!root || !path.isAbsolute(root) || descriptor?.schemaVersion !== 1 ||
        !/^[a-f0-9]{64}$/.test(descriptor.manifestSha256) || descriptor.sourceSessionsSha256 !== sourceDigest)
      throw new PointerReaderPolicyError('Physical catalog descriptor mismatch');
    physicalCityProjection = new PhysicalProjectionReader(path.join(root,descriptor.manifestSha256),descriptor.manifestSha256,matchesCatalogQuery);
    if (physicalCityProjection.m.sourceSha !== sourceDigest || physicalCityProjection.m.sourceBuiltAt !== next.builtAt ||
        physicalCityProjection.m.fullRecords !== sessions.length)
      throw new PointerReaderPolicyError('Physical catalog generation mismatch');
    if (physicalCityProjection.m.places && (!next.committed.places || descriptor.sourcePlacesSha256 !== valueHash(next.committed.places) || physicalCityProjection.m.places.sourcePlacesSha256 !== descriptor.sourcePlacesSha256))
      throw new PointerReaderPolicyError('Physical Places source mismatch');
  }
  return {
    ...(byId ? { byId } : {}),
    ...(physicalCityProjection ? { physicalCityProjection } : {}),
    ...(typedCityProjection ? { typedCityProjection } : {}),
    expiresAt: next.expiresAt,
    staleUntil: next.staleUntil,
    sessions,
    builtAt: next.builtAt,
    ...(next.snapshotVersion ? { snapshotVersion: next.snapshotVersion } : {}),
    ...(next.indexes ? { indexes: next.indexes } : {}),
    ...(next.committed ? { committed: next.committed } : {}),
  };
}
function adoptCatalogCache(next: CatalogCacheInput, onTimings?: (prepareMs: number, publishMs: number) => void): PublicSessionDto[] {
  const start = onTimings ? performance.now() : 0;
  const prepared = prepareCatalogCache(next);
  const ready = onTimings ? performance.now() : 0;
  catalogCache = prepared;
  if (onTimings) onTimings(ready - start, performance.now() - ready);
  return prepared.sessions;
}

type RebuildStageProbe = (outcome?: 'ok' | 'error', details?: Record<string, unknown>) => void;

function readRebuildMemory() {
  const memory = process.memoryUsage();
  return {
    rssBytes: memory.rss,
    heapUsedBytes: memory.heapUsed,
    heapTotalBytes: memory.heapTotal,
    externalBytes: memory.external,
    arrayBuffersBytes: memory.arrayBuffers,
  };
}

function createRebuildStageProbe(stage: string): RebuildStageProbe {
  const startedAt = performance.now();
  const runId = activeCatalogRebuildRunId;
  const cpuStartedAt = process.cpuUsage();
  const startMemory = readRebuildMemory();
  console.log(JSON.stringify({
    event: 'public_catalog_rebuild_stage_started',
    runId,
    stage,
    startedAt: new Date().toISOString(),
    memorySampleIntervalMs: 100,
    memoryStart: startMemory,
  }));
  let peakMemory = startMemory;
  const samplePeak = () => {
    const current = readRebuildMemory();
    peakMemory = {
      rssBytes: Math.max(peakMemory.rssBytes, current.rssBytes),
      heapUsedBytes: Math.max(peakMemory.heapUsedBytes, current.heapUsedBytes),
      heapTotalBytes: Math.max(peakMemory.heapTotalBytes, current.heapTotalBytes),
      externalBytes: Math.max(peakMemory.externalBytes, current.externalBytes),
      arrayBuffersBytes: Math.max(peakMemory.arrayBuffersBytes, current.arrayBuffersBytes),
    };
  };
  const sampler = setInterval(samplePeak, 100);
  sampler.unref?.();
  const progressLogger = setInterval(() => {
    samplePeak();
    const cpu = process.cpuUsage(cpuStartedAt);
    console.log(JSON.stringify({
      event: 'public_catalog_rebuild_stage_progress',
      runId,
      stage,
      elapsedMs: Math.round(performance.now() - startedAt),
      cpuUserMs: Math.round(cpu.user / 1000),
      cpuSystemMs: Math.round(cpu.system / 1000),
      memoryPeakSampled: peakMemory,
      memoryCurrent: readRebuildMemory(),
    }));
  }, 15_000);
  progressLogger.unref?.();

  return (outcome = 'ok', details = {}) => {
    clearInterval(sampler);
    clearInterval(progressLogger);
    samplePeak();
    const cpu = process.cpuUsage(cpuStartedAt);
    console.log(JSON.stringify({
      event: 'public_catalog_rebuild_stage',
      stage,
      outcome,
      elapsedMs: Math.round(performance.now() - startedAt),
      cpuUserMs: Math.round(cpu.user / 1000),
      cpuSystemMs: Math.round(cpu.system / 1000),
      memoryStart: startMemory,
      memoryPeakSampled: peakMemory,
      memoryEnd: readRebuildMemory(),
      ...details,
      runId,
    }));
  };
}

async function measureRebuildStage<T>(
  stage: string,
  operation: () => Promise<T>,
  describe?: (value: T) => Record<string, unknown>,
): Promise<T> {
  const finish = createRebuildStageProbe(stage);
  try {
    const value = await operation();
    finish('ok', describe?.(value));
    return value;
  } catch (error) {
    finish('error', {
      errorName: error instanceof Error ? error.name : 'UnknownError',
      errorCode: error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code)
        : undefined,
    });
    throw error;
  }
}

function measureRebuildStageSync<T>(
  stage: string,
  operation: () => T,
  describe?: (value: T) => Record<string, unknown>,
): T {
  const finish = createRebuildStageProbe(stage);
  try {
    const value = operation();
    finish('ok', describe?.(value));
    return value;
  } catch (error) {
    finish('error', {
      errorName: error instanceof Error ? error.name : 'UnknownError',
      errorCode: error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code)
        : undefined,
    });
    throw error;
  }
}

function logStaleCatalogUsage(now: number, cache: CatalogCache): void {
  if (now < (cache.staleUntil || 0) || now - lastStaleCatalogUsageLogAt < 5 * 60_000) return;
  lastStaleCatalogUsageLogAt = now;
  const ageMs = cache.builtAt ? Math.max(0, now - cache.builtAt) : null;
  const representedEventCount = cache.sessions.reduce(
    (count, session) => count + (session.groupEventIds?.length || session.groupedEventsCount || 1),
    0,
  );
  const representedSlotCount = cache.sessions.reduce(
    (count, session) => count + Math.max(0, Number(session.sessionCount) || session.upcomingSlots?.length || 0),
    0,
  );
  console.error(JSON.stringify({
    event: 'public_catalog_snapshot_beyond_stale_until_served',
    ageMs,
    builtAt: cache.builtAt ? new Date(cache.builtAt).toISOString() : null,
    staleUntil: cache.staleUntil ? new Date(cache.staleUntil).toISOString() : null,
    catalogItemCount: cache.sessions.length,
    representedEventCount,
    representedSlotCount,
    rebuildMode: resolveCatalogRebuildMode(),
  }));
}

function resolveSessionsFromIdIndex(
  index: Record<string, string[]> | undefined,
  keys: string[],
  preparedById?: ReadonlyMap<string, PublicSessionDto>,
): PublicSessionDto[] {
  if (!index || !keys.length || (!preparedById && !catalogCache?.sessions?.length)) return [];
  const byId = preparedById ?? catalogSessionsById(catalogCache!);
  const out: PublicSessionDto[] = [];
  const seen = new Set<string>();
  for (const rawKey of keys) {
    const key = String(rawKey || '')
      .trim()
      .toLowerCase();
    if (!key) continue;
    const ids = index[key];
    if (!ids?.length) continue;
    for (const id of ids) {
      const session = byId.get(String(id));
      if (!session || seen.has(session.id)) continue;
      seen.add(session.id);
      out.push(session);
    }
  }
  return out;
}

/**
 * Index-scoped venue lookup (disk v2 venueIndex). Prefer over filtering ~3k sessions.
 * Keys: venueId, venueSlug, pier:{key} (same as dto.js buildVenueSessionIndex).
 */
export function resolveCatalogSessionsByVenueKeys(keys: string[]): PublicSessionDto[] {
  return resolveSessionsFromIdIndex(catalogCache?.indexes?.venueIndex, keys);
}

/**
 * Index-scoped destination/city lookup (disk v2 destinationIndex).
 */
export function resolveCatalogSessionsByDestinationKeys(keys: string[]): PublicSessionDto[] {
  if (stagePgCatalog() && !readCurrentCommittedCache()) return [];
  return resolveSessionsFromIdIndex(catalogCache?.indexes?.destinationIndex, keys);
}

export function readPreparedCityCatalogIndex() {
  const cache = catalogCache;
  const index = cache?.indexes?.destinationIndex;
  const byId = cache?.byId;
  if (!cache || !index || !byId || Date.now() >= cache.staleUntil ||
      (stagePgCatalog() && !readCurrentCommittedCache())) return null;
  return { identity: cache, resolve: (keys: string[]) => resolveSessionsFromIdIndex(index, keys, byId) };
}

/** Soft-timeout wrapper for request paths that must not wait on cold catalog promote/parse. */
export async function getPublicCatalogSessionsSoft(
  timeoutMs = 2_500,
  options: { hydrateSlots?: boolean } = {},
): Promise<PublicSessionDto[] | null> {
  const hydrateSlots = options.hydrateSlots === true;
  try {
    const sessions = await Promise.race([
      getPublicCatalogSessions(false, { hydrateSlots }),
      new Promise<null>((resolve) => {
        setTimeout(() => resolve(null), Math.max(250, timeoutMs));
      }),
    ]);
    return sessions;
  } catch {
    return null;
  }
}

export function clearPublicCatalogDtoCache(): void {
  // Soft-invalidate for SWR: keep last sessions while rebuild runs.
  if (catalogCache?.sessions) {
    catalogCache = { ...catalogCache, expiresAt: 0 };
  } else {
    catalogCache = null;
  }
  // Do not clear in-flight rebuild - callers may still await it.
}

/** Search full EventSession rows for candidates loaded with complete group membership. */
export async function filterPublicCatalogSessionsByDateRange(
  sessions: PublicSessionDto[],
  range: { from?: string | null; to?: string | null },
  matchSlot?: (session: PublicSessionDto, slot: CatalogDateRangeSlot) => boolean,
): Promise<PublicSessionDto[]> {
  if (!range.from && !range.to) return sessions;
  const slotsByGroup = await findCatalogGroupsWithDateRangeSlots(
    sessions.map((session) => ({
      id: session.id,
      ...(session.groupEventIds ? { groupEventIds: session.groupEventIds } : {}),
      timeZone: session.timeZone || resolveCityTimeZone(session.city, session.destination),
    })),
    range,
    async (eventIds) => loadPublicCatalogDateRangeSlots(sessions, eventIds, range.from, range.to),
  );
  return sessions.flatMap((session) => {
    const slots = slotsByGroup.get(session.id) || [];
    const eligible = matchSlot ? slots.filter((slot) => matchSlot(session, slot)) : slots;
    return eligible.length ? [withDateRangePreviewSlots(session, eligible)] : [];
  });
}

async function resolveCatalogSelection(query: PublicCatalogQuery, narrowDateCandidates = false) {
  // Base catalog cache omits heavy slot hydration; hydrate only when ranking needs it.
  const sessions = await getPublicCatalogSessions(query.refresh === 1, {
    hydrateSlots: false,
    requireCompleteGroups: Boolean(query.from || query.to),
  });
  const generation = stagePgCatalog() ? readCurrentCommittedCache() : null;
  if (stagePgCatalog() && generation?.sessions !== sessions) throw new PublicCatalogUnavailableError();
  const byIds = Boolean(query.ids?.length);
  const visibleSessions = sessions.filter(
    (session) => !isPublicCatalogExcludedMuseumAdmission(session) && (byIds || !isTemporaryHpComboListingExcluded(session)),
  );
  // The isolated review carries display-only rows without independently approved media.
  const allowWithoutCover = byIds || Boolean(generation?.committed?.places && committedPlacesScope.size);
  let sourceSessions = allowWithoutCover ? visibleSessions : visibleSessions.filter(sessionHasCoverImage);
  let dateFilteredByDb = false;
  if (query.from || query.to) {
    // The count label has no sibling facets. Under a v3 snapshot, prune only
    // by the same non-date predicates used below; a retained group's physical
    // IDs and timezone never change. Keep old snapshots/rebuild behavior intact.
    if (narrowDateCandidates && catalogCache?.snapshotVersion === 3) {
      sourceSessions = sourceSessions.filter((session) => matchesCatalogQuery(session, query, { date: true }));
    }
    sourceSessions = await filterPublicCatalogSessionsByDateRange(sourceSessions, {
      ...(query.from ? { from: query.from } : {}),
      ...(query.to ? { to: query.to } : {}),
    });
    dateFilteredByDb = true;
  }
  const filtered = sourceSessions.filter((session) =>
    matchesCatalogQuery(session, query, { date: dateFilteredByDb }),
  );
  return { byIds, sourceSessions, filtered, generation };
}

function hydrateCatalogBeforeRanking(query: PublicCatalogQuery, filteredCount: number): boolean {
  return Boolean(query.city) || filteredCount <= 600;
}

/** Addressed read of one already admitted generation. No request-path national catalog enumeration. */
async function resolveTypedCitySelection(query: PublicCatalogQuery) {
  if(process.env.DAIBILET_CITYFIRST_TYPED !== '1' || !stagePgCatalog() || !supportsTypedProjection(query))return null;
  if (physicalLightLabEnabled()) {
    let generation=readCurrentPhysicalLightCache();
    if(!generation){await refreshPhysicalLightCatalog();generation=readCurrentPhysicalLightCache();}
    else void refreshPhysicalLightCatalog(); // same non-blocking SWR probe as the full reader
    if(!generation?.physicalCityProjection)throw new PublicCatalogUnavailableError();
    const addressed=generation.physicalCityProjection.select(query);
    return {generation,byIds:false,sourceSessions:addressed.cityRows,filtered:addressed.ranked,citiesFacet:buildCatalogCitiesFacet(addressed.nationalRows,query)};
  }
  if(!readCurrentCommittedCache())await promoteDiskCacheIfNewerAsync();
  else maybeProbeExternalCatalog();
  const generation=readCurrentCommittedCache();
  if(!generation?.typedCityProjection)throw new PublicCatalogUnavailableError();
  if (generation.physicalCityProjection) {
    const addressed = generation.physicalCityProjection.select(query);
    return {generation,byIds:false,sourceSessions:addressed.cityRows,filtered:addressed.ranked,citiesFacet:buildCatalogCitiesFacet(addressed.nationalRows,query)};
  }
  const addressed=selectTypedProjection(generation.typedCityProjection,query,matchesCatalogQuery);
  const allowWithoutCover=Boolean(generation.committed?.places&&committedPlacesScope.size);
  const visible=(row:PublicSessionDto)=>!isPublicCatalogExcludedMuseumAdmission(row)&&!isTemporaryHpComboListingExcluded(row)&&(allowWithoutCover||sessionHasCoverImage(row));
  return {generation,byIds:false,sourceSessions:addressed.cityRows.filter(visible),filtered:addressed.ranked.filter(visible),citiesFacet:buildCatalogCitiesFacet(addressed.nationalRows.filter(visible),query)};
}
export async function buildPublicCatalogCountDto(
  query: PublicCatalogQuery,
  options?: { narrowDateCandidates?: boolean },
): Promise<{ total: number }> {
  const selected = await resolveTypedCitySelection(query);
  const { filtered, generation } = selected ?? await resolveCatalogSelection(query, options?.narrowDateCandidates === true);
  const sortKey = query.sort || 'time';
  assertCurrentCatalogGeneration(generation);
  // Most sorts only order/spread cards. Popular/random can change cardinality
  // (and hydration can affect the dedup winner), so keep their exact ranking path.
  if (!catalogSortDedupes(sortKey, query)) return { total: filtered.length };
  const ranked = hydrateCatalogBeforeRanking(query, filtered.length)
    ? await hydrateCatalogUpcomingSlots(filtered, LIST_SLOT_PREVIEW_LIMIT)
    : filtered;
  assertCurrentCatalogGeneration(generation);
  return { total: sortCatalogSessions(ranked, sortKey, query).length };
}

export interface ComposeHydratedCatalogDtoInput {
  byIds: boolean;
  sourceSessions: PublicSessionDto[];
  /** Sessions after ranking hydration for the all-hydrated branch, otherwise the pre-sort list. */
  ranked: PublicSessionDto[];
  query: PublicCatalogQuery;
  /** Lite: list card already precomputed per compact row (`toPublicCatalogListItem` output). */
  toItem?: (session: PublicSessionDto) => PublicCatalogListItemDto;
  /** Lite: `cities` facet counted over the national compact index instead of `sourceSessions`. */
  citiesFacet?: PublicCatalogDto['facets']['cities'];
}

export function resolveCatalogPageWindow(
  query: PublicCatalogQuery,
  total: number,
  byIds: boolean,
): { limit: number; offset: number } {
  const defaultLimit = byIds ? Math.min(Math.max(query.ids!.length, 1), CATALOG_PAGE_SIZE_MAX) : CATALOG_PAGE_SIZE_DEFAULT;
  const limit = clampNumber(query.limit, 1, CATALOG_PAGE_SIZE_MAX, defaultLimit);
  const maxOffset = total > 0 ? Math.floor((total - 1) / limit) * limit : 0;
  // Prefer explicit offset; otherwise map `page` (catalog UI «Показать ещё»).
  const rawOffset =
    query.offset != null
      ? clampNumber(query.offset, 0, 100000, 0)
      : query.page != null && query.page > 1
        ? (Math.max(1, query.page) - 1) * limit
        : 0;
  return { limit, offset: Math.min(rawOffset, maxOffset) };
}

function composeCatalogDtoFromPage(
  input: ComposeHydratedCatalogDtoInput,
  pageRows: PublicSessionDto[],
  total: number,
  limit: number,
  offset: number,
): PublicCatalogDto {
  const sortKey = input.query.sort || 'time';
  const orderedPage = orderHydratedCatalogPage(pageRows, sortKey);
  const items = orderedPage.map(input.toItem ?? toPublicCatalogListItem);
  // Facets are conditional: each dimension counts against sibling filters (not the full catalog).
  const facets = buildConditionalCatalogFacets(input.sourceSessions, input.query);
  if (input.citiesFacet) facets.cities = input.citiesFacet;

  return {
    generatedAt: new Date().toISOString(),
    total,
    offset,
    limit,
    hasMore: offset + items.length < total,
    items,
    facets,
  };
}

/** Compose a catalog page when every ranked row is already slot-hydrated (city/scoped lists). */
export function composeHydratedCatalogDto(input: ComposeHydratedCatalogDtoInput): PublicCatalogDto {
  const sortKey = input.query.sort || 'time';
  const sorted = sortCatalogSessions(input.ranked, sortKey, input.query);
  const total = sorted.length;
  const { limit, offset } = resolveCatalogPageWindow(input.query, total, input.byIds);
  return composeCatalogDtoFromPage(input, sorted.slice(offset, offset + limit), total, limit, offset);
}

async function composeCatalogDtoFromSelection(
  input: ComposeHydratedCatalogDtoInput,
  hydrateAllForSort: boolean,
): Promise<PublicCatalogDto> {
  if (hydrateAllForSort) {
    return composeHydratedCatalogDto({
      ...input,
      ranked: await hydrateCatalogUpcomingSlots(input.ranked, LIST_SLOT_PREVIEW_LIMIT),
    });
  }
  const sorted = sortCatalogSessions(input.ranked, input.query.sort || 'time', input.query);
  const total = sorted.length;
  const { limit, offset } = resolveCatalogPageWindow(input.query, total, input.byIds);
  const pageRows = sorted.slice(offset, offset + limit);
  const hydratedPage = await hydrateCatalogUpcomingSlots(pageRows, LIST_SLOT_PREVIEW_LIMIT);
  return composeCatalogDtoFromPage(input, hydratedPage, total, limit, offset);
}

/** Exactly the national homepage's first popular 40: no date/filter/refresh
 * query is silently rewritten to this projection. Ranking is computed during
 * generation preparation, current slot hydration still applies to the page. */
export type PreparedHomeCatalogRead = {
  pageRows:PublicSessionDto[];total:number;facets:PublicCatalogDto['facets'];
};
export function isPreparedHomeCatalogQuery(query:PublicCatalogQuery){
  return query.limit===40&&query.sort==='popular'&&Object.entries(query).every(([k,v])=>
    v===undefined||(k==='limit'&&v===40)||(k==='sort'&&v==='popular')||
    (k==='offset'&&v===0)||(k==='page'&&v===1)||(k==='refresh'&&v===0));
}
export function prepareHomeCatalogRead(visible:PublicSessionDto[]):PreparedHomeCatalogRead|null{
  const query:PublicCatalogQuery={sort:'popular',limit:40};
  const ranked=visible.filter(row=>matchesCatalogQuery(row,query,{date:false}));
  // Small lists hydrate all candidates before ranking; do not change that contract.
  if(hydrateCatalogBeforeRanking(query,ranked.length))return null;
  const sorted=sortCatalogSessions(ranked,'popular',query);
  return {pageRows:sorted.slice(0,40),total:sorted.length,facets:buildConditionalCatalogFacets(visible,query)};
}
async function resolvePreparedHomeCatalog(query:PublicCatalogQuery):Promise<PublicCatalogDto|null>{
  if(!physicalSidecarEnabled()||!isPreparedHomeCatalogQuery(query))return null;
  let generation:CatalogCache|null;
  if(physicalLightLabEnabled()){
    generation=readCurrentPhysicalLightCache();
    if(!generation){await refreshPhysicalLightCatalog();generation=readCurrentPhysicalLightCache()}
    else void refreshPhysicalLightCatalog();
  }else{
    if(!readCurrentCommittedCache())await promoteDiskCacheIfNewerAsync();
    else maybeProbeExternalCatalog();
    generation=readCurrentCommittedCache();
  }
  if(!generation?.physicalCityProjection)throw new PublicCatalogUnavailableError();
  const home=generation?.physicalCityProjection?.home();
  if(!generation||!home)return null;
  const page=orderHydratedCatalogPage(await hydrateCatalogUpcomingSlots(home.pageRows,LIST_SLOT_PREVIEW_LIMIT),'popular');
  const items=page.map(toPublicCatalogListItem);
  assertCurrentCatalogGeneration(generation);
  return {generatedAt:new Date().toISOString(),total:home.total,offset:0,limit:40,hasMore:items.length<home.total,items,facets:home.facets};
}
export async function buildPublicCatalogDto(query: PublicCatalogQuery): Promise<PublicCatalogDto> {
  const home = await resolvePreparedHomeCatalog(query);if(home)return home;
  const addressed = await resolveTypedCitySelection(query);
  const { byIds, sourceSessions, filtered, generation } = addressed ?? await resolveCatalogSelection(query);
  // City/scoped lists are small enough to hydrate next-session times before sort.
  // National dumps stay page-hydrated so we do not Prisma-scan thousands of rows.
  const hydrateAllForSort = hydrateCatalogBeforeRanking(query, filtered.length);
  const result = await composeCatalogDtoFromSelection({ byIds, sourceSessions, ranked: filtered, query, ...(addressed ? { citiesFacet: addressed.citiesFacet } : {}) }, hydrateAllForSort);
  assertCurrentCatalogGeneration(generation);
  return result;
}

export interface BuildPublicCatalogFromSessionsOptions {
  hydrateSlotsFromDb?: boolean;
  /**
   * Audit/parity hook: replaces the Prisma slot hydration with a caller-supplied
   * hydrator, so a harness can keep the production order of operations
   * (filter on the snapshot -> hydrate -> rank) without a database.
   * Never set in production.
   */
  hydrateSlots?: (sessions: PublicSessionDto[]) => Promise<PublicSessionDto[]>;
}

/**
 * R2 replay over a caller-supplied session snapshot: the exact selection + compose
 * pipeline of `buildPublicCatalogDto`, minus the shared cache/rebuild and the DB.
 * Used by parity / A-B harnesses; `from`/`to` date-range needs the DB and is rejected.
 */
export async function buildPublicCatalogDtoFromSessions(
  sessions: PublicSessionDto[],
  query: PublicCatalogQuery,
  options: BuildPublicCatalogFromSessionsOptions = {},
): Promise<PublicCatalogDto> {
  if (query.from || query.to) {
    throw new Error('buildPublicCatalogDtoFromSessions: from/to date range requires catalog selection');
  }
  const byIds = Boolean(query.ids?.length);
  const visibleSessions = sessions.filter(
    (session) => !isPublicCatalogExcludedMuseumAdmission(session) && (byIds || !isTemporaryHpComboListingExcluded(session)),
  );
  const sourceSessions = byIds ? visibleSessions : visibleSessions.filter(sessionHasCoverImage);
  const filtered = sourceSessions.filter((session) => matchesCatalogQuery(session, query, { date: false }));
  const hydrateAllForSort = hydrateCatalogBeforeRanking(query, filtered.length);
  if (options.hydrateSlots) {
    // Audit/parity hook: production order of operations (filter the snapshot, then
    // hydrate the filtered rows before ranking) with a caller-supplied hydrator.
    if (!hydrateAllForSort) {
      throw new Error('buildPublicCatalogDtoFromSessions: hydrateSlots supports only queries hydrated before ranking');
    }
    return composeHydratedCatalogDto({
      byIds,
      sourceSessions,
      ranked: await options.hydrateSlots(filtered),
      query,
    });
  }
  if (options.hydrateSlotsFromDb === false) {
    // A/B harness on a frozen snapshot: the snapshot already carries the slot
    // preview the Lite generation was built from (no DB round-trip in either arm).
    if (!hydrateAllForSort) {
      throw new Error('buildPublicCatalogDtoFromSessions: hydrateSlotsFromDb=false supports only queries hydrated before ranking');
    }
    return composeHydratedCatalogDto({ byIds, sourceSessions, ranked: filtered, query });
  }
  return composeCatalogDtoFromSelection({ byIds, sourceSessions, ranked: filtered, query }, hydrateAllForSort);
}

export async function getPublicCatalogSessions(
  forceRefresh = false,
  options: { hydrateSlots?: boolean; requireCompleteGroups?: boolean } = {},
): Promise<PublicSessionDto[]> {
  const hydrateSlots = options.hydrateSlots !== false;
  const requireCompleteGroups = options.requireCompleteGroups === true;
  const now = Date.now();
  const finishRead = (sessions: PublicSessionDto[]) => {
    if (requireCompleteGroups && (catalogCache?.sessions !== sessions || catalogCache.snapshotVersion !== 3)) {
      throw new PublicCatalogUnavailableError();
    }
    return hydrateSlots ? hydrateCatalogUpcomingSlots(sessions) : sessions;
  };

  if (stagePgCatalog()) {
    if (!readCurrentCommittedCache()) await promoteDiskCacheIfNewerAsync();
    else maybeProbeExternalCatalog();
    const cache = readCurrentCommittedCache();
    if (!cache) throw new PublicCatalogUnavailableError();
    return finishRead(cache.sessions);
  }
  if (forceRefresh) {
    if (catalogCache?.sessions) {
      catalogCache = { ...catalogCache, expiresAt: 0, staleUntil: 0 };
    }
    const sessions = await awaitCatalogRebuild('force-refresh');
    return finishRead(sessions);
  }

  // Warm requests keep serving memory while the external writer is checked in the background.
  if (catalogCache?.sessions?.length) {
    const cached = catalogCache;
    if (requireCompleteGroups && cached.snapshotVersion !== 3) {
      return finishRead(await awaitCatalogRebuild('force-refresh'));
    }
    if (now < cached.expiresAt) {
      maybeProbeExternalCatalog();
      return finishRead(cached.sessions);
    }
    // Soft-SWR: serve stale immediately; cheap mtime-gated promote may refresh memory if worker wrote newer file.
    logStaleCatalogUsage(now, cached);
    void promoteDiskCacheIfNewerAsync();
    const reason = now < (cached.staleUntil || 0) ? 'swr' : 'soft-expire';
    triggerBackgroundCatalogRebuild(reason);
    return finishRead(cached.sessions);
  }

  // Cold: await async disk promote once, then rebuild if still empty.
  await promoteDiskCacheIfNewerAsync();
  if (catalogCache?.sessions?.length) {
    const cached = catalogCache;
    if (requireCompleteGroups && cached.snapshotVersion !== 3) {
      return finishRead(await awaitCatalogRebuild('force-refresh'));
    }
    if (now < (cached.expiresAt || 0)) {
      return finishRead(cached.sessions);
    }
    logStaleCatalogUsage(now, cached);
    triggerBackgroundCatalogRebuild(now < (cached.staleUntil || 0) ? 'swr' : 'soft-expire');
    return finishRead(cached.sessions);
  }

  const sessions = await awaitCatalogRebuild('cold');
  return finishRead(sessions);
}

/** Return index metadata only for the exact session array currently in cache. */
export function getPublicCatalogLegacyIndexState(
  sessions: PublicSessionDto[],
): PublicCatalogLegacyIndexState | null {
  if (!catalogCache || catalogCache.sessions !== sessions) return null;
  return {
    builtAt: catalogCache.builtAt || 0,
    snapshotVersion: catalogCache.snapshotVersion,
    indexes: catalogCache.indexes,
  };
}


let nextExternalCatalogProbeAt = 0;

let acceptedEpoch = BigInt(0);
let pointerBlocked = false;
const stagePgCatalog = () => process.env.DAIBILET_PG_TRANSACTIONAL_CATALOG === '1';
if (process.env.DAIBILET_CATALOG_DELIVERY_ROLE === 'consumer' && !stagePgCatalog()) {
  throw new Error('Catalog delivery consumer requires the transactional catalog pointer');
}
export const isTransactionalCatalogEnabled = stagePgCatalog;
const reviewPlacesScope = new Set((process.env.DAIBILET_PG_REVIEW_PLACES_SCOPE || '').split(',').filter(Boolean));
if (reviewPlacesScope.size && (!stagePgCatalog() || process.env.NODE_ENV === 'production')) {
  throw new Error('Committed Places review requires an isolated transactional catalog');
}
const deliveryPlacesScope = process.env.DAIBILET_PG_DELIVERY_PLACES_SCOPE;
if (process.env.NODE_ENV === 'production' && process.env.DAIBILET_CATALOG_DELIVERY_ROLE === 'consumer'
    && deliveryPlacesScope === undefined) {
  throw new Error('Catalog delivery consumer requires an approved Places scope');
}
if (deliveryPlacesScope !== undefined && (
  !stagePgCatalog() || process.env.DAIBILET_CATALOG_DELIVERY_ROLE !== 'consumer' || reviewPlacesScope.size
)) {
  throw new Error('Committed Places delivery requires a transactional consumer without review scope');
}
const committedPlacesScope = deliveryPlacesScope === undefined
  ? reviewPlacesScope
  : parseDeliveryPlacesScope(deliveryPlacesScope);

function readCurrentCommittedCache() {
  return !pointerBlocked && catalogCache?.committed && Date.now() < catalogCache.staleUntil
    ? catalogCache : null;
}

/** A cache key is valid only while its committed catalog lease is usable.
 * undefined is the legacy non-transactional path; null is a unavailable generation.
 */
export function readVenuePageCatalogEpoch(): string | null | undefined {
  return stagePgCatalog() ? readCurrentCommittedCache()?.committed?.epoch.toString() ?? null : undefined;
}

/** Wait for the shared committed-generation reader before a cold or expired PDP read. */
export async function ensureVenuePageCatalogEpoch(): Promise<void> {
  if (readVenuePageCatalogEpoch() !== null) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promoteDiskCacheIfNewerAsync(),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, 2_500); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (readVenuePageCatalogEpoch() === null) throw new PublicCatalogUnavailableError();
}

function assertCurrentCatalogGeneration(generation: CatalogCache | null) {
  if(generation?.physicalLight){if(generation!==readCurrentPhysicalLightCache())throw new PublicCatalogUnavailableError();return;}
  if (generation && generation.committed !== readCurrentCommittedCache()?.committed) {
    throw new PublicCatalogUnavailableError();
  }
}

export function readCommittedPlaces(city: string, routeType: string = 'all') {
  if (!committedPlacesScope.has(city)) return { status: 'unsupported' } as const;
  const cache = readCurrentCommittedCache();
  const current = cache?.committed;
  if (routeType !== 'all') {
    if (!physicalSidecarEnabled()) return { status: 'unsupported' } as const;
    if (!current || !cache?.physicalCityProjection?.m.places) return { status: 'unavailable' } as const;
    try {
      const slice = cache.physicalCityProjection.places(city, routeType);
      return slice ? { status: 'ready', epoch: current.epoch.toString(), slice } as const : { status: 'unavailable' } as const;
    } catch { return { status: 'unavailable' } as const; }
  }
  const slice = current?.places?.cities[city];
  if (!current || !slice) return { status: 'unavailable' } as const;
  return { status: 'ready', epoch: current.epoch.toString(), slice } as const;
}

export function pinCommittedEventPlaces(): EventPlacesPin | null {
  if (!committedPlacesScope.size) return null;
  const current = readCurrentCommittedCache();
  return {
    projection: current?.committed?.places ?? null,
    sessions: current?.sessions ?? [],
    coversCity: (city) => committedPlacesScope.has(canonicalCitySlug(city)),
    isCurrent: () => Boolean(current?.committed && current.committed === readCurrentCommittedCache()?.committed),
  };
}

type CommittedStageRow = { epoch: bigint; dto: string; checksum: string };
const stageHash = (value: string) => createHash('sha256').update(value).digest('hex');
function decodeCommittedCatalog(row: CommittedStageRow) {
  if (row.epoch <= BigInt(0) || row.checksum !== stageHash(row.dto)) throw new PointerReaderPolicyError('Invalid committed catalog hash');
  const dto = JSON.parse(row.dto);
  if (dto?.version !== 3 || !Array.isArray(dto.sessions) || !dto.sessions.length
    || ![dto.builtAt, dto.expiresAt, dto.staleUntil].every(Number.isSafeInteger)
    || !(0 < dto.builtAt && dto.builtAt <= Date.now() && dto.builtAt < dto.expiresAt && dto.expiresAt <= dto.staleUntil)
    || new Set(dto.sessions.map((session: PublicSessionDto) => session?.id)).size !== dto.sessions.length
    || dto.sessions.some((session: PublicSessionDto) => typeof session?.id !== 'string' || !session.id)) {
    throw new PointerReaderPolicyError('Invalid committed catalog snapshot');
  }
  if (committedPlacesScope.size && (!validatePlacesListExtension(dto.placesV1, dto.builtAt)
      || [...committedPlacesScope].some(city => !Object.hasOwn(dto.placesV1.cities, city)))) {
    throw new PointerReaderPolicyError('Committed Places projection does not cover the review scope');
  }
  return dto as {
    builtAt: number; expiresAt: number; staleUntil: number; version: 3;
    sessions: PublicSessionDto[]; indexes?: PublicCatalogDiskIndexes; placesV1?: CommittedPlaces;
  };
}
async function saveCommittedStageRow(target: string, row: CommittedStageRow): Promise<void> {
  const tmp = target + '.' + randomUUID() + '.tmp';
  try {
    const fd = await fs.promises.open(tmp, 'wx', 0o600);
    try {
      await fd.writeFile('{"epoch":' + JSON.stringify(row.epoch.toString()) + ',"dto":"', 'utf8');
      const chunkSize = 128 * 1024;
      for (let offset = 0; offset < row.dto.length;) {
        let end = Math.min(offset + chunkSize, row.dto.length);
        // Never split a valid UTF-16 pair across separately escaped chunks.
        const high = row.dto.charCodeAt(end - 1);
        const low = row.dto.charCodeAt(end);
        if (end < row.dto.length && high >= 0xd800 && high <= 0xdbff
            && low >= 0xdc00 && low <= 0xdfff) end--;
        const escaped = JSON.stringify(row.dto.slice(offset, end));
        await fd.writeFile(escaped.slice(1, -1), 'utf8');
        offset = end;
      }
      await fd.writeFile('","checksum":' + JSON.stringify(row.checksum) + '}', 'utf8');
      await fd.sync();
    } finally { await fd.close(); }
    await fs.promises.rename(tmp, target);
    if (process.platform !== 'win32') {
      const dir = await fs.promises.open(path.dirname(target), 'r');
      try { await dir.sync(); } finally { await dir.close(); }
    }
  } finally { await fs.promises.rm(tmp, { force:true }); }
}
class PointerReaderPolicyError extends Error {}
let pointerReaderPool: Pool | undefined;
function getPointerReader(): { pool: Pool; expectedRole: string; expectedDb: string } {
  const parse = (key: string) => {
    try {
      const u = new URL(process.env[key] || '');
      if (!['postgresql:', 'postgres:'].includes(u.protocol) || !u.hostname || !u.username || !u.pathname)
        throw new Error();
      return u;
    } catch { throw new PointerReaderPolicyError('Invalid pointer reader datasource configuration'); }
  };
  const main = parse('DATABASE_URL'), reader = parse('DAIBILET_PG_CATALOG_READER_URL');
  const role = (u: URL) => decodeURIComponent(u.username);
  const db = (u: URL) => decodeURIComponent(u.pathname.slice(1));
  const expectedRole = role(reader), expectedDb = db(reader);
  if (expectedRole === role(main) || expectedDb !== db(main) ||
      reader.hostname !== main.hostname || (reader.port || '5432') !== (main.port || '5432'))
    throw new PointerReaderPolicyError('Pointer reader must use a distinct login on the same verified database');
  if (!pointerReaderPool) {
    pointerReaderPool = new Pool({
      connectionString: reader.toString(), max: 1, connectionTimeoutMillis: 500,
      idleTimeoutMillis: 10_000, statement_timeout: 1800, query_timeout: 2200,
      allowExitOnIdle: true, application_name: 'daibilet-catalog-pointer-reader',
    });
    pointerReaderPool.on('error', () => console.warn('[catalog-pointer-reader] idle connection failure'));
  }
  return {pool:pointerReaderPool,expectedRole,expectedDb};
}
async function assertCatalogPointerReader(client: import('pg').PoolClient, expectedRole:string, expectedDb:string) {
  const [check] = (await client.query(`SELECT current_database() AS db, session_user AS login, current_user AS role,
    EXISTS (SELECT 1 FROM pg_roles r WHERE (r.rolname=current_user OR pg_has_role(r.oid,'MEMBER')) AND
      (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls OR
       has_schema_privilege(r.oid,'catalog_pointer','CREATE') OR
       has_table_privilege(r.oid,'catalog_pointer.pointer','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER') OR
       has_any_column_privilege(r.oid,'catalog_pointer.pointer','INSERT,UPDATE') OR
       has_table_privilege(r.oid,'catalog_pointer.artifact','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER') OR
       has_any_column_privilege(r.oid,'catalog_pointer.artifact','INSERT,UPDATE') OR
       has_table_privilege(r.oid,'catalog_pointer.seen','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER') OR
       has_any_column_privilege(r.oid,'catalog_pointer.seen','INSERT,UPDATE') OR
       has_function_privilege(r.oid,'catalog_pointer.publish_local(text,text,bigint,text,text)','EXECUTE') OR
       has_function_privilege(r.oid,'catalog_pointer.rollback_local(bigint,text)','EXECUTE'))) AS unsafe,
    has_table_privilege(current_user,'catalog_pointer.active_snapshot','SELECT') AS readable
  `)).rows;
  if (!check || check.db !== expectedDb || check.login !== expectedRole ||
      check.role !== expectedRole || check.unsafe !== false || check.readable !== true)
    throw new PointerReaderPolicyError('Pointer reader login or least-privilege permissions rejected');
}
async function readCommittedPointer(): Promise<CommittedStageRow | undefined> {
  const {pool,expectedRole,expectedDb} = getPointerReader();
  const client = await pool.connect();
  let destroy = false;
  try {
    await client.query("BEGIN READ ONLY");
    await assertCatalogPointerReader(client,expectedRole,expectedDb);
    const [row] = (await client.query(
      'SELECT epoch, CASE WHEN epoch > $1::bigint THEN dto END AS dto, checksum FROM catalog_pointer.active_snapshot',
      [acceptedEpoch.toString()],
    )).rows;
    await client.query('COMMIT');
    if (!row) throw new PointerReaderPolicyError('No committed catalog pointer');
    const epoch = BigInt(String(row.epoch));
    const checksum = String(row.checksum);
    if (epoch < acceptedEpoch || (epoch === acceptedEpoch && catalogCache?.committed?.checksum !== checksum)) {
      throw new PointerReaderPolicyError('Committed catalog epoch or checksum regressed');
    }
    return epoch > acceptedEpoch ? { epoch, dto: String(row.dto), checksum } : undefined;
  } catch (error) {
    destroy = true;
    if (['42501', '3F000', '42P01', '42883', '28P01', '28000', '3D000'].includes((error as {code?: string})?.code || ''))
      throw new PointerReaderPolicyError('Pointer reader permission or catalog schema mismatch');
    throw error;
  } finally { client.release(destroy); }
}
/** Lab-only metadata read: native SQL row remains the sole authority.
 * PostgreSQL checks the exact immutable payload digest; API receives no full JSON.
 * Legacy routes continue the existing full reader until their addressed models are accepted.
 */
function physicalSidecarEnabled(){return process.env.NODE_ENV==='test'&&process.env.DAIBILET_CITYFIRST_PHYSICAL_LAB==='1'||process.env.NODE_ENV==='production'&&process.env.DAIBILET_CATALOG_DELIVERY_ROLE==='consumer'&&process.env.DAIBILET_PG_TRANSACTIONAL_CATALOG==='1'&&process.env.DAIBILET_CITYFIRST_PHYSICAL_APPROVED==='1'}
function physicalSidecarRoot(){return process.env.NODE_ENV==='test'?process.env.DAIBILET_CITYFIRST_PHYSICAL_LAB_ROOT:process.env.DAIBILET_CITYFIRST_PHYSICAL_ROOT}
const physicalLightLabEnabled=()=>process.env.NODE_ENV==='test' && process.env.DAIBILET_CITYFIRST_PHYSICAL_LIGHT_LAB==='1';
let physicalLightCache:CatalogCache|null=null;
let physicalLightBlocked=false;
let physicalLightEpoch=BigInt(0);
let physicalLightNextProbe=0;
let physicalLightProbe:Promise<void>|null=null;
function readCurrentPhysicalLightCache(){
  return !physicalLightBlocked&&physicalLightCache&&Date.now()<physicalLightCache.staleUntil&&physicalLightEpoch>=acceptedEpoch
    ? physicalLightCache:null;
}
async function refreshPhysicalLightCatalog():Promise<void>{
  if(!physicalLightLabEnabled())return;
  if(physicalLightProbe)return physicalLightProbe;
  if(readCurrentPhysicalLightCache()&&performance.now()<physicalLightNextProbe)return;
  physicalLightNextProbe=performance.now()+250;
  physicalLightProbe=(async()=>{
    const {pool,expectedRole,expectedDb}=getPointerReader(); const client=await pool.connect(); let destroy=false;
    try{
      await client.query('BEGIN READ ONLY');
      await assertCatalogPointerReader(client,expectedRole,expectedDb);
      const [r]=(await client.query(
        `WITH active AS MATERIALIZED (
          SELECT epoch,checksum,CASE WHEN epoch>$1::bigint THEN dto END AS dto FROM catalog_pointer.active_snapshot
        ), candidate AS MATERIALIZED (
          SELECT epoch,checksum,dto,CASE WHEN dto IS NOT NULL THEN dto::jsonb END AS j FROM active
        )
        SELECT epoch,checksum,
          CASE WHEN dto IS NOT NULL THEN encode(sha256(convert_to(dto,'UTF8')),'hex') END AS digest,
          CASE WHEN j IS NOT NULL THEN jsonb_build_object(
            'version',j->'version','builtAt',j->'builtAt','expiresAt',j->'expiresAt','staleUntil',j->'staleUntil',
            'fullRecords',jsonb_array_length(j->'sessions'),'descriptor',j#>'{indexes,physicalCityV1}') END AS metadata
        FROM candidate`,
        [physicalLightEpoch.toString()]
      )).rows;
      await client.query('COMMIT');
      if(!r)throw new PointerReaderPolicyError('No committed catalog pointer');
      const epoch=BigInt(String(r.epoch)),checksum=String(r.checksum);
      if(epoch<physicalLightEpoch||epoch<acceptedEpoch||(epoch===physicalLightEpoch&&physicalLightCache?.committed?.checksum!==checksum))
        throw new PointerReaderPolicyError('Physical metadata epoch/hash regressed');
      if(epoch===physicalLightEpoch){physicalLightBlocked=false;return;}
      const m=r.metadata,desc=m?.descriptor,root=process.env.DAIBILET_CITYFIRST_PHYSICAL_LAB_ROOT;
      if(!m||m.version!==3||r.digest!==checksum||!root||!path.isAbsolute(root)||
        ![m.builtAt,m.expiresAt,m.staleUntil,m.fullRecords].every(Number.isSafeInteger)||
        !(m.builtAt>0&&m.builtAt<=Date.now()&&m.builtAt<m.expiresAt&&m.expiresAt<=m.staleUntil&&Date.now()<m.staleUntil)||
        m.fullRecords<1||desc?.schemaVersion!==1||!/^[a-f0-9]{64}$/.test(desc.manifestSha256)||!/^[a-f0-9]{64}$/.test(desc.sourceSessionsSha256))
        throw new PointerReaderPolicyError('Physical native metadata rejected');
      const reader=new PhysicalProjectionReader(path.join(root,desc.manifestSha256),desc.manifestSha256,matchesCatalogQuery);
      if(reader.m.sourceSha!==desc.sourceSessionsSha256||reader.m.sourceBuiltAt!==m.builtAt||reader.m.fullRecords!==m.fullRecords||(reader.m.places&&reader.m.places.sourcePlacesSha256!==desc.sourcePlacesSha256))
        throw new PointerReaderPolicyError('Physical metadata generation mismatch');
      physicalLightEpoch=epoch;
      physicalLightCache={expiresAt:m.expiresAt,staleUntil:m.staleUntil,builtAt:m.builtAt,snapshotVersion:3,
        sessions:[],committed:{epoch,checksum},physicalCityProjection:reader,physicalLight:true};
      physicalLightBlocked=false;
      console.info(JSON.stringify({event:'catalog_physical_light_adopted',epoch:epoch.toString(),metadataBytes:Buffer.byteLength(JSON.stringify(m)),fullDtoRows:0,pid:process.pid}));
    }catch(error){destroy=true;physicalLightBlocked=true;await client.query('ROLLBACK').catch(()=>{});throw error}
    finally{client.release(destroy)}
  })().catch(error=>{physicalLightBlocked=true;console.warn(JSON.stringify({event:'catalog_physical_light_rejected',error:error instanceof Error?error.name:'unknown'}));}).finally(()=>{physicalLightProbe=null;});
  return physicalLightProbe;
}
async function adoptCommittedCatalog(): Promise<void> {
  const lkg = process.env.DAIBILET_PG_COMMITTED_LKG;
  if (!lkg || !path.isAbsolute(lkg) || lkg === process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE
    || path.basename(lkg) !== 'pg-committed-lkg.json') throw new Error('Dedicated committed cache path required');
  let row: CommittedStageRow | undefined;
  let committed = false;
  let validatedDto: ReturnType<typeof decodeCommittedCatalog> | undefined;
  try {
    row = await readCommittedPointer();
    committed = true;
    if (row) validatedDto = decodeCommittedCatalog(row);
  } catch (error) {
    // V2 Media authority is current, not an LKG-file claim. A policy denial or
    // lost connection must not revive an already revoked catalog generation.
    if (process.env.DAIBILET_PG_CATALOG_ADMISSION_V2 === '1' ||
        error instanceof PointerReaderPolicyError || error instanceof SyntaxError) {
      pointerBlocked = true;
      throw error;
    }
    if (catalogCache?.sessions?.length || acceptedEpoch > BigInt(0)) throw error;
    const stat = await fs.promises.lstat(lkg);
    if (!stat.isFile() || stat.size > 128 * 1024 * 1024) throw new Error('Invalid committed catalog cache file');
    const raw = JSON.parse(await fs.promises.readFile(lkg,'utf8'));
    row = {dto:raw.dto, checksum:raw.checksum, epoch:BigInt(raw.epoch)};
    committed = false;
  }
  if (!row) {
    pointerBlocked = false;
    return;
  }
  const dto = validatedDto ?? decodeCommittedCatalog(row);
  if (Date.now() >= dto.staleUntil) throw new PointerReaderPolicyError('Committed catalog lease has expired');
  let candidate: CatalogCache;
  try {
    candidate = prepareCatalogCache({
    expiresAt: dto.expiresAt, staleUntil: dto.staleUntil, sessions: dto.sessions,
    builtAt: dto.builtAt, snapshotVersion: dto.version,
    ...(dto.indexes ? { indexes: dto.indexes } : {}),
    committed: { epoch: row.epoch, checksum: row.checksum, ...(dto.placesV1 ? { places: dto.placesV1 } : {}) },
  });
  } catch (error) {
    pointerBlocked = true;
    throw error;
  }
  // Do not persist an invalid typed/physical generation as last-known-good.
  if (committed) await saveCommittedStageRow(lkg, row);
  catalogCache = candidate;
  acceptedEpoch = row.epoch;
  pointerBlocked = false;
  console.info(JSON.stringify({ event: 'catalog_pointer_adopted', epoch: row.epoch.toString(),
    checksum: row.checksum, source: committed ? 'postgres' : 'committed-lkg', pid: process.pid }));
}

export function startStageIdleCatalogProbe(): () => void {
  if (!stagePgCatalog() || process.env.DAIBILET_PG_IDLE_POLL !== '1') return () => {};
  const timer = setInterval(physicalLightLabEnabled()?()=>{void refreshPhysicalLightCatalog()}:maybeProbeExternalCatalog, 250);
  timer.unref();
  return () => { clearInterval(timer); void pointerReaderPool?.end().catch(() => {}); };
}

function maybeProbeExternalCatalog(): void {
  if ((!stagePgCatalog() && resolveCatalogRebuildMode() !== 'off') || catalogDiskPromotePromise) return;
  const now = performance.now();
  if (now < nextExternalCatalogProbeAt) return;
  nextExternalCatalogProbeAt = now + PUBLIC_CATALOG_DISK_PROBE_MS;
  void promoteDiskCacheIfNewerAsync();
}

/**
 * Async disk -> memory Soft-SWR promote with atomic pointer swap.
 * Stat-gated: unchanged mtime skips readFile + JSON.parse of v1/v2/v3 snapshot.
 */
async function promoteDiskCacheIfNewerAsync(): Promise<void> {
  if (catalogDiskPromotePromise) return catalogDiskPromotePromise;

  catalogDiskPromotePromise = (async () => {
    try {
      if (stagePgCatalog()) {
        await adoptCommittedCatalog();
        return;
      }
      const loaded = await loadPublicCatalogDiskCacheWithStat(catalogDiskKnownMtimeMs, isApiProcessDiagnosticsActive());
      if (loaded.status === 'missing') return;
      catalogDiskKnownMtimeMs = loaded.mtimeMs;
      if (loaded.status !== 'loaded') return;
      const disk = loaded.snapshot;
      if (!disk?.sessions?.length) return;
      const memBuiltAt = catalogCache?.builtAt || 0;
      if (disk.builtAt <= memBuiltAt && catalogCache?.sessions?.length) return;
      // Atomic swap of the in-memory reference; old blob -> GC.
      // Keep v2 indexes in memory so venue/city PDP can resolve without full-array filter.
      adoptCatalogCache({
        expiresAt: disk.expiresAt,
        staleUntil: disk.staleUntil,
        sessions: disk.sessions,
        builtAt: disk.builtAt,
        snapshotVersion: disk.version,
        ...(disk.indexes ? { indexes: disk.indexes } : {}),
      }, loaded.timings ? (prepareMs, publishMs) => {
        const after = process.memoryUsage();
        console.info('[api-dto-adoption] ' + JSON.stringify({
          ...loaded.timings,
          atUtc: new Date().toISOString(), pid: process.pid,
          revision: Number.isSafeInteger(disk.builtAt) && disk.builtAt > 0 ? String(disk.version) + ':' + disk.builtAt : null,
          version: disk.version, mtimeMs: loaded.mtimeMs, prepareMs, publishMs,
          after: { rss: after.rss, heapUsed: after.heapUsed },
        }));
      } : undefined);
    } catch (error) {
      if (stagePgCatalog()) {
        console.warn(JSON.stringify({ event: 'catalog_pointer_probe_failed',
          policyRejected: pointerBlocked, hasUsableSnapshot: Boolean(readCurrentCommittedCache()) }));
        return;
      }
      console.error(
        `Failed to promote catalog from disk: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      catalogDiskPromotePromise = null;
    }
  })();

  return catalogDiskPromotePromise;
}

function triggerBackgroundCatalogRebuild(reason: string): void {
  if (stagePgCatalog()) return;
  const mode = resolveCatalogRebuildMode();
  if (mode === 'off') return;
  if (catalogBuildPromise) return;

  if (mode === 'child') {
    spawnCatalogRebuildChild(reason);
    return;
  }

  startBackgroundInlineCatalogRebuild(reason);
}

function startBackgroundInlineCatalogRebuild(reason: string): void {
  void scheduleInlineCatalogRebuild(reason).catch((error) => {
    if (error instanceof PublicCatalogRebuildLockBusyError) return;
    console.warn(`Public catalog background rebuild failed (${reason}): ${error instanceof Error ? error.message : String(error)}`);
  });
}

async function awaitCatalogRebuild(reason: string): Promise<PublicSessionDto[]> {
  if (stagePgCatalog()) throw new PublicCatalogUnavailableError();
  const mode = resolveCatalogRebuildMode();

  if (mode === 'off') {
    await promoteDiskCacheIfNewerAsync();
    if (catalogCache?.sessions?.length) return catalogCache.sessions;
    throw new Error(`Public catalog rebuild mode=off and no disk/memory cache (${reason})`);
  }

  if (mode === 'child') {
    const beforeBuiltAt = catalogCache?.builtAt || 0;
    spawnCatalogRebuildChild(reason);
    const waitMs = reason === 'force-refresh' ? PUBLIC_CATALOG_CHILD_WAIT_MS : PUBLIC_CATALOG_COLD_AWAIT_MS;
    const sessions = await pollDiskCatalogUntil(beforeBuiltAt, waitMs);
    if (sessions?.length) return sessions;
    // Keep waiting in background for child; request path must not block ~170s.
    if (catalogCache?.sessions?.length) return catalogCache.sessions;
    const late = await pollDiskCatalogUntil(beforeBuiltAt, Math.min(2_000, waitMs));
    if (late?.length) return late;
    throw new Error(`Public catalog child rebuild not ready within ${waitMs}ms (${reason})`);
  }

  const rebuild = scheduleInlineCatalogRebuild(reason);
  // Cron/CLI force-refresh must wait for full rebuild; cold request-path stays capped.
  if (
    reason === 'force-refresh' ||
    !Number.isFinite(PUBLIC_CATALOG_COLD_AWAIT_MS) ||
    PUBLIC_CATALOG_COLD_AWAIT_MS <= 0
  ) {
    return rebuild;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      rebuild,
      new Promise<PublicSessionDto[]>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Public catalog inline rebuild exceeded ${PUBLIC_CATALOG_COLD_AWAIT_MS}ms (${reason})`));
        }, PUBLIC_CATALOG_COLD_AWAIT_MS);
      }),
    ]);
  } catch (error) {
    if (catalogCache?.sessions?.length) {
      console.warn(
        `Public catalog cold await fallback to stale (${reason}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return catalogCache.sessions;
    }
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function resolveTsxBinary(): string {
  const binName = process.platform === 'win32' ? 'tsx.cmd' : 'tsx';
  const candidates = [
    path.join(PROJECT_ROOT, 'apps', 'backend', 'node_modules', '.bin', binName),
    path.join(PROJECT_ROOT, 'node_modules', '.bin', binName),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return binName;
}

function spawnCatalogRebuildChild(reason: string): void {
  const now = Date.now();
  // Coalesce bursts: one spawn per minute unless force/cold needs a new attempt.
  if (now - catalogChildSpawnedAt < 60_000 && reason !== 'force-refresh' && reason !== 'cold') {
    return;
  }
  catalogChildSpawnedAt = now;

  const script = resolveCatalogRebuildScriptPath();
  const lockPath = resolveCatalogRebuildLockPath();
  const tsxBin = resolveTsxBinary();
  const command = process.platform === 'win32' ? tsxBin : 'flock';
  const childArgs =
    process.platform === 'win32'
      ? [script, `--reason=${reason}`]
      : ['-n', lockPath, 'timeout', '--kill-after=15s', '180s', tsxBin, script, `--reason=${reason}`];

  try {
    const child = spawn(command, childArgs, {
      detached: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        // Child must build inline in its own process, not spawn another child.
        DAIBILET_CATALOG_REBUILD_MODE: 'inline',
        DAIBILET_CATALOG_REBUILD_LOCKED: process.platform === 'win32' ? '' : '1',
        // Avoid inheriting web-port heuristic if parent is Next.
        DAIBILET_WEB_PORT: '',
        NEXT_RUNTIME: '',
      },
    });
    child.unref();
    console.log(`Public catalog DTO rebuild spawned (${reason}) pid=${child.pid ?? 'n/a'}`);
  } catch (error) {
    console.warn(
      `Public catalog child spawn failed (${reason}), falling back to inline: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    startBackgroundInlineCatalogRebuild(reason);
  }
}

async function pollDiskCatalogUntil(beforeBuiltAt: number, waitMs: number): Promise<PublicSessionDto[] | null> {
  const deadline = Date.now() + Math.max(0, waitMs);
  while (Date.now() <= deadline) {
    await promoteDiskCacheIfNewerAsync();
    if (catalogCache?.builtAt && catalogCache.builtAt > beforeBuiltAt && catalogCache.sessions?.length) {
      return catalogCache.sessions;
    }
    await sleep(250);
  }
  await promoteDiskCacheIfNewerAsync();
  if (catalogCache?.builtAt && catalogCache.builtAt > beforeBuiltAt && catalogCache.sessions?.length) {
    return catalogCache.sessions;
  }
  return null;
}

function scheduleInlineCatalogRebuild(reason: string): Promise<PublicSessionDto[]> {
  if (catalogBuildPromise) return catalogBuildPromise;

  let totalProbe: RebuildStageProbe | null = null;
  catalogBuildPromise = withPublicCatalogRebuildLock(async () => {
    const startedAt = Date.now();
    activeCatalogRebuildRunId = process.env.DAIBILET_CATALOG_REBUILD_RUN_ID || `${process.pid}-${startedAt}`;
    const runId = activeCatalogRebuildRunId;
    totalProbe = createRebuildStageProbe('total');
    try {
      const [rows, pinnedEventIds] = await Promise.all([
        measureRebuildStage('sql_catalog_rows', loadPublicCatalogRows, (value) => ({ rowCount: value.length })),
        measureRebuildStage('sql_pinned_event_ids', loadPinnedEventIds, (value) => ({ pinnedEventCount: value.size })),
      ]);
      const separateCityHubs = measureRebuildStageSync(
        'collect_city_hubs',
        () => collectSeparateCityHubNames(rows),
        (value) => ({ catalogRowCount: rows.length, cityHubCount: value.size }),
      );
      // Yield between chunks so inline rebuild (API/cron child) does not monopolize the event loop.
      const mapped = await measureRebuildStage('map_catalog_rows', async () => {
        const result: PublicSessionDto[] = [];
        for (let i = 0; i < rows.length; i += PUBLIC_CATALOG_MAP_CHUNK) {
          const chunk = rows.slice(i, i + PUBLIC_CATALOG_MAP_CHUNK);
          for (const row of chunk) {
            const session = mapGroupedPublicSession(row, pinnedEventIds, { separateCityHubs });
            if (session) result.push(session);
          }
          if (i + PUBLIC_CATALOG_MAP_CHUNK < rows.length) {
            await sleep(0);
          }
        }
        return result;
      }, (value) => ({
        mappedCount: value.length,
        mapChunkSize: PUBLIC_CATALOG_MAP_CHUNK,
      }));
      // Do not hydrate all slots into the shared cache — that made every limit=50 cold build pay for thousands of slots.
      const sessions = measureRebuildStageSync(
        'group_dedupe_filter',
        () => filterCatalogSessions(dedupeCrossSourceCatalogSessions(regroupMappedPublicCatalogSessions(mapped))),
        (value) => ({ mappedCount: mapped.length, catalogItemCount: value.length }),
      );
      await measureRebuildStage(
        'ratings',
        () => attachCatalogRatings(sessions),
        () => ({ catalogItemCount: sessions.length }),
      );
      const sessionsWithEventPages = await measureRebuildStage(
        'eventpage_slugs',
        () => attachUnambiguousEventPageSlugs(sessions),
        (value) => ({
          catalogItemCount: value.length,
          linkedEventPageCount: value.filter((session) => Boolean(session.eventPageSlug)).length,
        }),
      );
      const now = Date.now();
      const expiresAt = now + Math.max(30_000, PUBLIC_CATALOG_CACHE_MS);
      const staleUntil = now + Math.max(60_000, PUBLIC_CATALOG_STALE_MS);
      let indexes: PublicCatalogDiskIndexes | undefined;
      try {
        indexes = await measureRebuildStage(
          'serialize_indexes',
          async () => {
            const legacy = serializePublicCatalogLegacyIndexes(sessionsWithEventPages);
            if(process.env.DAIBILET_CITYFIRST_TYPED_BUILD === '1'){
              legacy.typedCityV1=serializeProjectionReferences(prepareTypedCityProjection(sessionsWithEventPages,matchesCatalogQuery));
            }
            return legacy;
          },
          (value) => ({ hasIndexes: Boolean(value) }),
        );
      } catch (error) {
        console.warn(
          `Public catalog disk indexes serialize skipped: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      // Selected offer identities stay in the private disk envelope, never public sessions/indexes.
      const commercialOffers = buildCatalogOfferIdentities(rows, sessionsWithEventPages);
      measureRebuildStageSync('adopt_memory_cache', () => adoptCatalogCache({
          expiresAt,
          staleUntil,
          sessions: sessionsWithEventPages,
          builtAt: now,
          snapshotVersion: 3,
          ...(indexes ? { indexes } : {}),
      }));
      const diskWriteOk = measureRebuildStageSync('write_disk_snapshot', () => writePublicCatalogDiskCache({
        version: 3,
        builtAt: now,
        expiresAt,
        staleUntil,
        sessions: sessionsWithEventPages,
        commercialOffers,
        ...(indexes ? { indexes } : {}),
      }), (value) => ({ diskWriteOk: value }));
      console.log(
        JSON.stringify({
          event: 'public_catalog_rebuild_complete',
          runId,
          outcome: diskWriteOk ? 'ok' : 'cache_not_published',
          reason,
          elapsedMs: now - startedAt,
          catalogItemCount: sessionsWithEventPages.length,
          representedEventCount: sessionsWithEventPages.reduce(
            (count, session) => count + (session.groupEventIds?.length || session.groupedEventsCount || 1),
            0,
          ),
          representedSlotCount: sessionsWithEventPages.reduce(
            (count, session) => count + Math.max(0, Number(session.sessionCount) || session.upcomingSlots?.length || 0),
            0,
          ),
          indexes: indexes ? 'v2' : 'none',
          diskWriteOk,
        }),
      );
      totalProbe?.(diskWriteOk ? 'ok' : 'error', {
        runId,
        reason,
        catalogItemCount: sessionsWithEventPages.length,
        diskWriteOk,
      });
      return sessionsWithEventPages;
    } finally {
      activeCatalogRebuildRunId = null;
    }
  }).catch((error) => {
    totalProbe?.('error', {
      reason,
      errorName: error instanceof Error ? error.name : 'UnknownError',
      errorCode: error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code)
        : undefined,
    });
    console.warn(
      `Public catalog DTO cache rebuild failed (${reason}): ${error instanceof Error ? error.message : String(error)}`,
    );
    throw error;
  }).finally(() => {
    catalogBuildPromise = null;
  });

  return catalogBuildPromise;
}

type CatalogCaptureReader = Pick<Prisma.TransactionClient, 'review' | '$queryRaw' | '$queryRawUnsafe'>;

async function attachCatalogRatings(sessions: PublicSessionDto[], db: CatalogCaptureReader = prisma): Promise<void> {
  const eventIds = [...new Set(sessions.flatMap((session) =>
    session.groupEventIds?.length ? session.groupEventIds : [session.id],
  ))];
  if (!eventIds.length) return;

  const aggregates = new Map<string, { sum: number; count: number }>();
  for (let offset = 0; offset < eventIds.length; offset += 500) {
    const batchEventIds = eventIds.slice(offset, offset + 500);
    const rows = await measureRebuildStage(`sql_review_aggregates_${Math.floor(offset / 500) + 1}`, () =>
      db.review.groupBy({
        by: ['eventId'],
        where: { eventId: { in: batchEventIds }, status: 'APPROVED' },
        _avg: { rating: true },
        _count: { _all: true },
      }),
    (value) => ({ requestedEventCount: batchEventIds.length, returnedEventCount: value.length }));
    for (const row of rows) {
      if (!row.eventId) continue;
      aggregates.set(row.eventId, {
        sum: (row._avg.rating || 0) * row._count._all,
        count: row._count._all,
      });
    }
  }

  for (const session of sessions) {
    const ids = session.groupEventIds?.length ? session.groupEventIds : [session.id];
    const summary = ids.reduce((result, id) => {
      const aggregate = aggregates.get(id);
      return aggregate
        ? { sum: result.sum + aggregate.sum, count: result.count + aggregate.count }
        : result;
    }, { sum: 0, count: 0 });
    if (summary.count >= 10 && summary.sum > 0) {
      session.rating = {
        value: Math.round((summary.sum / summary.count) * 10) / 10,
        count: summary.count,
      };
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0) setImmediate(resolve);
    else setTimeout(resolve, ms);
  });
}

async function loadPinnedEventIds(db: CatalogCaptureReader = prisma): Promise<Set<string>> {
  const rows = await db.$queryRaw<Array<{ eventId: string }>>(sql`
    select distinct "eventId"
    from "LandingMatch"
    where coalesce(reasons->>'manualStatus', '') = 'PINNED'
  `);
  return new Set(rows.map((row) => row.eventId));
}

async function loadPublicCatalogRows(db: CatalogCaptureReader = prisma, ticketscloudOnly = false, excludedEventIds: string[] = []): Promise<PublicCatalogRow[]> {
  const rows = await db.$queryRaw<PublicCatalogRow[]>(sql`
    with event_identity as (
      select distinct on (identity."eventId")
        identity."eventId",
        identity."sourceId",
        identity."externalId",
        identity."sourceUrl"
      from (
        select
          link."eventId",
          link."sourceId",
          link."externalId",
          link."sourceUrl",
          link."updatedAt",
          0 as priority
        from "ProviderLink" link
        where link."entityKind" = 'EVENT'
          and link."eventId" is not null

        union all

        select
          link."eventId",
          link."sourceId",
          link."externalId",
          link."sourceUrl",
          link."updatedAt",
          1 as priority
        from "EventSourceLink" link
      ) identity
      order by identity."eventId", identity.priority, identity."updatedAt" desc
    ),
    tc_meta_identity as (
      select
        link."eventId",
        min(nullif(trim(link."metaExternalId"), '')) as "metaExternalId",
        count(distinct nullif(trim(link."metaExternalId"), ''))::int as "metaCount"
      from "EventSourceLink" link
      join "Source" tc_source on tc_source.id = link."sourceId"
      where upper(tc_source.code::text) = 'TICKETSCLOUD'
      group by link."eventId"
    ),
    session_identity as (
      select distinct on (link."sessionId")
        link."sessionId",
        link."sourceId",
        link."externalId" as "providerSessionId",
        nullif(link."externalParentId", '') as "providerEventId",
        link."sourceUrl"
      from "ProviderLink" link
      where link."entityKind" = 'SESSION'
        and link."sessionId" is not null
      order by link."sessionId", link."updatedAt" desc, link.id desc
    ),
    primary_offer as (
      select distinct on (offer."eventId")
        offer.id,
        offer."eventId",
        offer."sourceCode",
        offer.title,
        offer."priceRub",
        offer."oldPriceRub",
        offer."widgetUrl",
        offer."deeplinkUrl"
      from "EventOffer" offer
      where offer.active = true
      order by offer."eventId", ${raw(catalogOfferOrder(String(MIN_DISPLAY_PRICE_RUB), "offer."))}
    ),
    event_base as (
      select
        event.id,
        event.slug,
        identity."externalId",
        source.code as "sourceCode",
        source.name as "sourceName",
        coalesce(source.name, source.code::text, primary_offer."sourceCode"::text, '') as "sourceLabel",
        tc_meta."metaExternalId" as "tcMetaExternalId",
        tc_meta."metaCount" as "tcMetaCount",
        event.title,
        event.description,
        event.kind,
        event."sourceStatus",
        event."seoImportPending",
        event."ageLimit",
        event."imageUrl",
        event."priceFromRub",
        (event."priceFromRub" = 0
          or exists (
            select 1 from "EventOffer" free_offer
            where free_offer."eventId" = event.id and free_offer.active = true and free_offer."priceRub" = 0
          )
          or exists (
            select 1 from "EventSession" free_session
            where free_session."eventId" = event.id
              and free_session."priceFromRub" = 0
              and free_session."isActive" is not false
              and free_session."cancelledAt" is null
              and lower(coalesce(free_session."sourceStatus", '')) not in (${raw(PUBLIC_SALES_BLOCKED_STATUS_SQL)})
              and free_session."startsAt" >= now() - interval '15 minutes'
          )) as "freeAdmissionConfirmed",
        event."ticketsVacant",
        category.title as category,
        category.slug as "categorySlug",
        primary_subcategory.slug as "primarySubcategorySlug",
        primary_subcategory.title as "primarySubcategoryTitle",
        city.id as "cityId",
        city.title as city,
        city.slug as "citySlug",
        city."heroImageUrl" as "cityHeroImageUrl",
        city."isDestination" as "cityIsDestination",
        region.id as "regionId",
        region.slug as "regionSlug",
        region.title as "regionTitle",
        venue.id as "venueId",
        venue.slug as "venueSlug",
        COALESCE(NULLIF(venue."editorialTitle", ''), venue.title) as venue,
        venue.address as "venueAddress",
        venue."metroStation" as "venueMetroStation",
        venue."heroImageUrl" as "venueHeroImageUrl",
        venue.kind as "venueKind",
        venue."placeType" as "venuePlaceType",
        venue."placeSubtype" as "venuePlaceSubtype",
        override.title as "overrideTitle",
        override."mergeGroupKey" as "overrideMergeGroupKey",
        override.description as "overrideDescription",
        override."shortDescription" as "overrideShortDescription",
        override."imageUrl" as "overrideImageUrl",
        primary_offer."sourceCode" as "offerSourceCode",
        case when primary_offer.id is null then null else jsonb_build_object(
          'id', primary_offer.id, 'eventId', event.id, 'sourceCode', primary_offer."sourceCode",
          'title', primary_offer.title, 'priceRub', primary_offer."priceRub", 'oldPriceRub', primary_offer."oldPriceRub",
          'widgetUrl', primary_offer."widgetUrl", 'deeplinkUrl', primary_offer."deeplinkUrl"
        ) end as "catalogOffer",
        primary_offer.title as "offerTitle",
        primary_offer."priceRub" as "offerPriceRub",
        primary_offer."widgetUrl" as "offerWidgetUrl",
        primary_offer."deeplinkUrl" as "offerDeeplinkUrl",
        min(session."startsAt") filter (where ${raw(ACTIVE_SESSION_SQL)}) as "startsAt",
        min(session."priceFromRub") filter (
          where ${raw(ACTIVE_SESSION_SQL)}
            and session."priceFromRub" >= ${MIN_DISPLAY_PRICE_RUB}
        ) as "sessionPriceFromRub",
        max(session."priceFromRub") filter (
          where ${raw(ACTIVE_SESSION_SQL)}
            and session."priceFromRub" >= ${MIN_DISPLAY_PRICE_RUB}
        ) as "sessionPriceToRub",
        (
          select max(offer."priceRub")
          from "EventOffer" offer
          where offer."eventId" = event.id
            and offer.active = true
            and offer."priceRub" >= ${MIN_DISPLAY_PRICE_RUB}
        ) as "offerPriceMaxRub",
        count(distinct session.id) filter (where ${raw(ACTIVE_SESSION_SQL)})::int as "slotCount",
        bool_or(
          session."startsAt" is not null
          and extract(dow from session."startsAt" at time zone ${raw(resolveCityTimeZoneSqlExpression())}) in (0, 6)
        ) filter (where ${raw(ACTIVE_SESSION_SQL)}) as "weekendSessionConfirmed",
        (
          select coalesce(array_agg(title order by priority, title), '{}')
          from (
            select distinct ordered_tag.title,
              case
                when ordered_tag.title in (
                  'Речные прогулки', 'Экскурсии', 'Водные экскурсии', 'Автобусные туры',
                  'Автобусные экскурсии', 'Смотровые площадки', 'Банкеты', 'Разводные мосты', 'Ночные'
                ) then 1
                when ordered_tag.title ~* '^(Теплоход|Площадка):' then 2
                when ordered_tag.title ~ '^\\d+\\s*(минут|мин\\.?|час|часа|часов)\\s*$' then 3
                else 4
              end as priority
            from "EventTag" ordered_event_tag
            join "Tag" ordered_tag on ordered_tag.id = ordered_event_tag."tagId"
            where ordered_event_tag."eventId" = event.id
          ) ordered_tags
        ) as tags,
        (
          select coalesce(array_agg(distinct subcategory_title), '{}')
          from (
            select subcategory.title as subcategory_title
            from "EventSubcategory" event_subcategory
            join "Subcategory" subcategory on subcategory.id = event_subcategory."subcategoryId"
            where event_subcategory."eventId" = event.id
            union
            select subcategory.title
            from "Subcategory" subcategory
            where subcategory.id = event."primarySubcategoryId"
          ) event_subcategories
        ) as subcategories
      from "Event" event
      left join "Category" category on category.id = event."categoryId"
      left join "Subcategory" primary_subcategory on primary_subcategory.id = event."primarySubcategoryId"
      left join "City" city on city.id = event."primaryCityId"
      left join "Region" region on region.id = city."regionId"
      left join "Venue" venue on venue.id = event."venueId"
      left join event_identity identity on identity."eventId" = event.id
      left join "Source" source on source.id = identity."sourceId"
      left join tc_meta_identity tc_meta on tc_meta."eventId" = event.id
      left join "EventOverride" override on override."eventId" = event.id
      left join "EventSession" session on session."eventId" = event.id
      left join primary_offer on primary_offer."eventId" = event.id
      where event.status not in ('HIDDEN', 'DRAFT')
        and not (event.id = any(${excludedEventIds}::text[]))
        and (not ${ticketscloudOnly} or (
          source.code = 'TICKETSCLOUD' and primary_offer."sourceCode" = 'TICKETSCLOUD'
          and exists (select 1 from "EventSourceLink" l where l."eventId"=event.id and l."sourceId"='src_ticketscloud')
          and not exists (select 1 from "EventSourceLink" l where l."eventId"=event.id and l."sourceId"<>'src_ticketscloud')
          and not exists (select 1 from "ProviderLink" l where l."eventId"=event.id and l."sourceId"<>'src_ticketscloud')
          and not exists (select 1 from "EventSession" s join "ProviderLink" l on l."sessionId"=s.id where s."eventId"=event.id and l."sourceId"<>'src_ticketscloud')
          and not exists (select 1 from "EventOffer" o join "ProviderLink" l on l."offerId"=o.id where o."eventId"=event.id and l."sourceId"<>'src_ticketscloud')
          and not exists (select 1 from "EventOffer" o where o."eventId"=event.id and o.active and o."sourceCode"<>'TICKETSCLOUD')
        ))
      group by
        event.id,
        identity."externalId",
        source.code,
        source.name,
        tc_meta."metaExternalId",
        tc_meta."metaCount",
        override.id,
        category.title,
        category.slug,
        primary_subcategory.slug,
        primary_subcategory.title,
        city.id,
        city.title,
        city.slug,
        city."heroImageUrl",
        city."isDestination",
        region.id,
        region.slug,
        region.title,
        venue.id,
        venue.slug,
        venue.title,
        venue."editorialTitle",
        venue.address,
        venue."heroImageUrl",
        venue.kind,
        venue."placeType",
        venue."placeSubtype",
        primary_offer.id,
        primary_offer."oldPriceRub",
        primary_offer."sourceCode",
        primary_offer.title,
        primary_offer."priceRub",
        primary_offer."widgetUrl",
        primary_offer."deeplinkUrl"
    ),
    normalized as (
      select
        *,
        (
          select min(price)
          from (values ("priceFromRub"), ("sessionPriceFromRub"), ("offerPriceRub")) as prices(price)
          where price is not null and price >= ${MIN_DISPLAY_PRICE_RUB}
        ) as "priceFrom",
        (
          select max(price)
          from (
            values ("priceFromRub"), ("sessionPriceFromRub"), ("sessionPriceToRub"), ("offerPriceRub"), ("offerPriceMaxRub")
          ) as prices(price)
          where price is not null and price >= ${MIN_DISPLAY_PRICE_RUB}
        ) as "priceTo",
        (
          (
            "offerWidgetUrl" is not null
            or "offerDeeplinkUrl" is not null
            or (
              coalesce("sourceCode"::text, "offerSourceCode"::text, '') in ('TICKETSCLOUD', 'TEPLOHOD')
              and "externalId" is not null
            )
          )
          and (
            coalesce("slotCount", 0) > 0
            or kind = 'OPEN_DATE'
            or "sourceStatus" = 'open_date'
          )
        ) as "purchaseReady"
      from event_base
    ),
    saleable as (
      select
        *,
        case
          when nullif(trim("overrideMergeGroupKey"), '') is not null then concat_ws(
            '|',
            'merge',
            lower(regexp_replace(trim("overrideMergeGroupKey"), '\\s+', ' ', 'g')),
            lower(regexp_replace(trim(coalesce(city, '')), '\\s+', ' ', 'g')),
            lower(regexp_replace(trim(coalesce(venue, '')), '\\s+', ' ', 'g'))
          )
          when nullif(trim("tcMetaExternalId"), '') is not null and "tcMetaCount" = 1 then concat_ws(
            '|',
            'tc-meta',
            trim("tcMetaExternalId"),
            coalesce("cityId"::text, lower(regexp_replace(trim(coalesce(city, '')), '\\s+', ' ', 'g')))
          )
          -- Ambiguous/missing TC meta IDs can still be safely grouped by provider and exact venue context.
          when nullif(trim(coalesce("sourceLabel", '')), '') is null then concat_ws('|', 'unknown-source', id)
          else concat_ws(
            '|',
            'provider-title-location',
            lower(regexp_replace(trim(coalesce("sourceLabel", '')), '\\s+', ' ', 'g')),
            lower(regexp_replace(trim(coalesce(
              nullif(trim(${raw(CATALOG_GROUP_TITLE_SQL)}), ''),
              trim(coalesce(venue, ''))
            )), '\\s+', ' ', 'g')),
            lower(regexp_replace(trim(coalesce(city, '')), '\\s+', ' ', 'g')),
            lower(regexp_replace(trim(coalesce(venue, '')), '\\s+', ' ', 'g')),
            lower(regexp_replace(trim(coalesce("venueAddress", '')), '\\s+', ' ', 'g'))
          )
        end as "groupKey"
      from normalized
      where "purchaseReady" = true
        and lower(coalesce("sourceStatus", '')) not in (${raw(PUBLIC_SALES_BLOCKED_STATUS_SQL)})
        and (
          "startsAt" is not null
          or kind = 'OPEN_DATE'
          or "sourceStatus" = 'open_date'
        )
    ),
    ranked as (
      select
        *,
        row_number() over (
          partition by "groupKey"
          order by case when lower(coalesce("sourceStatus", '')) in (${raw(PUBLIC_SALES_BLOCKED_STATUS_SQL)}) then 1 else 0 end,
            case when kind = 'OPEN_DATE' or "sourceStatus" = 'open_date' then 1 else 0 end desc,
            "startsAt" asc nulls last,
            title asc,
            id asc
        ) as rank
      from saleable
    ),
    grouped as (
      select
        "groupKey",
        array_agg(id order by "startsAt" asc nulls last, id asc)::text[] as "groupEventIds",
        count(*)::int as "groupedEventsCount",
        sum(coalesce("slotCount", 0))::int as "sessionCount",
        min("priceFrom")::int as "priceFrom",
        max("priceTo")::int as "priceTo",
        nullif(sum(coalesce("ticketsVacant", 0)), 0)::int as vacant,
        jsonb_agg(jsonb_build_object('eventId', id, 'offer', "catalogOffer") order by id) as "catalogOffers"
      from ranked
      group by "groupKey"
    ),
    ranked_slots as (
      select slot_event."groupKey", session.id, session."startsAt",
        row_number() over (partition by slot_event."groupKey"
          order by session."startsAt", session.id collate "C") as slot_rank,
        jsonb_build_object(
          'id', session.id,
          'eventId', session."eventId",
          'startsAt', session."startsAt",
          'providerSessionId', coalesce(nullif(session_identity."providerSessionId", ''), nullif(session."externalId", '')),
          'providerEventId', coalesce(session_identity."providerEventId",
            case when slot_source.code is null or slot_source.code = slot_event."sourceCode" then slot_event."externalId" end),
          'sourceCode', coalesce(slot_source.code, slot_event."sourceCode", slot_event."offerSourceCode"),
          'sourceStatus', session."sourceStatus",
          'offerSourceCode', slot_event."offerSourceCode",
          'offerWidgetUrl', slot_event."offerWidgetUrl",
          'offerDeeplinkUrl', slot_event."offerDeeplinkUrl",
          'vacant', session."ticketsVacant"
        ) as slot
      from ranked slot_event
      join "EventSession" session on session."eventId" = slot_event.id
      left join session_identity on session_identity."sessionId" = session.id
      left join "Source" slot_source on slot_source.id = session_identity."sourceId"
      where ${raw(ACTIVE_SESSION_SQL)}
    ),
    grouped_slots as (
      select "groupKey", jsonb_agg(slot order by "startsAt", id collate "C") as "upcomingSlots"
      from ranked_slots where slot_rank <= 32
      group by "groupKey"
    )
    select
      representative.id,
      representative.slug,
      representative."externalId",
      representative."sourceCode",
      representative."sourceName",
      representative."sourceLabel",
      representative.title,
      representative.description,
      representative.kind,
      representative."sourceStatus",
      representative."seoImportPending",
      representative."ageLimit",
      representative."imageUrl",
      representative.category,
      representative."categorySlug",
      representative."primarySubcategorySlug",
      representative."primarySubcategoryTitle",
      representative."freeAdmissionConfirmed",
      representative."weekendSessionConfirmed",
      representative."cityId",
      representative.city,
      representative."citySlug",
      representative."cityHeroImageUrl",
      representative."cityIsDestination",
      representative."regionId",
      representative."regionSlug",
      representative."regionTitle",
      representative."venueId",
      representative."venueSlug",
      representative.venue,
      representative."venueAddress",
      representative."venueMetroStation",
      representative."venueHeroImageUrl",
      representative."venueKind",
      representative."venuePlaceType",
      representative."venuePlaceSubtype",
      representative."overrideTitle",
      representative."overrideDescription",
      representative."overrideShortDescription",
      representative."overrideImageUrl",
      representative."offerSourceCode",
      representative."offerTitle",
      representative."offerPriceRub",
      grouped."catalogOffers",
      representative."offerWidgetUrl",
      representative."offerDeeplinkUrl",
      representative."startsAt",
      representative.tags,
      representative.subcategories,
      grouped."groupKey",
      grouped."groupEventIds",
      grouped."groupedEventsCount",
      grouped."sessionCount",
      grouped."priceFrom",
      grouped."priceTo",
      representative."ticketsVacant" as vacant,
      coalesce(grouped_slots."upcomingSlots", '[]'::jsonb) as "upcomingSlots"
    from grouped
    left join grouped_slots on grouped_slots."groupKey" = grouped."groupKey"
    join ranked representative
      on representative."groupKey" = grouped."groupKey"
     and representative.rank = 1
    order by representative."startsAt" asc nulls last, representative.title asc, representative.id asc
  `);

  return rows;
}

async function attachUnambiguousEventPageSlugs(sessions: PublicSessionDto[], db: CatalogCaptureReader = prisma, strict = false): Promise<PublicSessionDto[]> {
  // Resolve the representative Event through the same verified product key as
  // header search. Do not require every dated TC slot to be written to the
  // EventPageEvent relation; old slot routes remain the fallback.
  const eventIds = [...new Set(sessions.map((session) => session.id).filter(Boolean))];
  if (!eventIds.length) return sessions;
  try {
    const pageSlugByEventId = await resolveEventPageSlugsForEventIds(eventIds, {
      query: async (query, params) => ({
        rows: await measureRebuildStage('sql_eventpage_slug_resolution', () =>
          db.$queryRawUnsafe<Array<{ eventId: string; slug: string }>>(query, ...params),
        (value) => ({ requestedEventCount: eventIds.length, returnedLinkCount: value.length })),
      }),
    });
    const pageSlugs = [...new Set(pageSlugByEventId.values())];
    const peerCityCountBySlug = new Map<string, number>();
    if (pageSlugs.length) {
      const rows = await measureRebuildStage('sql_eventpage_peer_city_counts', () =>
        db.$queryRawUnsafe<Array<{ slug: string; peerCityCount: number }>>(`
        SELECT current_page.slug,
          COUNT(DISTINCT peer_event."primaryCityId")::int AS "peerCityCount"
        FROM "EventPage" current_page
        JOIN "EventTourGroup" tour_group ON tour_group.id = current_page."tourGroupId"
        JOIN "EventPageEvent" current_link ON current_link."eventPageId" = current_page.id
        JOIN "Event" current_event ON current_event.id = current_link."eventId"
        JOIN "EventPage" peer_page ON peer_page."tourGroupId" = tour_group.id
          AND peer_page.id <> current_page.id
          AND peer_page.status = 'READY'
          AND peer_page."publishedAt" IS NOT NULL
          AND peer_page."isIndexable" IS TRUE
        JOIN "EventPageEvent" peer_link ON peer_link."eventPageId" = peer_page.id
        JOIN "Event" peer_event ON peer_event.id = peer_link."eventId"
        WHERE current_page.slug = ANY($1::text[])
          AND current_page.status = 'READY'
          AND current_page."publishedAt" IS NOT NULL
          AND current_page."isIndexable" IS TRUE
          AND current_event."primaryCityId" IS NOT NULL
          AND peer_event."primaryCityId" IS NOT NULL
          AND peer_event."primaryCityId" <> current_event."primaryCityId"
          AND peer_event.status <> 'HIDDEN'
          AND EXISTS (
            SELECT 1 FROM "EventOffer" offer
            WHERE offer."eventId" = peer_event.id AND offer.active IS NOT FALSE
          )
          AND (
            (upper(peer_event.kind::text) = 'OPEN_DATE'
              AND (peer_event."openDateValidTo" IS NULL OR peer_event."openDateValidTo" >= now()))
            OR EXISTS (
              SELECT 1 FROM "EventSession" available_session
              WHERE available_session."eventId" = peer_event.id
                AND available_session."isActive" IS NOT FALSE
                AND available_session."cancelledAt" IS NULL
                AND lower(coalesce(available_session."sourceStatus", '')) NOT IN
                  ('widget_blocked', 'paused', 'suspended', 'stopped', 'cancelled', 'canceled', 'draft', 'hidden', 'stand_by', 'closed', 'sales_closed', 'sale_closed', 'not_for_sale')
                AND (
                  available_session."startsAt" >= now() - interval '15 minutes'
                  OR (available_session."startsAt" < now() AND available_session."endsAt" >= now()
                    AND available_session."endsAt" - available_session."startsAt" < interval '36 hours')
                  OR lower(coalesce(available_session."sourceStatus", '')) IN ('open_date', 'widget')
                )
            )
          )
        GROUP BY current_page.slug
      `, pageSlugs),
      (value) => ({ requestedSlugCount: pageSlugs.length, returnedSlugCount: value.length }));
      for (const row of rows) peerCityCountBySlug.set(row.slug, Number(row.peerCityCount) || 0);
    }
    const publishedPages = new Map<string, boolean>();
    if (pageSlugs.length) {
      const rows = await measureRebuildStage('sql_eventpage_indexability', () =>
        db.$queryRawUnsafe<Array<{ slug: string; isIndexable: boolean }>>(`
        SELECT slug, "isIndexable" FROM "EventPage"
        WHERE slug = ANY($1::text[]) AND status = 'READY' AND "publishedAt" IS NOT NULL
      `, pageSlugs),
      (value) => ({ requestedSlugCount: pageSlugs.length, returnedSlugCount: value.length }));
      for (const page of rows) publishedPages.set(page.slug, page.isIndexable);
    }
    return sessions.map((session) => {
      const linkedSlug = pageSlugByEventId.get(session.id);
      const eventPageSlug = linkedSlug && publishedPages.has(linkedSlug) ? linkedSlug : null;
      const indexable = Boolean(eventPageSlug && publishedPages.get(eventPageSlug));
      return eventPageSlug ? {
        ...session,
        eventPageSlug,
        eventPagePublishedSlug: eventPageSlug,
        peerCityCount: Math.max(session.peerCityCount || 0, indexable ? peerCityCountBySlug.get(eventPageSlug) || 0 : 0),
        ...(indexable ? { eventPageIndexableSlug: eventPageSlug } : {}),
      } : session;
    });
  } catch (error) {
    if (strict) throw error;
    // EventPage migration may not be present on an older instance yet.
    return sessions;
  }
}

/** Offline producer seam. Caller must supply the same read-only RepeatableRead transaction
 * used for Places; no cache publication, no disk I/O, and no fallback on read failure. */
export async function captureNativeEventsFromTransaction(db: CatalogCaptureReader, builtAt: number, ticketscloudOnly = false, excludedEventIds: string[] = []) {
  if(excludedEventIds.length && (!ticketscloudOnly || excludedEventIds.length>1000 || new Set(excludedEventIds).size!==excludedEventIds.length ||
      excludedEventIds.some(id=>!/^evt_[A-Za-z0-9_]{1,80}$/.test(id))))throw Error('COMMERCIAL_HOLD_SCOPE_INVALID');
  const rows = await loadPublicCatalogRows(db, ticketscloudOnly, excludedEventIds);
  const pinned = await loadPinnedEventIds(db);
  const separateCityHubs = collectSeparateCityHubNames(rows);
  const mapped = rows.flatMap(row => {
    const session = mapGroupedPublicSession(row, pinned, { separateCityHubs, nowMs: builtAt });
    return session ? [session] : [];
  });
  const sessions = filterCatalogSessions(dedupeCrossSourceCatalogSessions(regroupMappedPublicCatalogSessions(mapped)), builtAt);
  await attachCatalogRatings(sessions, db);
  const complete = await attachUnambiguousEventPageSlugs(sessions, db, true);
  if (!complete.length) throw new Error('EVENTS_CAPTURE_EMPTY');
  const indexes = serializePublicCatalogLegacyIndexes(complete);
  if (process.env.DAIBILET_CITYFIRST_TYPED_BUILD === '1') indexes.typedCityV1 = serializeProjectionReferences(prepareTypedCityProjection(complete, matchesCatalogQuery));
  return {
    version: 3 as const, builtAt,
    expiresAt: builtAt + Math.max(30_000, PUBLIC_CATALOG_CACHE_MS),
    staleUntil: builtAt + Math.max(60_000, PUBLIC_CATALOG_STALE_MS),
    sessions: complete, indexes, commercialOffers: buildCatalogOfferIdentities(rows, complete),
    sessionsBytes: Buffer.byteLength(JSON.stringify(complete), 'utf8'),
  };
}
function matchesCatalogCity(session: PublicSessionDto, city: string): boolean {
  if (session.city === city || session.destination === city) return true;
  const requested = city.trim().toLowerCase();
  if (!requested) return true;
  const citySlug = String(session.citySlug || '').trim().toLowerCase();
  const sourceCitySlug = String(session.sourceCitySlug || '').trim().toLowerCase();
  return (
    (Boolean(citySlug) && citySlug === requested) ||
    (Boolean(sourceCitySlug) && sourceCitySlug === requested)
  );
}

export function matchesCatalogQuery(
  session: PublicSessionDto,
  query: PublicCatalogQuery,
  ignore: Partial<
    Record<'city' | 'category' | 'landing' | 'excludeLanding' | 'date' | 'price' | 'age' | 'q', boolean>
  > = {},
): boolean {
  if (query.ids?.length) {
    const keys = new Set(query.ids);
    if (!keys.has(session.id) && !(session.groupKey && keys.has(session.groupKey))) return false;
  }
  const destination = query.destination;
  if (destination && destination !== 'all' && session.destination !== destination) return false;
  if (!ignore.city && query.city && query.city !== 'all' && !matchesCatalogCity(session, query.city)) {
    return false;
  }
  if (
    !ignore.category &&
    query.category &&
    query.category !== 'all' &&
    session.category !== query.category &&
    !pickCatalogSubcategories(session).includes(query.category) &&
    session.catalogSubcategory?.slug !== query.category &&
    session.catalogSubcategory?.title !== query.category &&
    session.catalogCategory?.slug !== query.category &&
    session.catalogCategory?.title !== query.category
  ) {
    return false;
  }
  if (query.tag && query.tag !== 'all' && !session.tags.includes(query.tag) &&
    !(session.catalogLists || []).some((entry) => entry.key === query.tag || entry.title === query.tag)) return false;
  if (
    !ignore.landing &&
    query.landing &&
    query.landing !== 'all' &&
    !(session.landingSlugs || []).includes(query.landing)
  ) {
    return false;
  }
  if (!ignore.excludeLanding && query.excludeLanding?.length) {
    const excluded = new Set(
      query.excludeLanding.map((slug) => String(slug || '').trim().toLowerCase()).filter(Boolean),
    );
    const sessionLandings = (session.landingSlugs || []).map((slug) =>
      String(slug || '').trim().toLowerCase(),
    );
    if (sessionLandings.some((slug) => excluded.has(slug))) return false;
  }
  if (!ignore.date && query.date && query.date !== 'all' && !sessionMatchesCatalogPresetDate(session, query.date)) {
    return false;
  }

  const maxPrice = query.maxPrice ?? query.priceMax;
  if (!ignore.price && !matchesCatalogPrice(session, query.minPrice, maxPrice)) return false;
  if (!ignore.age && query.ageMax != null && query.ageMax >= 0 && !matchesCatalogAgeLimit(session, query.ageMax)) {
    return false;
  }
  if (!ignore.date && !sessionMatchesCatalogDayRange(session, query.from, query.to)) return false;

  if (ignore.q) return true;
  const search = query.q?.trim().toLowerCase();
  if (!search) return true;
  return [session.title, session.city, session.destination, session.venue, session.category, ...(session.subcategories || []), ...session.tags]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .includes(search);
}

/** `cities` facet counts against sibling filters only (the city filter is ignored). */
export function buildCatalogCitiesFacet(
  sessions: PublicSessionDto[],
  query: PublicCatalogQuery,
): PublicCatalogDto['facets']['cities'] {
  const forCities = sessions.filter((session) => matchesCatalogQuery(session, query, { city: true }));
  return countCatalogValues(forCities.map((session) => session.destination || session.city))
    .filter(([name, events]) => name !== 'Не указан' && events >= 1)
    .map(([name, events]) => ({ name, events }));
}

export function buildConditionalCatalogFacets(
  sessions: PublicSessionDto[],
  query: PublicCatalogQuery,
): PublicCatalogDto['facets'] {
  const forCategories = sessions.filter((session) => matchesCatalogQuery(session, query, { category: true }));
  // Keep theme counts visible while excludeLanding is on so chips stay toggleable.
  const forLandings = sessions.filter((session) =>
    matchesCatalogQuery(session, query, { landing: true, excludeLanding: true }),
  );
  const forPrice = sessions.filter((session) => matchesCatalogQuery(session, query, { price: true }));
  const forSubcategories = forCategories;

  return {
    cities: buildCatalogCitiesFacet(sessions, query),
    categories: countCatalogValues(forCategories
      .map((session) => session.catalogSubcategory?.title || '')
      .filter(Boolean))
      .filter(([, events]) => events >= 1)
      .map(([name, events]) => ({ name, events })),
    subcategories: countCatalogValues(forSubcategories.flatMap((session) =>
      pickCatalogSubcategories(session, 8).filter((label) => label !== session.catalogSubcategory?.title),
    ))
      .filter(([name, events]) => name.length <= 32 && events >= 1)
      .slice(0, 24)
      .map(([name, events]) => ({ name, events })),
    catalogLists: countCatalogValues(forCategories.flatMap((session) =>
      (session.catalogLists || []).map((entry) => `${entry.key}\u0000${entry.title}`),
    )).map(([encoded, events]) => {
      const [key, title] = encoded.split('\u0000');
      return { key: key as 'family_kids' | 'family_all' | 'free' | 'weekend', title: title || String(key || ''), events };
    }),
    landings: countCatalogValues(forLandings.flatMap((session) => session.landingSlugs || []))
      .filter(([, events]) => events >= 1)
      .map(([slug, events]) => {
        const rule = findLandingRule(slug);
        return { slug, title: rule?.title || humanizeSlug(slug), events };
      }),
    priceSteps: buildCatalogPriceSteps(forPrice),
  };
}

function buildCatalogFacets(sessions: PublicSessionDto[]): PublicCatalogDto['facets'] {
  return buildConditionalCatalogFacets(sessions, {});
}

function catalogRandomSeed(query: PublicCatalogQuery): number {
  const bucket = new Date().toISOString().slice(0, 10);
  const parts = [
    bucket,
    query.city || '',
    query.category || '',
    query.landing || '',
    Array.isArray(query.excludeLanding) ? [...query.excludeLanding].sort().join(',') : '',
    query.q || '',
    query.date || '',
    query.from || '',
    query.to || '',
  ].join('|');
  let hash = 2166136261;
  for (let i = 0; i < parts.length; i += 1) {
    hash ^= parts.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function isDepartingSoonSession(session: PublicSessionDto, now = Date.now()): boolean {
  if (!session.startsAt) return false;
  const startsAt = new Date(session.startsAt).getTime();
  if (!Number.isFinite(startsAt)) return false;
  const diffMs = startsAt - now;
  return diffMs > 0 && diffMs <= 120 * 60 * 1000;
}

function catalogSortDedupes(
  sort: NonNullable<PublicCatalogQuery['sort']>,
  query: PublicCatalogQuery,
): boolean {
  return (sort === 'random' || sort === 'popular') &&
    !String(query.q || '').trim() && !query.ids?.length;
}

export function sortCatalogSessions(
  sessions: PublicSessionDto[],
  sort: NonNullable<PublicCatalogQuery['sort']>,
  query: PublicCatalogQuery,
): PublicSessionDto[] {
  const sorted = [...sessions];
  let result: PublicSessionDto[];
  if (sort === 'random') {
    result = seededNearBiasedShuffleSessions(sorted, catalogRandomSeed(query));
  } else {
    result = sorted.sort((left, right) => compareCatalogOrder(left, right, sort));
  }

  // Popular / random feed: hide same-cover + near-duplicate titles (search & price keep full set).
  if (catalogSortDedupes(sort, query)) {
    result = dedupeCatalogNearDuplicates(result);
  }

  // Chronological, price and popular must keep order. Cover-spread was shuffling «ближайшие» / «популярные».
  if (
    sort === 'price' ||
    sort === 'price_asc' ||
    sort === 'price_desc' ||
    sort === 'time' ||
    sort === 'departing_soon' ||
    sort === 'popular'
  ) {
    return result;
  }
  return spreadCatalogSessionsByCoverImage(result);
}

function comparePrice(left: PublicSessionDto, right: PublicSessionDto): number {
  const leftPrice = Number.isFinite(left.priceFrom) ? Number(left.priceFrom) : Number.POSITIVE_INFINITY;
  const rightPrice = Number.isFinite(right.priceFrom) ? Number(right.priceFrom) : Number.POSITIVE_INFINITY;
  return leftPrice - rightPrice;
}

function catalogPopularScore(session: PublicSessionDto): number {
  let score = (session.sessionCount || 1) * 1000;
  if (String(session.manualLandingStatus || '').toUpperCase() === 'PINNED') score += 1_000_000;
  score += (session.landingSlugs?.length || 0) * 500;
  return score;
}

function compareCatalogOrder(
  left: PublicSessionDto,
  right: PublicSessionDto,
  sort: NonNullable<PublicCatalogQuery['sort']>,
): number {
  if (sort === 'price' || sort === 'price_asc') {
    return comparePrice(left, right) || compareSessionTime(left, right);
  }
  if (sort === 'price_desc') {
    return comparePrice(right, left) || compareSessionTime(left, right);
  }
  if (sort === 'popular') {
    return catalogPopularScore(right) - catalogPopularScore(left) || compareSessionTime(left, right);
  }
  if (sort === 'departing_soon') {
    const leftSoon = isDepartingSoonSession(left) ? 0 : 1;
    const rightSoon = isDepartingSoonSession(right) ? 0 : 1;
    return leftSoon - rightSoon || compareSessionTime(left, right);
  }
  return compareSessionTime(left, right);
}

/** Re-order a hydrated page so card dates match the selected sort (no spread/dedupe). */
export function orderHydratedCatalogPage(
  sessions: PublicSessionDto[],
  sort: NonNullable<PublicCatalogQuery['sort']>,
): PublicSessionDto[] {
  if (sort === 'random') return sessions;
  return [...sessions].sort((left, right) => compareCatalogOrder(left, right, sort));
}

function compareSessionTime(left: PublicSessionDto, right: PublicSessionDto): number {
  const leftOpen = isOpenDateCatalogSession(left) && !left.startsAt;
  const rightOpen = isOpenDateCatalogSession(right) && !right.startsAt;
  const leftTime = leftOpen ? Number.MAX_SAFE_INTEGER - 1 : left.startsAt ? new Date(left.startsAt).getTime() : Number.POSITIVE_INFINITY;
  const rightTime = rightOpen ? Number.MAX_SAFE_INTEGER - 1 : right.startsAt ? new Date(right.startsAt).getTime() : Number.POSITIVE_INFINITY;
  return leftTime - rightTime || left.title.localeCompare(right.title, 'ru');
}

function countCatalogValues(values: string[]): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const value of values) {
    if (!value) continue;
    counts.set(value, (counts.get(value) || 0) + 1);
  }
  return [...counts.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0], 'ru'));
}

function buildCatalogPriceSteps(sessions: PublicSessionDto[]): number[] {
  const prices = sessions
    .map((session) => session.priceFrom)
    .filter((price): price is number => Number.isFinite(price) && Number(price) >= MIN_DISPLAY_PRICE_RUB)
    .sort((left, right) => left - right);
  const maxPrice = prices.at(-1);
  const candidates = [500, 1000, 1500, 2000, 3000, 5000].filter((price) => maxPrice != null && price <= maxPrice);
  return candidates.length ? candidates : [1000, 2000, 3000];
}

function matchesCatalogPrice(
  session: PublicSessionDto,
  minPrice?: number,
  maxPrice?: number,
): boolean {
  const price = session.priceFrom;
  const wantsFree = minPrice === 0 && maxPrice === 0;
  if (wantsFree) return !Number.isFinite(price) || Number(price) <= 0;
  if (minPrice != null && minPrice > 0 && (!Number.isFinite(price) || Number(price) < minPrice)) return false;
  if (maxPrice != null && maxPrice > 0 && (!Number.isFinite(price) || Number(price) > maxPrice)) return false;
  return true;
}

function parseCatalogAgeLimit(value?: string | null): number | null {
  if (!value) return null;
  const match = String(value).match(/\d+/);
  if (!match) return null;
  const age = Number(match[0]);
  return Number.isFinite(age) ? age : null;
}

function matchesCatalogAgeLimit(session: PublicSessionDto, ageMax: number): boolean {
  const limit = parseCatalogAgeLimit(session.ageLimit);
  if (limit == null) return true;
  return limit <= ageMax;
}

function humanizeSlug(slug: string): string {
  return slug
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function clampNumber(value: number | undefined, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(Number(value))));
}

function filterCatalogSessions(sessions: PublicSessionDto[], now = Date.now()): PublicSessionDto[] {
  return sessions.filter((session) =>
    isSaleableForPublicCatalog({
      kind: session.kind ?? null,
      sourceStatus: session.sourceStatus ?? null,
      startsAt: session.startsAt || session.upcomingSlots?.[0]?.startsAt || null,
      purchaseReady: session.purchaseReady ?? false,
      priceFrom: session.priceFrom ?? null,
    }, now),
  );
}

/**
 * Expand upcomingSlots from EventSession rows for TC/Teplohod groups.
 * Catalog cards keep a small limit; venue PDP passes {@link VENUE_PAGE_SLOT_LIMIT}.
 */
export async function hydrateCatalogUpcomingSlots(
  sessions: PublicSessionDto[],
  slotLimit = CATALOG_HYDRATED_SLOT_LIMIT,
): Promise<PublicSessionDto[]> {
  // Small limits (list/card): stop once we have enough chips. Higher venue limits: fill to cap.
  const targetSlotCount =
    slotLimit > CATALOG_HYDRATED_SLOT_LIMIT
      ? slotLimit
      : Math.min(CATALOG_CARD_SLOT_TARGET, Math.max(1, slotLimit));
  const targets = sessions.filter((session) => {
    const provider = session.purchaseProvider;
    if (provider !== 'TEPLOHOD' && provider !== 'TICKETSCLOUD') return false;
    return (session.upcomingSlots?.length || 0) < targetSlotCount;
  });
  if (!targets.length) return sessions;

  const targetIds = new Set(targets.map((session) => session.id));
  const eventIds = [...new Set(
    targets.flatMap((session) => (session.groupEventIds?.length ? session.groupEventIds : [session.id])),
  )];

  const [eventRows, sessionRows] = await Promise.all([
    prisma.event.findMany({
      where: { id: { in: eventIds } },
      select: {
        id: true,
        providerLinks: {
          where: { entityKind: 'EVENT' },
          include: { source: true },
          orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
          take: 1,
        },
      },
    }),
    prisma.eventSession.findMany({
      where: {
        eventId: { in: eventIds },
        isActive: true,
        cancelledAt: null,
        OR: [
          { endsAt: { gte: new Date() } },
          { startsAt: { gte: new Date() } },
        ],
      },
      select: {
        id: true,
        eventId: true,
        startsAt: true,
        endsAt: true,
        sourceStatus: true,
        isActive: true,
        cancelledAt: true,
      },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    }),
  ]);

  const providerByEventId = new Map<string, PurchaseProvider | null>(
    eventRows.map((event) => [
      event.id,
      providerForSource(event.providerLinks[0]?.source.code),
    ]),
  );

  const rowsByEventId = new Map<string, typeof sessionRows>();
  for (const row of sessionRows) {
    if (!row.startsAt) continue;
    if (!isPublicSessionRowOnSale(row)) continue;
    const bucket = rowsByEventId.get(row.eventId) || [];
    if (bucket.length >= slotLimit) continue;
    bucket.push(row);
    rowsByEventId.set(row.eventId, bucket);
  }

  return sessions.map((session) => {
    if (!targetIds.has(session.id)) return session;

    const provider = session.purchaseProvider;
    const hydrationEventIds = pickHydrationEventIds(session, providerByEventId);
    const hydratedSlots: NonNullable<PublicSessionDto['upcomingSlots']> = [];
    const seenStartsAt = new Set<string>();

    for (const eventId of hydrationEventIds) {
      for (const row of rowsByEventId.get(eventId) || []) {
        const startsAt = normalizeStartsAt(row.startsAt);
        if (!startsAt || seenStartsAt.has(startsAt)) continue;
        seenStartsAt.add(startsAt);
        const timeZone = session.timeZone || resolveCityTimeZone(session.city, session.destination);
        const timeLabel = formatTime(startsAt, timeZone);
        const clockKey = `${startsAt.slice(0, 10)}|${timeLabel}`;
        if (seenStartsAt.has(`clock:${clockKey}`)) continue;
        seenStartsAt.add(`clock:${clockKey}`);
        hydratedSlots.push({
          id: row.id,
          eventId: row.eventId,
          startsAt,
          endsAt: normalizeStartsAt(row.endsAt),
          dateLabel: formatDate(startsAt, timeZone),
          timeLabel,
          timeBucket: timeBucket(startsAt, timeZone),
          timeZone,
          // List consumers strip purchaseUrl; keep for event-level hydrate callers.
          purchaseUrl: session.purchaseUrl ?? null,
        });
        if (hydratedSlots.length >= slotLimit) break;
      }
      if (hydratedSlots.length >= slotLimit) break;
    }

    if (hydratedSlots.length <= (session.upcomingSlots?.length || 0)) return session;

    const primary = hydratedSlots[0];
    return {
      ...session,
      upcomingSlots: hydratedSlots,
      sessionCount: Math.max(session.sessionCount || 0, hydratedSlots.length),
      ...(primary?.startsAt
        ? {
            startsAt: primary.startsAt,
            dateLabel: primary.dateLabel,
            timeLabel: primary.timeLabel,
            timeBucket: primary.timeBucket,
          }
        : {}),
    };
  });
}

function pickHydrationEventIds(
  session: PublicSessionDto,
  providerByEventId: Map<string, PurchaseProvider | null>,
): string[] {
  const provider = session.purchaseProvider;
  const candidates = session.groupEventIds?.length ? session.groupEventIds : [session.id];
  if (!provider) return [session.id];

  const matching = candidates.filter((id) => providerByEventId.get(id) === provider);
  return matching.length ? matching : [session.id];
}
