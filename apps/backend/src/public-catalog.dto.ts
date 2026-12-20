import { cachedLandingScheduleTimeBucket, matchesCachedLandingScheduleDay } from './landing-preview-clock.js';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isApiProcessDiagnosticsActive } from './runtime-diagnostics.js';
import { CATALOG_PAGE_SIZE_DEFAULT, CATALOG_PAGE_SIZE_MAX, canonicalNewYearScheduleMetadata, NEW_YEAR_SCHEDULE_LEAN_ENCODING, splitNewYearScheduleSlots, type NewYearScheduleLeanPiece } from '@daibilet/contracts/catalog';
import { assertLandingScheduleGeneration, buildLandingScheduleGeneration, LandingScheduleLimitExceeded, selectCalendarPhysicalExternalId } from './landing-preview-schedule.js';
import { prisma } from '@daibilet/db';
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
import { isPublicCatalogExcludedMuseumAdmission } from './public-catalog-exclusions.js';
import { withPublicCatalogRebuildLock } from './public-catalog-rebuild-lock.js';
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
import { providerForSource, purchaseInfo } from './provider-purchase.js';
import { resolveEventPageSlugsForEventIds } from './public-event-page-links.ts';
import { resolveProjectRoot } from './project-root.js';
import { resolveEditorialEventGroupImage } from './event-cover-images.js';
import { serializePublicCatalogLegacyIndexes } from './public-catalog-legacy-indexes.js';
import type { PublicCatalogMappingRow } from './public-catalog.mapper.js';
import type { PublicCatalogDto, PublicSessionDto } from './types/public.js';
import type { PublicCatalogQuery } from './types/schemas.js';
import type { PurchaseProvider } from './types/common.js';

const MIN_DISPLAY_PRICE_RUB = 100;
const PUBLIC_CATALOG_CACHE_MS = 5 * 60 * 1000;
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
  calendarPreview = false,
): PublicSessionDto {
  const timeZone = session.timeZone || resolveCityTimeZone(session.city, session.destination);
  const previewRows = calendarPreview ? rows : rows.slice(0, CATALOG_HYDRATED_SLOT_LIMIT);
  const upcomingSlots = previewRows.map((row) => {
    const startsAt = normalizeStartsAt(row.startsAt) || '';
    return {
      ...(row.id ? { id: row.id } : {}),
      eventId: row.eventId,
      startsAt,
      endsAt: normalizeStartsAt(row.endsAt),
      dateLabel: formatDate(startsAt, timeZone),
      timeLabel: formatTime(startsAt, timeZone),
      timeBucket: calendarPreview ? cachedLandingScheduleTimeBucket(startsAt, timeZone) : timeBucket(startsAt, timeZone),
      timeZone,
      ...(calendarPreview
        ? { vacant: row.vacant ?? null, purchaseUrl: row.verifiedCalendarPurchaseUrl ?? null }
        : { purchaseUrl: session.purchaseUrl ?? null }),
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
  calendarPreview = false,
  reader: Pick<typeof prisma, '$queryRaw'> = prisma,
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

  const resultBudget = 15_000;
  const stockPredicate = calendarPreview ? sql`
    and (slot."ticketsVacant" is null or slot."ticketsVacant" > 0)
    and lower(coalesce(slot."sourceStatus", '')) not in ('sold_out', 'soldout', 'sold-out')
  ` : sql``;
  const resultLimit = calendarPreview ? sql`limit ${resultBudget + 1}` : sql``;
  const rows = await reader.$queryRaw<CatalogDateRangeSlot[]>(sql`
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
        slot."sourceStatus",
        slot."ticketsVacant" as vacant
      from target
      join "EventSession" slot on slot."eventId" = target."eventId"
      where slot."isActive" = true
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
        ${stockPredicate}
    )
    select id, "eventId", "startsAt", "endsAt", "sourceStatus", vacant
    from matching
    order by "startsAt" asc, id asc
    ${resultLimit}
  `);
  if (calendarPreview && rows.length > resultBudget) throw new LandingScheduleLimitExceeded();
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

type PublicCatalogRow = PublicCatalogMappingRow;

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

function adoptCatalogCache(next: {
  sessions: PublicSessionDto[];
  expiresAt: number;
  staleUntil: number;
  builtAt: number;
  snapshotVersion?: 1 | 2 | 3;
  indexes?: PublicCatalogDiskIndexes;
}, onTimings?: (prepareMs: number, publishMs: number) => void): PublicSessionDto[] {
  const start = onTimings ? performance.now() : 0;
  const sessions = next.sessions.map((session) => {
    const editorialGroupImage = resolveEditorialEventGroupImage(session.groupKey);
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
  const prepared = onTimings ? performance.now() : 0;
  // Prepare the inverse lookup at adoption, not on the first city HTTP request.
  const byId = process.env.DAIBILET_CITY_SCOPE_FIRST === '1' && next.indexes?.destinationIndex
    ? new Map(sessions.map((session) => [String(session.id), session] as const))
    : undefined;
  catalogCache = {
    ...(byId ? { byId } : {}),
    expiresAt: next.expiresAt,
    staleUntil: next.staleUntil,
    sessions,
    builtAt: next.builtAt,
    ...(next.snapshotVersion ? { snapshotVersion: next.snapshotVersion } : {}),
    ...(next.indexes ? { indexes: next.indexes } : {}),
  };
  if (onTimings) onTimings(prepared - start, performance.now() - prepared);
  return sessions;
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
  return resolveSessionsFromIdIndex(catalogCache?.indexes?.destinationIndex, keys);
}

export function readPreparedCityCatalogIndex() {
  const cache = catalogCache;
  const index = cache?.indexes?.destinationIndex;
  const byId = cache?.byId;
  if (!cache || !index || !byId || Date.now() >= cache.staleUntil) return null;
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

/** Date range must search full EventSession rows, never the compact slot preview. */
export async function filterPublicCatalogSessionsByDateRange(
  sessions: PublicSessionDto[],
  range: { from?: string | null; to?: string | null },
  matchSlot?: (session: PublicSessionDto, slot: CatalogDateRangeSlot) => boolean,
  calendarPreview = false,
  calendarReader?: Pick<typeof prisma, '$queryRaw' | 'event' | 'eventSession'>,
): Promise<PublicSessionDto[]> {
  if (!range.from && !range.to) return sessions;
  if (calendarPreview && !calendarReader) {
    if ((catalogCache?.snapshotVersion || 1) < 3) throw new LandingScheduleLimitExceeded();
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw(sql`SET TRANSACTION READ ONLY`);
      await tx.$executeRaw(sql`SET LOCAL statement_timeout = '1500ms'`);
      return filterPublicCatalogSessionsByDateRange(sessions, range, matchSlot, true, tx);
    }, { isolationLevel: 'RepeatableRead', timeout: 3500, maxWait: 500 });
  }
  const candidateIds = new Set(sessions.map((session) => session.id));
  let completeSessions = sessions;
  if ((catalogCache?.snapshotVersion || 1) < 3) {
    if (calendarPreview) throw new LandingScheduleLimitExceeded(); // Do not trigger an unbounded rebuild from public reads.
    const refreshed = await getPublicCatalogSessions(true, { hydrateSlots: false });
    completeSessions = refreshed.filter((session) => candidateIds.has(session.id));
  }
  const calendarEventIds = new Map<string, string[]>();
  const physicalLinks = new Map<string, { sourceId: string; sourceCode: string; externalId: string; provider: 'TEPLOHOD' | 'TICKETSCLOUD' }>();
  if (calendarPreview) {
    // Mirror normal hydration's provider ownership rule. Do not pass a sibling
    // provider's slots to the card CTA, and do not manufacture per-session URLs.
    const ids = [...new Set(completeSessions.flatMap((session) => session.groupEventIds?.length ? session.groupEventIds : [session.id]))];
    if (ids.length > 4_000) throw new LandingScheduleLimitExceeded();
    const providers = ids.length ? await (calendarReader ?? prisma).event.findMany({
      where: { id: { in: ids } },
      select: { id: true, providerLinks: { where: { entityKind: 'EVENT' },
        select: { sourceId: true, externalId: true, source: { select: { code: true } } },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: 2 } },
    }) : [];
    for (const event of providers) {
      if (event.providerLinks.length !== 1) continue;
      const link = event.providerLinks[0]!;
      const provider = providerForSource(link.source.code);
      if (provider === 'TEPLOHOD' || provider === 'TICKETSCLOUD') {
        physicalLinks.set(event.id, { sourceId: link.sourceId, sourceCode: link.source.code, externalId: link.externalId, provider });
      }
    }
    for (const session of completeSessions) {
      const groupIds = session.groupEventIds?.length ? session.groupEventIds : [session.id];
      // Absence of a positive provider match is not permission to substitute the group primary.
      calendarEventIds.set(session.id, session.purchaseProvider
        ? groupIds.filter((id) => physicalLinks.get(id)?.provider === session.purchaseProvider)
        : []);
    }
  }
  const slotsByGroup = await findCatalogGroupsWithDateRangeSlots(
    completeSessions.map((session) => ({
      id: session.id,
      ...(session.groupEventIds ? { groupEventIds: session.groupEventIds } : {}),
      ...(calendarEventIds.has(session.id) ? { eligibleEventIds: calendarEventIds.get(session.id)! } : {}),
      timeZone: session.timeZone || resolveCityTimeZone(session.city, session.destination),
    })),
    range,
    async (eventIds) => {
      const rows = await loadPublicCatalogDateRangeSlots(completeSessions, eventIds, range.from, range.to, calendarPreview, calendarReader);
      if (!calendarPreview || !calendarReader) return rows;
      const tcSessionIds = rows.flatMap((row) => row.id && physicalLinks.get(row.eventId)?.provider === 'TICKETSCLOUD' ? [row.id] : []);
      const sourceIds = [...new Set([...physicalLinks.values()].filter((link) => link.provider === 'TICKETSCLOUD').map((link) => link.sourceId))];
      const linked = tcSessionIds.length ? await calendarReader.eventSession.findMany({
        where: { id: { in: tcSessionIds } },
        select: { id: true, providerLinks: { where: { entityKind: 'SESSION', sourceId: { in: sourceIds } },
          select: { sourceId: true, externalParentId: true, externalId: true }, take: 2 } },
      }) : [];
      const sessionLinks = new Map(linked.map((row) => [row.id, row.providerLinks]));
      return rows.map((row) => {
        const eventLink = physicalLinks.get(row.eventId);
        if (!eventLink) return row;
        const externalId = selectCalendarPhysicalExternalId(eventLink, row.id ? sessionLinks.get(row.id) || [] : []);
        const verifiedCalendarPurchaseUrl = externalId
          ? purchaseInfo({ sourceCode: eventLink.sourceCode, externalId }).url
          : null;
        return { ...row, verifiedCalendarPurchaseUrl };
      });
    },
    calendarPreview ? matchesCachedLandingScheduleDay : undefined,
  );
  // When a landing already matched editorial rules, preserve its candidate metadata.
  return (matchSlot ? sessions : completeSessions).flatMap((session) => {
    const slots = slotsByGroup.get(session.id) || [];
    const inProvider = calendarPreview ? slots.filter((slot) => calendarEventIds.get(session.id)?.includes(slot.eventId)) : slots;
    const eligible = matchSlot ? inProvider.filter((slot) => matchSlot(session, slot)) : inProvider;
    return eligible.length ? [withDateRangePreviewSlots(session, eligible, calendarPreview)] : [];
  });
}

async function resolveCatalogSelection(query: PublicCatalogQuery) {
  // Base catalog cache omits heavy slot hydration; hydrate only when ranking needs it.
  const sessions = await getPublicCatalogSessions(query.refresh === 1, { hydrateSlots: false });
  const byIds = Boolean(query.ids?.length);
  const visibleSessions = sessions.filter(
    (session) => !isPublicCatalogExcludedMuseumAdmission(session),
  );
  // Favorites / ids lookup: allow sessions without cover; normal catalog stays cover-gated.
  let sourceSessions = byIds ? visibleSessions : visibleSessions.filter(sessionHasCoverImage);
  let dateFilteredByDb = false;
  if (query.from || query.to) {
    const calendarPreview = query.landingSchedule === 1;
    const candidates = calendarPreview
      ? sourceSessions.filter((session) => session.purchaseReady && (session.landingSlugs || []).includes('new-year'))
      : sourceSessions;
    sourceSessions = await filterPublicCatalogSessionsByDateRange(candidates, {
      ...(query.from ? { from: query.from } : {}),
      ...(query.to ? { to: query.to } : {}),
    }, undefined, calendarPreview);
    dateFilteredByDb = true;
  }
  const filtered = sourceSessions.filter((session) =>
    matchesCatalogQuery(session, query, { date: dateFilteredByDb }),
  );
  return { byIds, sourceSessions, filtered };
}

function hydrateCatalogBeforeRanking(query: PublicCatalogQuery, filteredCount: number): boolean {
  return Boolean(query.city) || filteredCount <= 600;
}

export async function buildPublicCatalogCountDto(query: PublicCatalogQuery): Promise<{ total: number }> {
  const { filtered } = await resolveCatalogSelection(query);
  const sortKey = query.sort || 'time';
  // Most sorts only order/spread cards. Popular/random can change cardinality
  // (and hydration can affect the dedup winner), so keep their exact ranking path.
  if (!catalogSortDedupes(sortKey, query)) return { total: filtered.length };
  const ranked = hydrateCatalogBeforeRanking(query, filtered.length)
    ? await hydrateCatalogUpcomingSlots(filtered, LIST_SLOT_PREVIEW_LIMIT)
    : filtered;
  return { total: sortCatalogSessions(ranked, sortKey, query).length };
}

function toPublicSchedulePreviewItem(session: PublicSessionDto) {
  return {
    ...toPublicCatalogListItem(session),
    // Selected calendar links are proved per physical slot rather than inherited from the group.
    purchaseUrl: null,
    widgetUrl: null,
    deeplinkUrl: null,
    timeZone: session.timeZone || resolveCityTimeZone(session.city, session.destination),
    upcomingSlots: (session.upcomingSlots || []).map((slot) => {
      const { id, eventId, startsAt, dateLabel, timeLabel, purchaseUrl } = slot;
      const vacant = 'vacant' in slot && typeof slot.vacant === 'number' ? slot.vacant : null;
      return { ...(id ? { id } : {}), ...(eventId ? { eventId } : {}), startsAt, dateLabel, timeLabel, vacant, purchaseUrl: purchaseUrl ?? null };
    }),
  };
}

export async function buildPublicCatalogDto(query: PublicCatalogQuery): Promise<PublicCatalogDto> {
  const { byIds, sourceSessions, filtered } = await resolveCatalogSelection(query);
  const sortKey = query.sort || 'time';
  // City/scoped lists are small enough to hydrate next-session times before sort.
  // National dumps stay page-hydrated so we do not Prisma-scan thousands of rows.
  const calendarPreview = query.landingSchedule === 1;
  const hydrateAllForSort = !calendarPreview && hydrateCatalogBeforeRanking(query, filtered.length);
  const ranked = hydrateAllForSort
    ? await hydrateCatalogUpcomingSlots(filtered, LIST_SLOT_PREVIEW_LIMIT)
    : filtered;
  const sorted = sortCatalogSessions(ranked, sortKey, query);
  const defaultLimit = byIds ? Math.min(Math.max(query.ids!.length, 1), CATALOG_PAGE_SIZE_MAX) : CATALOG_PAGE_SIZE_DEFAULT;
  const limit = clampNumber(query.limit, 1, CATALOG_PAGE_SIZE_MAX, defaultLimit);
  // Public transport fragments never carry >96 slots, even a dense 45-day
  // group. The SQL result/result-memory hard budget is still independently bounded.
  const leanSchedule = calendarPreview && query.scheduleEncoding === NEW_YEAR_SCHEDULE_LEAN_ENCODING;
  const scheduleFragments = calendarPreview ? sorted.flatMap((session) => {
    const parts = splitNewYearScheduleSlots(session.upcomingSlots || []);
    const metadataDigest = leanSchedule
      ? createHash('sha256').update(canonicalNewYearScheduleMetadata(toPublicCatalogListItem(session))).digest('hex')
      : '';
    return parts.map((slots, index) => ({
      session: { ...session, upcomingSlots: slots }, index, count: parts.length, metadataDigest,
    }));
  }) : null;
  const projectFragment = (fragment: NonNullable<typeof scheduleFragments>[number]) => ({
    ...toPublicSchedulePreviewItem(fragment.session),
    ...(fragment.count > 1 ? { scheduleFragment: { index: fragment.index, count: fragment.count } } : {}),
  });
  const projectLeanFragment = (fragment: NonNullable<typeof scheduleFragments>[number]): NewYearScheduleLeanPiece => {
    const { session, metadataDigest, index, count } = fragment;
    const purchaseUrls: string[] = [];
    const purchaseRefs = new Map<string, number>();
    const upcomingSlots = (session.upcomingSlots || []).map((slot) => {
      const { id, eventId, startsAt, dateLabel, timeLabel, purchaseUrl } = slot;
      let purchaseRef: number | null = null;
      if (purchaseUrl) {
        purchaseRef = purchaseRefs.get(purchaseUrl) ?? purchaseUrls.length;
        if (purchaseRef === purchaseUrls.length) {
          purchaseRefs.set(purchaseUrl, purchaseRef);
          purchaseUrls.push(purchaseUrl);
        }
      }
      const vacant = 'vacant' in slot && typeof slot.vacant === 'number' ? slot.vacant : null;
      return { ...(id ? { id } : {}), ...(eventId ? { eventId } : {}), startsAt, dateLabel, timeLabel, vacant, purchaseRef };
    });
    return {
      id: session.id, metadataDigest, ...(count > 1 ? { scheduleFragment: { index, count } } : {}),
      startsAt: session.startsAt, dateLabel: session.dateLabel, timeLabel: session.timeLabel, timeBucket: session.timeBucket,
      timeZone: session.timeZone || resolveCityTimeZone(session.city, session.destination),
      ...(session.sessionCount != null ? { sessionCount: session.sessionCount } : {}),
      purchaseUrls, upcomingSlots,
    };
  };
  const total = scheduleFragments?.length ?? sorted.length;
  const maxOffset = total > 0 ? Math.floor((total - 1) / limit) * limit : 0;
  // Prefer explicit offset; otherwise map `page` (catalog UI «Показать ещё»).
  const rawOffset =
    query.offset != null
      ? clampNumber(query.offset, 0, 100000, 0)
      : query.page != null && query.page > 1
        ? (Math.max(1, query.page) - 1) * limit
        : 0;
  const offset = Math.min(rawOffset, maxOffset);
  const pageRows = sorted.slice(offset, offset + limit);
  const items = scheduleFragments
    ? leanSchedule ? [] : scheduleFragments.slice(offset, offset + limit).map(projectFragment)
    : orderHydratedCatalogPage(hydrateAllForSort ? pageRows : await hydrateCatalogUpcomingSlots(pageRows, LIST_SLOT_PREVIEW_LIMIT), sortKey)
        .map(toPublicCatalogListItem);
  // Facets are conditional: each dimension counts against sibling filters (not the full catalog).
  const facets = buildConditionalCatalogFacets(sourceSessions, query);
  let scheduleWindow: PublicCatalogDto['scheduleWindow'];
  let scheduleRows: NewYearScheduleLeanPiece[] | undefined;
  if (scheduleFragments && query.from && query.to) {
    const window = { from: query.from, to: query.to };
    // For lean projections the hash includes immutable card digests plus mutable slot/owner fields.
    const generation = buildLandingScheduleGeneration(window, limit, scheduleFragments, facets, leanSchedule ? projectLeanFragment : projectFragment);
    assertLandingScheduleGeneration(rawOffset, query.scheduleGeneration, generation);
    scheduleWindow = { ...window, generation, groups: sorted.length, ...(leanSchedule ? { encoding: NEW_YEAR_SCHEDULE_LEAN_ENCODING } : {}) };
    if (leanSchedule) scheduleRows = scheduleFragments.slice(offset, offset + limit).map(projectLeanFragment);
  }

  return {
    generatedAt: new Date().toISOString(),
    total,
    offset,
    limit,
    hasMore: offset + (scheduleRows?.length ?? items.length) < total,
    items,
    facets,
    ...(scheduleWindow ? { scheduleWindow } : {}),
    ...(scheduleRows ? { scheduleRows } : {}),
  };
}

export async function getPublicCatalogSessions(
  forceRefresh = false,
  options: { hydrateSlots?: boolean } = {},
): Promise<PublicSessionDto[]> {
  const hydrateSlots = options.hydrateSlots !== false;
  const now = Date.now();

  if (forceRefresh) {
    if (catalogCache?.sessions) {
      catalogCache = { ...catalogCache, expiresAt: 0, staleUntil: 0 };
    }
    const sessions = await awaitCatalogRebuild('force-refresh');
    return hydrateSlots ? hydrateCatalogUpcomingSlots(sessions) : sessions;
  }

  // Warm path: fresh memory hit returns before any disk promote (Codex / INC.504.5c stat-gate).
  if (catalogCache?.sessions?.length) {
    const cached = catalogCache;
    if (now < cached.expiresAt) {
      return hydrateSlots ? hydrateCatalogUpcomingSlots(cached.sessions) : cached.sessions;
    }
    // Soft-SWR: serve stale immediately; cheap mtime-gated promote may refresh memory if worker wrote newer file.
    logStaleCatalogUsage(now, cached);
    void promoteDiskCacheIfNewerAsync();
    const reason = now < (cached.staleUntil || 0) ? 'swr' : 'soft-expire';
    triggerBackgroundCatalogRebuild(reason);
    return hydrateSlots ? hydrateCatalogUpcomingSlots(cached.sessions) : cached.sessions;
  }

  // Cold: await async disk promote once, then rebuild if still empty.
  await promoteDiskCacheIfNewerAsync();
  if (catalogCache?.sessions?.length) {
    const cached = catalogCache;
    if (now < (cached.expiresAt || 0)) {
      return hydrateSlots ? hydrateCatalogUpcomingSlots(cached.sessions) : cached.sessions;
    }
    logStaleCatalogUsage(now, cached);
    triggerBackgroundCatalogRebuild(now < (cached.staleUntil || 0) ? 'swr' : 'soft-expire');
    return hydrateSlots ? hydrateCatalogUpcomingSlots(cached.sessions) : cached.sessions;
  }

  const sessions = await awaitCatalogRebuild('cold');
  return hydrateSlots ? hydrateCatalogUpcomingSlots(sessions) : sessions;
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

/**
 * Async disk -> memory Soft-SWR promote with atomic pointer swap.
 * Stat-gated: unchanged mtime skips readFile + JSON.parse of v1/v2/v3 snapshot.
 */
async function promoteDiskCacheIfNewerAsync(): Promise<void> {
  if (catalogDiskPromotePromise) return catalogDiskPromotePromise;

  catalogDiskPromotePromise = (async () => {
    try {
      const loaded = await loadPublicCatalogDiskCacheWithStat(catalogDiskKnownMtimeMs, isApiProcessDiagnosticsActive());
      if (loaded.status === 'missing') return;
      catalogDiskKnownMtimeMs = loaded.mtimeMs;
      if (loaded.status === 'unchanged') return;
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
  const mode = resolveCatalogRebuildMode();
  if (mode === 'off') return;
  if (catalogBuildPromise) return;

  if (mode === 'child') {
    spawnCatalogRebuildChild(reason);
    return;
  }

  void scheduleInlineCatalogRebuild(reason);
}

async function awaitCatalogRebuild(reason: string): Promise<PublicSessionDto[]> {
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
    void scheduleInlineCatalogRebuild(reason);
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
          async () => serializePublicCatalogLegacyIndexes(sessionsWithEventPages),
          (value) => ({ hasIndexes: Boolean(value) }),
        );
      } catch (error) {
        console.warn(
          `Public catalog disk indexes serialize skipped: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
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

async function attachCatalogRatings(sessions: PublicSessionDto[]): Promise<void> {
  const eventIds = [...new Set(sessions.flatMap((session) =>
    session.groupEventIds?.length ? session.groupEventIds : [session.id],
  ))];
  if (!eventIds.length) return;

  const aggregates = new Map<string, { sum: number; count: number }>();
  for (let offset = 0; offset < eventIds.length; offset += 500) {
    const batchEventIds = eventIds.slice(offset, offset + 500);
    const rows = await measureRebuildStage(`sql_review_aggregates_${Math.floor(offset / 500) + 1}`, () =>
      prisma.review.groupBy({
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

async function loadPinnedEventIds(): Promise<Set<string>> {
  const rows = await prisma.$queryRaw<Array<{ eventId: string }>>(sql`
    select distinct "eventId"
    from "LandingMatch"
    where coalesce(reasons->>'manualStatus', '') = 'PINNED'
  `);
  return new Set(rows.map((row) => row.eventId));
}

async function loadPublicCatalogRows(): Promise<PublicCatalogRow[]> {
  const rows = await prisma.$queryRaw<PublicCatalogRow[]>(sql`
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
        offer."eventId",
        offer."sourceCode",
        offer.title,
        offer."priceRub",
        offer."widgetUrl",
        offer."deeplinkUrl"
      from "EventOffer" offer
      where offer.active = true
      order by offer."eventId", (offer."priceRub" >= ${MIN_DISPLAY_PRICE_RUB}) desc nulls last, offer."priceRub" asc nulls last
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
        jsonb_agg(
          jsonb_build_object(
            'eventId', id,
            'startsAt', "startsAt",
            'externalId', "externalId",
            'sourceCode', "sourceCode",
            'sourceStatus', "sourceStatus",
            'offerSourceCode', "offerSourceCode",
            'offerWidgetUrl', "offerWidgetUrl",
            'offerDeeplinkUrl', "offerDeeplinkUrl",
            'vacant', "ticketsVacant"
          )
          order by case when lower(coalesce("sourceStatus", '')) in (${raw(PUBLIC_SALES_BLOCKED_STATUS_SQL)}) then 1 else 0 end,
            "startsAt" asc nulls last,
            id asc
        ) as "upcomingSlots"
      from ranked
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
      grouped."upcomingSlots"
    from grouped
    join ranked representative
      on representative."groupKey" = grouped."groupKey"
     and representative.rank = 1
    order by representative."startsAt" asc nulls last, representative.title asc, representative.id asc
  `);

  return rows;
}

async function attachUnambiguousEventPageSlugs(sessions: PublicSessionDto[]): Promise<PublicSessionDto[]> {
  // Resolve the representative Event through the same verified product key as
  // header search. Do not require every dated TC slot to be written to the
  // EventPageEvent relation; old slot routes remain the fallback.
  const eventIds = [...new Set(sessions.map((session) => session.id).filter(Boolean))];
  if (!eventIds.length) return sessions;
  try {
    const pageSlugByEventId = await resolveEventPageSlugsForEventIds(eventIds, {
      query: async (query, params) => ({
        rows: await measureRebuildStage('sql_eventpage_slug_resolution', () =>
          prisma.$queryRawUnsafe<Array<{ eventId: string; slug: string }>>(query, ...params),
        (value) => ({ requestedEventCount: eventIds.length, returnedLinkCount: value.length })),
      }),
    });
    const pageSlugs = [...new Set(pageSlugByEventId.values())];
    const peerCityCountBySlug = new Map<string, number>();
    if (pageSlugs.length) {
      const rows = await measureRebuildStage('sql_eventpage_peer_city_counts', () =>
        prisma.$queryRawUnsafe<Array<{ slug: string; peerCityCount: number }>>(`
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
        prisma.$queryRawUnsafe<Array<{ slug: string; isIndexable: boolean }>>(`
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
  } catch {
    // EventPage migration may not be present on an older instance yet.
    return sessions;
  }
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

function matchesCatalogQuery(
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
  if (!ignore.date && !sessionMatchesCatalogDayRange(session, query.from, query.to,
    query.landingSchedule === 1 ? matchesCachedLandingScheduleDay : undefined)) return false;

  if (ignore.q) return true;
  const search = query.q?.trim().toLowerCase();
  if (!search) return true;
  return [session.title, session.city, session.destination, session.venue, session.category, ...(session.subcategories || []), ...session.tags]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .includes(search);
}

function buildConditionalCatalogFacets(
  sessions: PublicSessionDto[],
  query: PublicCatalogQuery,
): PublicCatalogDto['facets'] {
  const forCities = sessions.filter((session) => matchesCatalogQuery(session, query, { city: true }));
  const forCategories = sessions.filter((session) => matchesCatalogQuery(session, query, { category: true }));
  // Keep theme counts visible while excludeLanding is on so chips stay toggleable.
  const forLandings = sessions.filter((session) =>
    matchesCatalogQuery(session, query, { landing: true, excludeLanding: true }),
  );
  const forPrice = sessions.filter((session) => matchesCatalogQuery(session, query, { price: true }));
  const forSubcategories = forCategories;

  return {
    cities: countCatalogValues(forCities.map((session) => session.destination || session.city))
      .filter(([name, events]) => name !== 'Не указан' && events >= 1)
      .map(([name, events]) => ({ name, events })),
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

function sortCatalogSessions(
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

function filterCatalogSessions(sessions: PublicSessionDto[]): PublicSessionDto[] {
  return sessions.filter((session) =>
    isSaleableForPublicCatalog({
      kind: session.kind ?? null,
      sourceStatus: session.sourceStatus ?? null,
      startsAt: session.startsAt || session.upcomingSlots?.[0]?.startsAt || null,
      purchaseReady: session.purchaseReady ?? false,
      priceFrom: session.priceFrom ?? null,
    }),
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
