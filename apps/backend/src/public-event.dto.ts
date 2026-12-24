import {
  createPublicEventDtoCache,
  resolvePublicEventBuildLimits,
  type PublicEventDtoCacheStats,
} from './public-event-dto-cache.js';
import {
  createPrismaExclusionQuery,
  loadExcludedHpEventIds,
  loadExcludedHpEventPageSlugs,
} from './excluded-provider-scope.js';
import type { Prisma } from '@daibilet/db';
import { publicEventPrisma as prisma } from './public-event-db.js';
import { join } from '@daibilet/db/sql';
import {
  hasUpcomingOrOpenSchedule,
  isOpenDateCatalogRow,
  isPublicSessionRowOnSale,
  isStartedTicketcloudSlot,
  isSaleableEventForPublic,
  isWideLifetimeSession,
  PUBLIC_SALES_BLOCKED_STATUSES,
  resolvePublicEventAvailability,
} from './catalog-availability.js';
import { isLocalWeekend, resolveCityTimeZone } from './city-timezone.js';
import { formatDate, formatTime, normalizeStartsAt, timeBucket } from './public-datetime.js';
import { dedupePublicOffers, preferNamedTicketOffers } from './public-offers.js';
import { findLandingRule, matchingLandingSlugs } from './landing-rules.js';
import {
  buildProviderWidgetPayload,
  buildProviderWidgetUrl,
  providerForSource,
  purchaseInfo,
  resolveSessionPurchaseExternalId,
} from './provider-purchase.js';
import type { PurchaseProvider } from './types/common.js';
import { resolveEditorialEventGroupImage, resolveEditorialEventImage } from './event-cover-images.js';
import { pickFirstUsableEventImageUrl } from './event-image-url.js';
import {
  pickPrimarySessionPurchase,
  shouldSynthesizeWidgetOnlySession,
} from './public-event-widget-fallback.js';
import { pickCatalogSubcategories } from './public-catalog.mapper.js';
import {
  catalogListsWithTitles,
  normalizeCatalogTagLabels,
  resolveCatalogLists,
  resolveEventTaxonomy,
} from './catalog-taxonomy.js';
import { formatReviewDisplayName } from './review-display.js';
import { spreadCatalogSessionsByCoverImage } from './public-catalog-spread.js';
import { pickRelatedSessions } from './event-related.js';
import { settleAllOrThrow } from './public-event-parallel.js';
import { resolveEventPageSlugsForEventIds } from './public-event-page-links.js';
import { formatPublicEventTitle } from './event-title-normalize.ts';
import type {
  PublicEventDto,
  PublicEventPageDto,
  PublicPdpDocumentDto,
  PublicOfferDto,
  PublicPurchaseOptionDto,
  PublicSessionDto,
  PublicTicketPriceDto,
} from './types/public.js';
import {
  normalizePublicEventPagination,
  paginatePublicEventSessions,
  PUBLIC_EVENT_SESSION_PAGE_SIZE,
  type PublicEventPagination,
  type PublicEventSchedulePage,
} from './public-event-pagination.js';
import { CERTIFIED_PUBLIC_EVENT_SCHEDULE_SQL } from './public-event-schedule-read.js';

const MIN_DISPLAY_PRICE_RUB = 100;

const eventInclude = {
  primaryCity: { include: { region: true } },
  venue: true,
  category: true,
  primarySubcategory: true,
  subcategories: { include: { subcategory: true } },
  tags: { include: { tag: true } },
  override: true,
  providerLinks: {
    where: { entityKind: 'EVENT' },
    include: { source: true },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
  },
  sourceLinks: {
    include: { source: true },
    orderBy: { updatedAt: 'desc' },
  },
} as const satisfies Prisma.EventInclude;

const sessionInclude = {
  providerLinks: {
    where: { entityKind: 'SESSION' },
    include: { source: true },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
  },
} as const satisfies Prisma.EventSessionInclude;

const offerInclude = {
  providerLinks: {
    where: { entityKind: 'OFFER' },
    include: { source: true },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
  },
} as const satisfies Prisma.EventOfferInclude;

type EventRecord = Prisma.EventGetPayload<{ include: typeof eventInclude }>;
type SessionRecord = Prisma.EventSessionGetPayload<{ include: typeof sessionInclude }>;
type OfferRecord = Prisma.EventOfferGetPayload<{ include: typeof offerInclude }>;

interface EventIdentity {
  sourceCode: string | null;
  sourceName: string | null;
  externalId: string | null;
  sourceUrl: string | null;
}

interface MappedOffer extends PublicOfferDto {
  eventId: string;
  sortOrder: number | null;
  sourceTicketId: string | null;
  payload: Prisma.JsonValue | null;
}

type PublicEventSession = PublicEventPageDto['sessions'][number];
type RequestedSessionContext = NonNullable<PublicEventPageDto['requestedSessionContext']>;

const eventDtoCache = createPublicEventDtoCache<PublicEventPageDto | PublicEventSchedulePage | null>(
  resolvePublicEventBuildLimits(),
);

function isPublicEventSchedulePage(
  value: PublicEventPageDto | PublicEventSchedulePage,
): value is PublicEventSchedulePage {
  return 'scheduleVersion' in value && (value as { scheduleVersion?: unknown }).scheduleVersion === 'v1';
}

type PublicTourPeer = NonNullable<PublicEventPageDto['peerEvents']>[number];

async function loadIndexableEventPageSlugs(eventIds: string[]): Promise<Map<string, string>> {
  const uniqueIds = [...new Set(eventIds.filter(Boolean))];
  if (!uniqueIds.length) return new Map();
  try {
    const rows = await prisma.$queryRawUnsafe<Array<{ eventId: string; slug: string }>>(`
      SELECT DISTINCT ON (link."eventId") link."eventId", page.slug
      FROM "EventPageEvent" link
      JOIN "EventPage" page ON page.id = link."eventPageId"
      WHERE link."eventId" = ANY($1::text[])
        AND page.status = 'READY'
        AND page."publishedAt" IS NOT NULL
        AND page."isIndexable" IS TRUE
      ORDER BY link."eventId", link.position, link."createdAt", page.slug
    `, uniqueIds);
    return new Map(rows.map((row) => [row.eventId, row.slug]));
  } catch (error) {
    if ((error as { code?: string })?.code === 'P2021' || (error as { code?: string })?.code === '42P01') return new Map();
    throw error;
  }
}

async function loadPublishedTourPeers(eventId: string): Promise<{ assigned: boolean; peers: PublicTourPeer[] }> {
  try {
    const result = await prisma.$queryRawUnsafe<Array<PublicTourPeer & { eventPageSlug: string | null }>>(`
      WITH city_candidates AS (
      SELECT peer_event.id,
        peer_event.slug,
        peer_page.slug AS "eventPageSlug",
        peer_event.title,
        city.title AS city,
        city.slug AS "citySlug",
        COALESCE(NULLIF(venue."editorialTitle", ''), venue.title, '') AS venue,
        COALESCE(venue.slug, '') AS "venueSlug",
        peer_event."startsAt" AS "startsAt",
        peer_event."priceFromRub" AS "priceFrom",
        ROW_NUMBER() OVER (
          PARTITION BY city.id
          ORDER BY peer_event."startsAt" NULLS LAST, peer_page.slug
        ) AS city_rank
      FROM "EventPageEvent" current_link
      JOIN "EventPage" current_page ON current_page.id = current_link."eventPageId"
      JOIN "EventTourGroup" tour_group ON tour_group.id = current_page."tourGroupId"
      JOIN "Event" current_event ON current_event.id = current_link."eventId"
      JOIN "EventPage" peer_page ON peer_page."tourGroupId" = tour_group.id AND peer_page.id <> current_page.id
      JOIN LATERAL (
        SELECT event.id, event.slug, event.title, event."primaryCityId", event."venueId", event."priceFromRub",
          (
            SELECT min(session."startsAt")
            FROM "EventSession" session
            WHERE session."eventId" = event.id
              AND session."isActive" IS TRUE
              AND session."cancelledAt" IS NULL
              AND session."startsAt" >= now() - interval '15 minutes'
              AND lower(coalesce(session."sourceStatus", '')) NOT IN
                ('widget_blocked', 'paused', 'suspended', 'stopped', 'cancelled', 'canceled', 'draft', 'hidden', 'stand_by', 'closed', 'sales_closed', 'sale_closed', 'not_for_sale')
          ) AS "startsAt"
        FROM "EventPageEvent" peer_link
        JOIN "Event" event ON event.id = peer_link."eventId"
        WHERE peer_link."eventPageId" = peer_page.id
          AND event."primaryCityId" IS NOT NULL
          AND event.status <> 'HIDDEN'
          AND EXISTS (
            SELECT 1 FROM "EventOffer" offer
            WHERE offer."eventId" = event.id AND offer.active IS NOT FALSE
              AND (
                (upper(event.kind::text) = 'OPEN_DATE'
                  AND (event."openDateValidTo" IS NULL OR event."openDateValidTo" >= now()))
                OR EXISTS (
                  SELECT 1 FROM "EventSession" available_session
                  WHERE available_session."eventId" = event.id
                    AND available_session."isActive" IS NOT FALSE
                    AND available_session."cancelledAt" IS NULL
                    AND lower(coalesce(available_session."sourceStatus", '')) NOT IN
                      ('widget_blocked', 'paused', 'suspended', 'stopped', 'cancelled', 'canceled', 'draft', 'hidden', 'stand_by', 'closed', 'sales_closed', 'sale_closed', 'not_for_sale')
                    AND (
                      (available_session."startsAt" IS NOT NULL AND available_session."startsAt" >= now() - interval '15 minutes')
                      OR (available_session."startsAt" IS NOT NULL AND available_session."endsAt" IS NOT NULL
                        AND available_session."startsAt" < now() AND available_session."endsAt" >= now()
                        AND available_session."endsAt" - available_session."startsAt" < interval '36 hours')
                      OR lower(coalesce(available_session."sourceStatus", '')) IN ('open_date', 'widget')
                    )
                )
              )
          )
        ORDER BY "startsAt" NULLS LAST, peer_link.position, peer_link."createdAt", event.id
        LIMIT 1
      ) peer_event ON peer_event."primaryCityId" <> current_event."primaryCityId"
      JOIN "City" city ON city.id = peer_event."primaryCityId"
      LEFT JOIN "Venue" venue ON venue.id = peer_event."venueId"
      WHERE current_link."eventId" = $1
        AND current_page.status = 'READY' AND current_page."publishedAt" IS NOT NULL
        AND peer_page.status = 'READY' AND peer_page."publishedAt" IS NOT NULL
        AND peer_page."isIndexable" IS TRUE
      )
      SELECT id, slug, "eventPageSlug", title, city, "citySlug", venue, "venueSlug", "startsAt", "priceFrom"
      FROM city_candidates
      WHERE city_rank = 1
      ORDER BY "startsAt" NULLS LAST, city, "eventPageSlug"
      LIMIT 36
    `, eventId);
    const assigned = await prisma.$queryRawUnsafe<Array<{ assigned: boolean }>>(`
      SELECT EXISTS (
        SELECT 1 FROM "EventPageEvent" link
        JOIN "EventPage" page ON page.id = link."eventPageId"
        WHERE link."eventId" = $1 AND page."tourGroupId" IS NOT NULL
      ) AS assigned
    `, eventId);
    return {
      assigned: assigned[0]?.assigned === true,
      peers: result.map((peer) => ({
        id: peer.id,
        slug: peer.slug,
        eventPageSlug: peer.eventPageSlug,
        title: peer.title,
        city: peer.city,
        citySlug: peer.citySlug,
        venue: peer.venue,
        venueSlug: peer.venueSlug,
        startsAt: peer.startsAt,
        timeZone: resolveCityTimeZone(peer.city),
        priceFrom: peer.priceFrom,
      })),
    };
  } catch (error) {
    // Keep the public event read path compatible during rolling migration rollout.
    if ((error as { code?: string })?.code === 'P2021' || (error as { code?: string })?.code === '42P01') {
      return { assigned: false, peers: [] };
    }
    throw error;
  }
}

type StableEventPageRecord = {
  id: string;
  slug: string;
  title: string;
  summary: string | null;
  heroImageUrl: string | null;
  content: unknown;
  seoH1: string | null;
  seoTitle: string | null;
  seoDescription: string | null;
  status: string;
  isIndexable: boolean;
  publishedAt: Date | null;
  eventId: string;
  eventIds: string[];
  historicalAlias?: boolean;
};

async function loadStableEventPage(where: 'slug' | 'eventId', value: string): Promise<StableEventPageRecord | null> {
  try {
    const condition = where === 'slug' ? 'lower(page.slug) = lower($1)' : 'link."eventId" = $1';
    // Select the one linked row before touching the potentially large editorial JSON.
    const result = await prisma.$queryRawUnsafe<StableEventPageRecord[]>(`
      WITH selected_page AS MATERIALIZED (
        SELECT page.id, link."eventId"
        FROM "EventPage" page
        JOIN "EventPageEvent" link ON link."eventPageId" = page.id
        WHERE ${condition}
        ORDER BY link.position, link."createdAt"
        LIMIT 1
      )
      SELECT page.id, page.slug, page.title, page.summary, page."heroImageUrl",
        CASE
          WHEN jsonb_typeof(page.content::jsonb) = 'object' THEN page.content::jsonb - 'sourceArchive'
          ELSE page.content::jsonb
        END AS content,
        page."seoH1", page."seoTitle", page."seoDescription",
        page.status, page."isIndexable", page."publishedAt", selected_page."eventId",
        ARRAY(
          SELECT page_link."eventId" FROM "EventPageEvent" page_link
          WHERE page_link."eventPageId" = page.id
          ORDER BY page_link.position, page_link."createdAt", page_link."eventId"
        ) AS "eventIds"
      FROM selected_page
      JOIN "EventPage" page ON page.id = selected_page.id
    `, value);
    if (result[0]) return result[0];
    if (where !== 'slug') return null;

    const alias = await prisma.$queryRawUnsafe<Array<{ slug: string }>>(`
      SELECT target.slug
      FROM "EventPageRoute" route
      JOIN "EventPage" target ON target.id = route."eventPageId"
      WHERE lower(route.path) = lower($1)
        AND route.kind = 'HISTORICAL'
        AND route.source LIKE 'eventpage-merge:%'
        AND lower(target.slug) <> lower($2)
        AND EXISTS (SELECT 1 FROM "EventPageEvent" link WHERE link."eventPageId" = target.id)
      LIMIT 1
    `, `/events/${value}`, value);
    if (!alias[0]?.slug) return null;
    const target = await loadStableEventPage('slug', alias[0].slug);
    return target ? { ...target, historicalAlias: true } : null;
  } catch (error) {
    if ((error as { code?: string })?.code === 'P2021' || (error as { code?: string })?.code === '42P01') return null;
    throw error;
  }
}

export function clearPublicEventDtoCache(): void {
  eventDtoCache.clear();
}

/** Process-local diagnostics for EventPage build concurrency/queue/limits. */
export function getPublicEventDtoCacheStats(): PublicEventDtoCacheStats {
  return eventDtoCache.stats();
}

export async function buildPublicEventDto(
  eventSlugOrId: string,
  forceRefresh = false,
  paginationInput?: PublicEventPagination,
  options?: { signal?: AbortSignal },
): Promise<PublicEventPageDto | null> {
  const pagination = normalizePublicEventPagination(paginationInput);
  const key = `${publicSlug(eventSlugOrId) || eventSlugOrId}:${pagination.sessionsOffset}:${pagination.sessionsLimit}`;
  const result = await eventDtoCache.read(
    key,
    () => loadPublicEventDto(eventSlugOrId, true, undefined, pagination),
    forceRefresh,
    options?.signal ? { signal: options.signal } : {},
  );
  return result && !isPublicEventSchedulePage(result) ? result : null;
}

export async function buildPublicEventSchedulePage(
  eventSlugOrId: string,
  paginationInput?: PublicEventPagination,
  options?: { signal?: AbortSignal },
): Promise<PublicEventSchedulePage | null> {
  const pagination = normalizePublicEventPagination(paginationInput);
  const key = `schedule:${publicSlug(eventSlugOrId) || eventSlugOrId}:${pagination.sessionsOffset}:${pagination.sessionsLimit}`;
  const result = await eventDtoCache.read(
    key,
    () => loadPublicEventDto(eventSlugOrId, true, undefined, pagination, true),
    false,
    {
      ...(options?.signal ? { signal: options.signal } : {}),
      cacheResult: false,
    },
  );
  if (!result) return null;
  if (isPublicEventSchedulePage(result)) return result;
  return {
    scheduleVersion: 'v1',
    sessions: result.sessions,
    sessionsOffset: result.sessionsOffset ?? pagination.sessionsOffset,
    sessionsNextOffset: result.sessionsNextOffset ?? pagination.sessionsOffset + result.sessions.length,
    sessionsHasMore: result.sessionsHasMore === true,
    sessionsTotal: result.stats.sessions,
  };
}

async function loadPublicEventDto(
  eventSlugOrId: string,
  allowSoftRedirect?: boolean,
  inheritedSessionContext?: RequestedSessionContext | null,
  pagination?: PublicEventPagination,
  scheduleOnly?: false,
  inheritedSeoImportPending?: boolean,
): Promise<PublicEventPageDto | null>;
async function loadPublicEventDto(
  eventSlugOrId: string,
  allowSoftRedirect: boolean,
  inheritedSessionContext: RequestedSessionContext | null | undefined,
  pagination: PublicEventPagination,
  scheduleOnly: true,
): Promise<PublicEventPageDto | PublicEventSchedulePage | null>;
async function loadPublicEventDto(
  eventSlugOrId: string,
  allowSoftRedirect = true,
  inheritedSessionContext?: RequestedSessionContext | null,
  pagination: PublicEventPagination = { sessionsOffset: 0, sessionsLimit: PUBLIC_EVENT_SESSION_PAGE_SIZE },
  scheduleOnly = false,
  inheritedSeoImportPending?: boolean,
): Promise<PublicEventPageDto | PublicEventSchedulePage | null> {
  // PERF.E5: resolve by slug/id via Prisma - do NOT load full public catalog (~2600 rows).
  const requestedSlug = publicSlug(eventSlugOrId);
  const stablePageBySlug = await loadStableEventPage('slug', requestedSlug);
  // PERF.P1.A: published membership is read once and the requested Event
  // (page link position 0) is reused from it instead of a second full
  // eventInclude hydration for the same id.
  const slugStablePagePublished = stablePageBySlug?.status === 'READY' && stablePageBySlug.publishedAt != null;
  // Excluded provider check runs before any heavy Event hydration. The organizer
  // id is resolved in one bounded query; the exact venue/known-id fallback
  // covers historical rows that have no provider metadata. Never choose an
  // identity from a title alone.
  const exclusionQuery = createPrismaExclusionQuery(prisma);
  const excludedHpEventIds = new Set<string>();
  const addExcludedHpEventIds = async (eventIds: readonly string[]) => {
    const found = await loadExcludedHpEventIds(exclusionQuery, eventIds);
    for (const eventId of found) excludedHpEventIds.add(eventId);
    return found;
  };
  if (slugStablePagePublished && stablePageBySlug.eventIds.length) {
    await addExcludedHpEventIds(stablePageBySlug.eventIds);
    if (stablePageBySlug.eventIds.every((eventId) => excludedHpEventIds.has(eventId))) return null;
  }
  const slugStablePageEventIds = slugStablePagePublished
    ? stablePageBySlug.eventIds.filter((eventId) => !excludedHpEventIds.has(eventId))
    : [];
  const slugStablePageEvents = slugStablePageEventIds.length
    ? await prisma.event.findMany({
        where: { id: { in: slugStablePageEventIds }, status: { notIn: ['HIDDEN', 'DRAFT'] } },
        include: eventInclude,
      })
    : [];
  const reusedRequestedEvent = slugStablePagePublished
    ? slugStablePageEvents.find((event) => event.id === stablePageBySlug.eventId) || null
    : null;
  const requestedEventCandidate = reusedRequestedEvent || (stablePageBySlug
    ? await prisma.event.findUnique({ where: { id: stablePageBySlug.eventId }, include: eventInclude })
    : await resolveEvent(eventSlugOrId));
  if (!requestedEventCandidate) return null;
  await addExcludedHpEventIds([requestedEventCandidate.id]);
  let requestedEvent = requestedEventCandidate;
  if (excludedHpEventIds.has(requestedEvent.id)) {
    if (!stablePageBySlug) return null;
    // A published mixed page may keep another provider's active event; a page
    // with only excluded events disappears completely.
    const pageEventsById = new Map(slugStablePageEvents.map((event) => [event.id, event]));
    const allowedEventId = (stablePageBySlug.eventIds ?? []).find((eventId) =>
      !excludedHpEventIds.has(eventId) && pageEventsById.has(eventId),
    );
    const allowedEvent = allowedEventId ? pageEventsById.get(allowedEventId) || null : null;
    if (!allowedEvent) return null;
    requestedEvent = allowedEvent;
  }
  const seoImportPending = inheritedSeoImportPending ?? (!stablePageBySlug && requestedEvent.seoImportPending === true);
  const stablePage = stablePageBySlug || await loadStableEventPage('eventId', requestedEvent.id);
  const stablePagePublished = stablePage?.status === 'READY' && stablePage.publishedAt != null;
  if (stablePage && stablePage !== stablePageBySlug && stablePage.eventIds.length) {
    await addExcludedHpEventIds(stablePage.eventIds);
  }
  let stablePageEventIds = stablePagePublished
    ? stablePage.eventIds.filter((eventId) => !excludedHpEventIds.has(eventId))
    : [];
  let stablePageEvents = stablePage === stablePageBySlug
    ? slugStablePageEvents.filter((event) => !excludedHpEventIds.has(event.id))
    : stablePageEventIds.length
      ? (await prisma.event.findMany({
          where: { id: { in: stablePageEventIds }, status: { notIn: ['HIDDEN', 'DRAFT'] } },
          include: eventInclude,
        })).filter((event) => !excludedHpEventIds.has(event.id))
      : [];
  let mergeGroupMembers = await loadMergeGroupMembers([requestedEvent, ...stablePageEvents]);
  if (mergeGroupMembers.length) {
    await addExcludedHpEventIds(mergeGroupMembers.map((member) => member.id));
    mergeGroupMembers = mergeGroupMembers.filter((member) => !excludedHpEventIds.has(member.id));
  }
  // PERF.P1.A: TicketsCloud meta siblings already hydrated above are reused;
  // only ids missing from the loaded group sets are read from the database.
  const knownGroupEvents = new Map<string, EventRecord>([[requestedEvent.id, requestedEvent]]);
  for (const event of stablePageEvents) knownGroupEvents.set(event.id, event);
  for (const member of mergeGroupMembers) knownGroupEvents.set(member.id, member);
  let metaGroupMembers = await loadMetaGroupMembers(requestedEvent, knownGroupEvents, exclusionQuery);
  metaGroupMembers = metaGroupMembers.filter((member) => !excludedHpEventIds.has(member.id));
  // Fresh check after group loads: a concurrent sync can add an event or fix
  // organizer metadata while this build is running. Never leak it if it flips.
  const finalExcluded = await loadExcludedHpEventIds(exclusionQuery, [
    requestedEvent.id,
    ...stablePageEvents.map((event) => event.id),
    ...mergeGroupMembers.map((member) => member.id),
    ...metaGroupMembers.map((member) => member.id),
  ]);
  if (finalExcluded.has(requestedEvent.id)) return null;
  if (finalExcluded.size) {
    for (const eventId of finalExcluded) excludedHpEventIds.add(eventId);
    stablePageEvents = stablePageEvents.filter((event) => !excludedHpEventIds.has(event.id));
    mergeGroupMembers = mergeGroupMembers.filter((member) => !excludedHpEventIds.has(member.id));
    metaGroupMembers = metaGroupMembers.filter((member) => !excludedHpEventIds.has(member.id));
    stablePageEventIds = stablePagePublished
      ? stablePage.eventIds.filter((eventId) => !excludedHpEventIds.has(eventId))
      : [];
  }
  const requestedSessionContext = inheritedSessionContext === undefined
    ? mergeGroupMembers.length || metaGroupMembers.length
      ? await loadRequestedSessionContext(requestedEvent)
      : null
    : inheritedSessionContext;
  const eventsById = new Map<string, EventRecord>([[requestedEvent.id, requestedEvent]]);
  const stablePageEventsById = new Map(stablePageEvents.map((event) => [event.id, event]));
  for (const eventId of stablePageEventIds) {
    const event = stablePageEventsById.get(eventId);
    if (event) eventsById.set(event.id, event);
  }
  for (const member of mergeGroupMembers) eventsById.set(member.id, member);
  for (const member of metaGroupMembers) eventsById.set(member.id, member);
  const mergedGroupEvents = [...eventsById.values()];
  const groupEventIds = [...eventsById.keys()];
  const purchaseProvider = pickGroupPurchaseProvider(undefined, mergedGroupEvents, requestedEvent);
  const providerFilteredEventIds = filterGroupEventIdsByPurchaseProvider(
    groupEventIds,
    eventsById,
    purchaseProvider,
    requestedEvent.id,
  );
  // Explicit EventPage membership is an editor-confirmed relationship, so include
  // those local product records even when their providers differ. Their own
  // sessions and offer URLs remain attached to the source Event.
  const purchaseGroupEventIds = [...new Set([
    ...providerFilteredEventIds,
    ...stablePageEventIds.filter((eventId) => eventsById.has(eventId)),
  ])];
  const offerScopeEventIds = [...new Set([
    ...purchaseGroupEventIds,
    ...mergeGroupMembers.map((member) => member.id),
    ...metaGroupMembers.map((member) => member.id),
  ])];
  const representative = eventsById.get(purchaseGroupEventIds[0] || '') || requestedEvent;
  // Tariff rows come from the opened product, its representative, explicit
  // editorial merge peers, and the first EventPage purchase option. EventPage
  // membership can contain hundreds of dated TC slots; their tariff set is
  // duplicated per slot, so one linked purchase option is enough to recover
  // the named categories without letting those duplicates crowd out results.
  const tariffOfferEventIds = resolveTicketTariffEventIds(
    requestedEvent.id,
    representative.id,
    mergeGroupMembers.map((member) => member.id),
    stablePageEventIds.slice(1, 2),
  );

  const now = new Date();
  // Prefer live sibling when the opened slug itself is STAND_BY/closed (meta TC children).
  if (
    allowSoftRedirect &&
    !stablePagePublished &&
    !isPublicSessionRowOnSale({ sourceStatus: requestedEvent.sourceStatus })
  ) {
    const nearestSibling =
      (await findNearestSaleableSiblingSlug(requestedEvent, metaGroupMembers, mergeGroupMembers)) ||
      (await findSaleableTitleTwinSlug(requestedEvent));
    if (nearestSibling && publicSlug(nearestSibling) !== requestedSlug) {
      return loadPublicEventDto(nearestSibling, false, requestedSessionContext, pagination, false, seoImportPending);
    }
  }
  const readFullSessionRows = () => prisma.eventSession.findMany({
      where: {
        eventId: { in: offerScopeEventIds },
        isActive: true,
        cancelledAt: null,
        OR: [
          { endsAt: { gte: now } },
          { startsAt: { gte: now } },
        ],
      },
      include: sessionInclude,
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    }).then((rows) =>
      rows.filter((session) => {
        if (!isPublicSessionRowOnSale(session)) return false;
        const event = eventsById.get(session.eventId) || requestedEvent;
        if (!isPublicSessionRowOnSale({ sourceStatus: event.sourceStatus })) return false;
        if (isStartedTicketcloudSlot(
          { kind: event.kind, sourceStatus: session.sourceStatus, startsAt: session.startsAt },
          purchaseProviderForEvent(event) || purchaseProvider,
          now,
        )) return false;
        return hasUpcomingOrOpenSchedule({
          kind: event.kind,
          sourceStatus: session.sourceStatus,
          startsAt: session.startsAt,
          endsAt: session.endsAt,
        });
      }),
    );
  const tryCertifiedSchedule = scheduleOnly && stablePagePublished && requestedEvent.kind !== 'OPEN_DATE';
  // Wait for both queries to settle before rejecting: an early reject must not
  // release the build concurrency slot while the sibling SQL is still running.
  const [fullSessionRows, offerRows] = await settleAllOrThrow([
    tryCertifiedSchedule ? null : readFullSessionRows(),
    prisma.eventOffer.findMany({
      where: {
        eventId: { in: tariffOfferEventIds },
        active: true,
        priceRub: { gte: MIN_DISPLAY_PRICE_RUB },
      },
      include: offerInclude,
      orderBy: [{ priceRub: 'asc' }, { id: 'asc' }],
      take: 64,
    }),
  ]);

  const offers = preferNamedTicketOffers(
    dedupePublicOffers(offerRows.map(mapOfferRecord)),
  ).slice(0, 32) as MappedOffer[];
  const primaryOffers = primaryOfferMap(offers);
  const representativeOffer = primaryOffers.get(representative.id) || offers[0] || null;
  const requestedIdentity = eventIdentity(requestedEvent);
  const representativeIdentity = eventIdentity(representative);
  const eventSourceCode = requestedIdentity.sourceCode || representativeOffer?.sourceCode || null;
  const representativeSourceCode = representativeIdentity.sourceCode || representativeOffer?.sourceCode || eventSourceCode;
  const eventPurchase = purchaseInfo({
    sourceCode: representativeSourceCode,
    offerSourceCode: representativeOffer?.sourceCode,
    offerWidgetUrl: representativeOffer?.widgetUrl,
    offerDeeplinkUrl: representativeOffer?.deeplinkUrl,
    externalId: representativeIdentity.externalId || requestedIdentity.externalId,
  });
  const eventPurchaseUrl = eventPurchase.url || buildProviderWidgetUrl({
    sourceCode: representativeSourceCode,
    externalId: representativeIdentity.externalId || requestedIdentity.externalId,
  });

  const mapPublicSession = (session: SessionRecord) => mapSession(
    session,
    eventsById.get(session.eventId) || requestedEvent,
    primaryOffers.get(session.eventId) || representativeOffer,
    eventPurchaseUrl,
    requestedEvent,
  );
  if (tryCertifiedSchedule) {
    const eligibleEventIds = offerScopeEventIds.filter((id) =>
      isPublicSessionRowOnSale({ sourceStatus: (eventsById.get(id) || requestedEvent).sourceStatus }),
    );
    const ticketCloudEventIds = eligibleEventIds.filter((id) => {
      const row = eventsById.get(id) || requestedEvent;
      return row.kind !== 'OPEN_DATE' && (purchaseProviderForEvent(row) || purchaseProvider) === 'TICKETSCLOUD';
    });
    const certified = await readCertifiedScheduleRows(eligibleEventIds, ticketCloudEventIds, now, pagination);
    if (certified) {
      const sessions = certified.rows.map(mapPublicSession);
      const sessionsNextOffset = pagination.sessionsOffset + sessions.length;
      return {
        scheduleVersion: 'v1', sessions, sessionsOffset: pagination.sessionsOffset,
        sessionsNextOffset, sessionsHasMore: sessionsNextOffset < certified.total,
        sessionsTotal: certified.total,
      };
    }
  }
  const sessionRows = fullSessionRows ?? await readFullSessionRows();
  const publicSessions = sessionRows.map(mapPublicSession);
  const widgetOnlySessions = buildWidgetOnlySessions(
    publicSessions,
    requestedEvent,
    eventSourceCode,
    eventPurchase,
    eventPurchaseUrl,
    undefined,
  );
  const allSessions = dedupePublicEventSessionsByStartsAt(
    publicSessions.length ? publicSessions : widgetOnlySessions,
  );
  const { sessions, ...sessionPagination } = paginatePublicEventSessions(allSessions, pagination);
  const sessionHistory = allSessions.length ? null : await prisma.eventSession.aggregate({
    where: { eventId: { in: groupEventIds }, cancelledAt: null },
    _max: { startsAt: true, endsAt: true },
  });
  const historyDates = [sessionHistory?._max.startsAt, sessionHistory?._max.endsAt]
    .filter((value): value is Date => value instanceof Date && Number.isFinite(value.getTime()));
  const lastSessionAt = historyDates.length
    ? historyDates.reduce((latest, value) => value > latest ? value : latest)
    : null;
  const availability = resolvePublicEventAvailability(allSessions.length > 0, lastSessionAt);
  const hasEndedFallback = allSessions.length === 0 && lastSessionAt != null;
  const primaryPurchase = pickPrimarySessionPurchase(allSessions, eventPurchaseUrl, requestedIdentity.externalId);
  const tags = orderedEventTags(requestedEvent);
  const subcategories = pickCatalogSubcategories({
    category: requestedEvent.category?.title || null,
    subcategories: eventSubcategories(requestedEvent),
    tags,
    title: requestedEvent.override?.title || requestedEvent.title,
    venue: requestedEvent.venue?.title || null,
  });
  const destination = eventDestination(requestedEvent);
  const priceFrom = displayPriceFrom(
    requestedEvent.priceFromRub,
    ...allSessions.map((session) => session.priceFrom),
    ...offers.map((offer) => offer.priceRub),
  );
  const title = formatPublicEventTitle(requestedEvent.override?.title || requestedEvent.title);
  const landingSlugs = matchingLandingSlugs({
    title,
    category: requestedEvent.category?.title || null,
    sourceCategory: requestedEvent.category?.title || null,
    tags,
    subcategories,
    venue: requestedEvent.venue?.title || null,
    city: requestedEvent.primaryCity?.title || null,
    destination: destination.name,
    startsAt: allSessions[0]?.startsAt || null,
    upcomingSlots: allSessions,
  });
  const eventTimeZone = resolveCityTimeZone(requestedEvent.primaryCity?.title, destination.name);
  const freeAdmissionConfirmed = requestedEvent.priceFromRub === 0 ||
    allSessions.some((session) => session.priceFrom === 0) ||
    offers.some((offer) => offer.priceRub === 0);
  const weekendSessionConfirmed = allSessions.some((session) => isLocalWeekend(session.startsAt, eventTimeZone));
  const taxonomy = resolveEventTaxonomy({
    title,
    category: requestedEvent.category?.title,
    categorySlug: requestedEvent.category?.slug,
    editorialSubcategorySlug: requestedEvent.primarySubcategory?.slug,
    editorialSubcategoryTitle: requestedEvent.primarySubcategory?.title,
    sourceSubcategories: subcategories,
    tags,
    venue: requestedEvent.venue?.title,
    venuePlaceType: requestedEvent.venue?.placeType,
    venuePlaceSubtype: requestedEvent.venue?.placeSubtype,
    ageLimit: requestedEvent.ageLimit,
    priceFrom,
    freeAdmissionConfirmed,
    weekendSessionConfirmed,
    landingSlugs,
    startsAt: allSessions[0]?.startsAt || null,
    upcomingSlots: allSessions,
    timeZone: eventTimeZone,
  });
  const catalogLists = catalogListsWithTitles(resolveCatalogLists({
    title,
    sourceSubcategories: subcategories,
    tags,
    venue: requestedEvent.venue?.title,
    venuePlaceType: requestedEvent.venue?.placeType,
    venuePlaceSubtype: requestedEvent.venue?.placeSubtype,
    ageLimit: requestedEvent.ageLimit,
    priceFrom,
    freeAdmissionConfirmed,
    weekendSessionConfirmed,
    startsAt: allSessions[0]?.startsAt || null,
    upcomingSlots: allSessions,
    timeZone: eventTimeZone,
  }));
  const event: PublicEventDto = {
    id: representative.id,
    slug: publicSlug(representative.slug),
    sourceSlug: representative.slug,
    sourceCode: eventSourceCode,
    externalId: primaryPurchase.externalId,
    widgetProvider: providerForSource(eventSourceCode),
    widgetPayload: buildProviderWidgetPayload({
      sourceCode: eventSourceCode,
      externalId: primaryPurchase.externalId,
    }),
    title,
    description: cleanImportedDescription(requestedEvent.override?.description || requestedEvent.description),
    imageUrl:
      resolveEditorialEventGroupImage(requestedEvent.override?.mergeGroupKey) ||
      resolveEditorialEventImage(requestedEvent.id, requestedEvent.slug, null) ||
      pickFirstUsableEventImageUrl(
        requestedEvent.override?.imageUrl,
        requestedEvent.imageUrl,
        requestedEvent.venue?.heroImageUrl,
        requestedEvent.primaryCity?.heroImageUrl,
      ),
    category: requestedEvent.category?.title || 'События',
    catalogCategory: taxonomy.category,
    catalogSubcategory: taxonomy.subcategory,
    catalogLists,
    tagLabels: normalizeCatalogTagLabels(tags),
    tags,
    subcategories,
    city: requestedEvent.primaryCity?.title || 'Не указан',
    cityId: requestedEvent.primaryCity?.id || null,
    citySlug: destination.slug,
    sourceCitySlug: requestedEvent.primaryCity?.slug || null,
    destination: destination.name,
    destinationType: destination.type,
    timeZone: eventTimeZone,
    venueId: requestedEvent.venue?.id || null,
    venueSlug: requestedEvent.venue?.slug || null,
    venuePageIndexable: requestedEvent.venue?.pageStatus === 'PUBLISHED' && requestedEvent.venue?.isIndexable === true,
    venue: requestedEvent.venue?.editorialTitle || requestedEvent.venue?.title || 'Не указано',
    venueAddress: requestedEvent.venue?.address || null,
    venueKind: requestedEvent.venue?.kind || 'OTHER',
    venueLatitude:
      requestedEvent.venue?.latitude == null || !Number.isFinite(requestedEvent.venue.latitude)
        ? null
        : Number(requestedEvent.venue.latitude),
    venueLongitude:
      requestedEvent.venue?.longitude == null || !Number.isFinite(requestedEvent.venue.longitude)
        ? null
        : Number(requestedEvent.venue.longitude),
    venueMetroStation: (() => {
      const text = String(requestedEvent.venue?.metroStation ?? '').trim();
      return text || null;
    })(),
    venueWayToFind: (() => {
      const text = String(requestedEvent.venue?.wayToFind ?? '').trim();
      return text || null;
    })(),
    venueParkingInfo: (() => {
      const text = String(requestedEvent.venue?.parkingInfo ?? '').trim();
      return text || null;
    })(),
    ageLimit: requestedEvent.ageLimit,
    priceFrom,
    vacant: requestedEvent.ticketsVacant,
    eventType: requestedEvent.kind.toLowerCase(),
    landingSlugs,
    groupKey: eventGroupKey(requestedEvent, requestedIdentity),
    groupEventIds: [...new Set([
      ...groupEventIds,
      ...metaGroupMembers.map((member) => member.id),
    ])],
    sessionCount: allSessions.length,
    purchaseUrl: primaryPurchase.purchaseUrl,
    widgetUrl: representativeOffer?.widgetUrl || primaryPurchase.purchaseUrl,
    deeplinkUrl: representativeOffer?.deeplinkUrl || null,
    purchaseReady: eventPurchase.ready || Boolean(primaryPurchase.purchaseUrl),
    purchaseMode: eventPurchase.mode,
    purchaseProvider: eventPurchase.provider,
    purchaseUrlSource: primaryPurchase.urlSource || eventPurchase.urlSource,
    seoH1: requestedEvent.override?.seoH1 || requestedEvent.seoH1 || title,
    seoTitle: requestedEvent.override?.seoTitle || requestedEvent.seoTitle || (() => {
      const nearest = allSessions[0];
      const dateBit = [nearest?.dateLabel, nearest?.timeLabel].filter(Boolean).join(', ');
      const core = dateBit && !String(title).includes(String(nearest?.dateLabel || ''))
        ? `${title} (${dateBit})`
        : title;
      return `${core}: билеты и расписание | Дайбилет`;
    })(),
    seoDescription: cleanImportedDescription(requestedEvent.override?.seoDescription || requestedEvent.seoDescription) ||
      `Расписание, цены и билеты на ${title}. Покупка через виджет билетной системы.`,
    canonicalPath: requestedEvent.override?.canonicalPath || requestedEvent.canonicalPath || `/events/${publicSlug(representative.slug)}`,
    isIndexable: requestedEvent.override?.isIndexable ?? requestedEvent.isIndexable,
  };
  if (hasEndedFallback) {
    event.priceFrom = null;
    event.vacant = null;
    event.purchaseUrl = null;
    event.widgetUrl = null;
    event.deeplinkUrl = null;
    event.purchaseReady = false;
    event.purchaseMode = 'unavailable';
    event.purchaseProvider = null;
  }
  const publicOffers = hasEndedFallback ? [] : offers;
  const pdp = await attachReadyEventPdp(requestedEvent.id);
  const [ratingSummary, reviews] = await loadPublicEventReviews(groupEventIds);
  const pdpSections = pdp?.content.sections || [];
  const program = pdpSections
    .filter((section) => section.kind === 'program')
    .flatMap((section) => (section.items || []).map((item) => ({
      timeLabel: item.timeLabel || item.meta || '',
      title: item.title,
      ...(item.description ? { description: item.description } : {}),
    })).filter((item) => item.timeLabel));
  const faq = pdpSections
    .filter((section) => section.kind === 'faq')
    .flatMap((section) => (section.items || []).map((item) => ({
      q: item.title,
      a: item.description || item.meta || '',
    })).filter((item) => item.q && item.a));
  const ticketPrices = hasEndedFallback ? [] : buildTicketPrices(publicOffers, allSessions, event);
  const purchaseOptionEvents = stablePagePublished && stablePageEvents.length > 1
    ? stablePageEvents
    : mergedGroupEvents;
  const purchaseOptions = await buildMergedPurchaseOptions(
    purchaseOptionEvents,
    publicOffers,
    requestedEvent,
    eventPurchaseUrl,
  );
  let related = await loadRelatedSessionsFromDb(requestedEvent, groupEventIds, 12);
  if (related.length) {
    const relatedExcludedHp = await loadExcludedHpEventIds(
      exclusionQuery,
      related.map((session) => String(session.id || '')),
    );
    if (relatedExcludedHp.size) {
      related = related.filter((session) => !relatedExcludedHp.has(String(session.id || '')));
    }
  }
  const explicitTourRaw = await loadPublishedTourPeers(requestedEvent.id);
  let explicitTour = explicitTourRaw;
  if (explicitTourRaw.peers.length) {
    const peerExcludedHp = await loadExcludedHpEventIds(
      exclusionQuery,
      explicitTourRaw.peers.map((peer) => peer.id),
    );
    if (peerExcludedHp.size) {
      explicitTour = {
        ...explicitTourRaw,
        peers: explicitTourRaw.peers.filter((peer) => !peerExcludedHp.has(peer.id)),
      };
    }
  }
  const inferredPeerCandidates = mergedGroupEvents.filter((peer) =>
    peer.id !== requestedEvent.id && peer.primaryCityId && peer.primaryCityId !== requestedEvent.primaryCityId,
  );
  const inferredPageSlugs = explicitTour.assigned
    ? new Map<string, string>()
    : await loadIndexableEventPageSlugs(inferredPeerCandidates.map((peer) => peer.id));
  const inferredPeers: PublicTourPeer[] = explicitTour.assigned ? [] : inferredPeerCandidates
    .flatMap((peer) => {
      const eventPageSlug = inferredPageSlugs.get(peer.id);
      const nextSession = sessionRows
        .filter((session) => session.eventId === peer.id && session.startsAt && session.startsAt.getTime() >= Date.now() - 15 * 60_000)
        .sort((a, b) => (a.startsAt?.getTime() || 0) - (b.startsAt?.getTime() || 0))[0];
      const cityId = peer.primaryCityId || '';
      if (!eventPageSlug || !nextSession || !peer.primaryCity?.title || !cityId) return [];
      return [{
        id: peer.id,
        slug: publicSlug(peer.slug),
        eventPageSlug,
        title: formatPublicEventTitle(peer.override?.title || peer.title),
        city: peer.primaryCity.title,
        citySlug: peer.primaryCity.slug || '',
        venue: peer.venue?.editorialTitle || peer.venue?.title || '',
        venueSlug: peer.venue?.slug || '',
        startsAt: nextSession.startsAt?.toISOString() || null,
        timeZone: resolveCityTimeZone(peer.primaryCity.title),
        priceFrom: peer.priceFromRub || null,
      }];
    })
    .sort((a, b) => String(a.startsAt || '').localeCompare(String(b.startsAt || ''), 'en') || a.city.localeCompare(b.city, 'ru'))
    .filter((peer, index, peers) => peers.findIndex((candidate) => candidate.citySlug === peer.citySlug) === index)
    .slice(0, 30);
  const priceValues = [event.priceFrom, ...allSessions.map((session) => session.priceFrom)]
    .filter((value): value is number => Number.isFinite(value) && Number(value) >= MIN_DISPLAY_PRICE_RUB);
  const vacantValues = allSessions.map((session) => session.vacant)
    .filter((value): value is number => Number.isFinite(value));

  const scheduleSource = sessionRows[0] || allSessions[0];
  const scheduleSourceStatus = scheduleSource && 'sourceStatus' in scheduleSource
    ? scheduleSource.sourceStatus
    : requestedEvent.sourceStatus;
  if (!stablePagePublished && !hasEndedFallback && !isSaleableEventForPublic({
    kind: requestedEvent.kind,
    sourceStatus: scheduleSourceStatus,
    startsAt: scheduleSource && 'startsAt' in scheduleSource ? scheduleSource.startsAt : null,
    endsAt: sessionRows[0]?.endsAt || allSessions.find((session) => session.endsAt)?.endsAt || null,
    purchaseReady: event.purchaseReady,
    priceFrom: event.priceFrom,
  })) {
    if (allowSoftRedirect) {
      const nearestSibling =
        (await findNearestSaleableSiblingSlug(requestedEvent, metaGroupMembers, mergeGroupMembers)) ||
        (await findSaleableTitleTwinSlug(requestedEvent));
      if (nearestSibling && publicSlug(nearestSibling) !== requestedSlug) {
        return loadPublicEventDto(nearestSibling, false, requestedSessionContext, pagination, false, seoImportPending);
      }
    }
    return null;
  }

  let publishedEventPageAliasSlug = !stablePage && (
    requestedEvent.override?.mergeGroupKey || requestedEvent.sourceLinks.some((link) => link.metaExternalId)
  ) ? (await resolveEventPageSlugsForEventIds([requestedEvent.id], {
    query: async (query, params) => ({
      rows: await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(query, ...params),
    }),
  }, { publishedOnly: true })).get(requestedEvent.id) : undefined;
  if (publishedEventPageAliasSlug) {
    const aliasPages = await prisma.$queryRawUnsafe<Array<{ slug: string; eventIds: string[] }>>(
      `SELECT page.slug,
              ARRAY(
                SELECT link."eventId" FROM "EventPageEvent" link
                WHERE link."eventPageId" = page.id
                ORDER BY link.position, link."createdAt"
              ) AS "eventIds"
         FROM "EventPage" page
        WHERE page.slug = $1
        LIMIT 1`,
      publishedEventPageAliasSlug,
    );
    const excludedAliasPages = await loadExcludedHpEventPageSlugs(
      exclusionQuery,
      aliasPages.map((page) => ({ slug: page.slug, eventIds: page.eventIds })),
    );
    if (excludedAliasPages.has(publishedEventPageAliasSlug)) publishedEventPageAliasSlug = undefined;
  }

  return {
    generatedAt: new Date().toISOString(),
    event,
    ...(seoImportPending ? { seoImportPending: true as const } : {}),
    ...(publishedEventPageAliasSlug ? { publishedEventPageAliasSlug } : {}),
    rating: ratingSummary,
    reviews,
    ...(program.length ? { program } : {}),
    ...(faq.length ? { faq } : {}),
    availability,
    ...(stablePage ? {
      eventPageRoute: {
        slug: stablePage.slug,
        status: stablePage.status,
        published: stablePage.status === 'READY' && stablePage.publishedAt != null,
        isIndexable: stablePage.status === 'READY' && stablePage.publishedAt != null && stablePage.isIndexable,
        heroImageUrl: stablePage.heroImageUrl,
        historicalAlias: stablePage.historicalAlias === true,
        availability,
      },
      eventPage: stablePage.status === 'READY' && stablePage.publishedAt != null ? {
        slug: stablePage.slug,
        title: stablePage.title,
        summary: stablePage.summary,
        heroImageUrl: stablePage.heroImageUrl,
        content: stablePage.content as NonNullable<PublicEventPageDto['eventPage']>['content'],
        seoH1: stablePage.seoH1,
        seoTitle: stablePage.seoTitle,
        seoDescription: stablePage.seoDescription,
      } : null,
    } : { eventPageRoute: null, eventPage: null }),
    pdp,
    ...(requestedSessionContext && allSessions.some((session) => session.eventId !== requestedEvent.id)
      ? { requestedSessionContext }
      : {}),
    sessions,
    ...sessionPagination,
    offers: publicOffers.map(({ eventId: _eventId, sortOrder: _sortOrder, sourceTicketId: _sourceTicketId, payload: _payload, ...offer }) => offer),
    ticketPrices,
    ...(!hasEndedFallback && purchaseOptions.length >= 2 ? { purchaseOptions } : {}),
    // Explicit manual tour grouping wins; inferred source groups remain fallback only.
    peerEvents: explicitTour.assigned ? explicitTour.peers : inferredPeers,
    related,
    landings: landingSlugs.map(findLandingRule).filter(isDefined).map((rule) => ({
      slug: rule.slug,
      title: rule.title,
      subtitle: rule.subtitle,
      chips: rule.chips,
    })),
    stats: {
      sessions: allSessions.length,
      priceFrom: priceValues.length ? Math.min(...priceValues) : null,
      vacant: vacantValues.length ? vacantValues.reduce((sum, value) => sum + value, 0) : null,
    },
  };
}

// The SQL certificate avoids reimplementing provider purchase or duplicate winner rules.
// Hydrate only page IDs using the original Prisma include, in the same database snapshot.
async function readCertifiedScheduleRows(
  eventIds: string[],
  ticketCloudEventIds: string[],
  now: Date,
  pagination: PublicEventPagination,
): Promise<{ total: number; rows: SessionRecord[] } | null> {
  if (eventIds.length === 0 || eventIds.length > 3000) return null;
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
      await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '1200ms'");
      const [result] = await tx.$queryRawUnsafe<Array<{ state: string; total: number | null; ids: string[] }>>(
        CERTIFIED_PUBLIC_EVENT_SCHEDULE_SQL,
        JSON.stringify(eventIds), JSON.stringify(ticketCloudEventIds), JSON.stringify(PUBLIC_SALES_BLOCKED_STATUSES),
        now.toISOString(), pagination.sessionsLimit, BigInt(pagination.sessionsOffset),
      );
      if (result?.state !== 'ok' || result.total == null || !Array.isArray(result.ids) ||
          result.ids.length !== Math.max(0, Math.min(pagination.sessionsLimit, result.total - pagination.sessionsOffset))) {
        return null;
      }
      const pageRows = result.ids.length ? await tx.eventSession.findMany({
        where: { id: { in: result.ids } },
        include: sessionInclude,
      }) : [];
      if (pageRows.length !== result.ids.length || Date.now() - now.getTime() > 15_000) return null;
      const byId = new Map(pageRows.map((row) => [row.id, row]));
      return { total: result.total, rows: result.ids.map((id) => byId.get(id)!) };
    }, { isolationLevel: 'RepeatableRead', maxWait: 300, timeout: 1800 });
  } catch {
    // A transient read failure must not turn a valid schedule into an empty one.
    return null;
  }
}

async function loadRequestedSessionContext(event: EventRecord): Promise<RequestedSessionContext | null> {
  const sessions = await prisma.eventSession.findMany({
    where: {
      eventId: event.id,
      isActive: true,
      cancelledAt: null,
      startsAt: { not: null },
    },
    select: { startsAt: true, endsAt: true },
    orderBy: { startsAt: 'asc' },
    take: 2,
  });
  if (sessions.length !== 1 || !sessions[0]?.startsAt) return null;

  const destination = eventDestination(event);
  const timeZone = resolveCityTimeZone(event.primaryCity?.title, destination.name);
  return {
    startsAt: normalizeStartsAt(sessions[0].startsAt) || sessions[0].startsAt.toISOString(),
    endsAt: normalizeStartsAt(sessions[0].endsAt),
    dateLabel: formatDate(sessions[0].startsAt, timeZone),
    timeLabel: formatTime(sessions[0].startsAt, timeZone),
    cityName: event.primaryCity?.title || destination.name,
    citySlug: destination.slug,
  };
}

async function attachReadyEventPdp(eventId: string): Promise<PublicPdpDocumentDto | null> {
  try {
    const document = await prisma.pdpDocument.findUnique({
      where: { eventId },
      select: { variant: true, status: true, content: true },
    });
    if (!document || document.status !== 'READY') return null;
    return { variant: document.variant, content: document.content as PublicPdpDocumentDto['content'] };
  } catch (error) {
    console.warn('[public-event-pdp] optional document lookup failed', error);
    return null;
  }
}

async function loadPublicEventReviews(
  eventIds: string[],
): Promise<[
  { value: number; count: number } | null,
  NonNullable<PublicEventPageDto['reviews']>,
]> {
  const ids = [...new Set(eventIds.filter(Boolean))];
  if (!ids.length) return [null, []];
  const where = { eventId: { in: ids }, status: 'APPROVED' as const };
  // Same reason as in the main loader: do not let an early reject free the
  // build slot while the sibling review query is still running.
  const [aggregate, rows] = await settleAllOrThrow([
    prisma.review.aggregate({ where, _avg: { rating: true }, _count: { _all: true } }),
    prisma.review.findMany({
      where,
      orderBy: [{ isVerified: 'desc' }, { createdAt: 'desc' }],
      take: 8,
      select: { id: true, authorName: true, rating: true, text: true, createdAt: true, publishedAt: true },
    }),
  ]);
  const count = aggregate._count._all;
  const average = aggregate._avg.rating || 0;
  const rating = count >= 10 && average > 0
    ? { value: Math.round(average * 10) / 10, count }
    : null;
  return [rating, rows.map((row) => ({
    id: row.id,
    authorName: formatReviewDisplayName(row.authorName),
    rating: row.rating,
    text: row.text,
    createdAt: (row.publishedAt || row.createdAt).toISOString(),
  }))];
}

async function resolveEvent(eventSlugOrId: string): Promise<EventRecord | null> {
  const direct = await prisma.event.findFirst({
    where: { OR: [{ id: eventSlugOrId }, { slug: eventSlugOrId }] },
    include: eventInclude,
  });
  if (direct) return direct;

  const requestedSlug = publicSlug(eventSlugOrId);
  if (requestedSlug && requestedSlug !== eventSlugOrId) {
    const byPublicSlug = await prisma.event.findFirst({
      where: { slug: requestedSlug },
      include: eventInclude,
    });
    if (byPublicSlug) return byPublicSlug;
  }

  const tcPrefixMatch = eventSlugOrId.match(/^tc-([a-f0-9]{24})-/i);
  if (tcPrefixMatch?.[1]) {
    const tcId = tcPrefixMatch[1];
    const tcEvent = await prisma.event.findFirst({
      where: { OR: [{ id: tcId }, { id: `evt_${tcId}` }] },
      include: eventInclude,
    });
    if (tcEvent) return tcEvent;
  }

  const suffix = eventSlugOrId.match(/(?:^|-)([a-f0-9]{20,})$/i)?.[1];
  if (suffix) {
    const suffixEvent = await prisma.event.findFirst({
      where: { OR: [{ id: suffix }, { id: `evt_${suffix}` }, { slug: suffix }, { slug: `evt_${suffix}` }] },
      include: eventInclude,
    });
    if (suffixEvent) return suffixEvent;
  }

  // PERF.E5 fallback: DB slug is often Cyrillic/source while public URLs use transliterated slug.
  // Scanning only the latest 20k rows misses stale catalog rows (34k+ events on prod).
  if (requestedSlug) {
    const byCanonical = await prisma.event.findFirst({
      where: {
        OR: [
          { canonicalPath: `/events/${requestedSlug}` },
          { override: { is: { canonicalPath: `/events/${requestedSlug}` } } },
        ],
      },
      include: eventInclude,
    });
    if (byCanonical) return byCanonical;
  }

  const trailingToken = extractEventTrailingLookupToken(eventSlugOrId);
  if (trailingToken) {
    const byTepId = await prisma.event.findFirst({
      where: { id: buildTepEventIdFromTrailingToken(trailingToken) },
      include: eventInclude,
    });
    if (byTepId && publicSlug(byTepId.slug) === requestedSlug) return byTepId;

    const suffixCandidates = await prisma.event.findMany({
      where: { slug: { endsWith: `-${trailingToken}` } },
      select: { id: true, slug: true },
      take: 32,
    });
    const matched = suffixCandidates.find((candidate) => publicSlug(candidate.slug) === requestedSlug);
    if (matched) {
      return prisma.event.findUnique({ where: { id: matched.id }, include: eventInclude });
    }
  }

  // Teplohod slugs may end with a truncated word instead of a numeric ID.
  // Only ~260 TEP rows need transliteration; cache this bounded lookup instead
  // of scanning 20k recent events for every unresolved public URL.
  if (requestedSlug) {
    const tepId = await resolveTepPublicSlugId(requestedSlug);
    if (tepId) return prisma.event.findUnique({ where: { id: tepId }, include: eventInclude });
  }

  const candidates = await prisma.event.findMany({
    select: { id: true, slug: true },
    orderBy: { updatedAt: 'desc' },
    take: 20000,
  });
  const match = candidates.find((candidate) => publicSlug(candidate.slug) === requestedSlug);
  return match ? prisma.event.findUnique({ where: { id: match.id }, include: eventInclude }) : null;
}

let tepPublicSlugCache: { expiresAt: number; ids: Map<string, string> } | null = null;

export function mapTepPublicSlugIds(rows: Array<{ id: string; slug: string }>): Map<string, string> {
  const ids = new Map<string, string>();
  for (const row of rows) {
    const slug = publicSlug(row.slug);
    if (slug) ids.set(slug, row.id);
  }
  return ids;
}

async function resolveTepPublicSlugId(requestedSlug: string): Promise<string | null> {
  if (!tepPublicSlugCache || tepPublicSlugCache.expiresAt <= Date.now()) {
    const rows = await prisma.event.findMany({
      where: { id: { startsWith: 'evt_tep_' } },
      select: { id: true, slug: true },
    });
    tepPublicSlugCache = {
      expiresAt: Date.now() + 5 * 60 * 1000,
      ids: mapTepPublicSlugIds(rows),
    };
  }
  return tepPublicSlugCache.ids.get(requestedSlug) || null;
}

function mapSession(
  session: SessionRecord,
  event: EventRecord,
  offer: MappedOffer | null,
  eventPurchaseUrl: string | null,
  requestedEvent: EventRecord,
): PublicEventSession {
  const sessionLink = session.providerLinks[0];
  const identity = eventIdentity(event);
  const sourceCode = sessionLink?.source.code || offer?.sourceCode || identity.sourceCode;
  const externalId = resolveSessionPurchaseExternalId({
    sourceCode,
    providerSessionId: sessionLink?.externalId || session.externalId,
    providerEventId: sessionLink?.externalParentId || identity.externalId,
    fallbackEventId: identity.externalId,
  });
  const purchase = purchaseInfo({
    sourceCode,
    offerSourceCode: offer?.sourceCode,
    offerWidgetUrl: offer?.widgetUrl,
    offerDeeplinkUrl: offer?.deeplinkUrl,
    externalId,
  });
  // TC meta-group siblings often inherit the representative offer widgetUrl (same event=).
  // Rebuild from this session's externalId so each slot opens its own TicketsCloud event.
  const rebuiltPurchaseUrl = buildProviderWidgetUrl({
    sourceCode,
    offerSourceCode: offer?.sourceCode,
    externalId,
  });
  const resolvedPurchaseUrl =
    (providerForSource(sourceCode) === 'TICKETSCLOUD' && rebuiltPurchaseUrl) ||
    purchase.url ||
    eventPurchaseUrl;
  const openDate = requestedEvent.kind === 'OPEN_DATE' || session.sourceStatus?.toLowerCase() === 'open_date';
  const wideLifetime = isWideLifetimeSession(session.startsAt, session.endsAt);
  const startsAt = openDate || wideLifetime ? null : normalizeStartsAt(session.startsAt);
  // Display = local wall-clock of the event city/region (same as TC/TEP widget), not browser TZ / forced MSK.
  const destination = eventDestination(event);
  const timeZone = resolveCityTimeZone(
    event.primaryCity?.title || requestedEvent.primaryCity?.title,
    destination.name,
  );
  return {
    id: session.id,
    eventId: session.eventId,
    venueTitle: event.venue?.editorialTitle || event.venue?.title || null,
    venueAddress: event.venue?.address || null,
    startsAt,
    endsAt: normalizeStartsAt(session.endsAt),
    dateLabel: openDate ? 'Открытая дата' : wideLifetime ? 'Даты в виджете' : formatDate(session.startsAt, timeZone),
    timeLabel: openDate ? 'В виджете' : wideLifetime ? 'При покупке' : formatTime(session.startsAt, timeZone),
    timeBucket: openDate || wideLifetime ? 'day' : timeBucket(session.startsAt, timeZone),
    timeZone,
    sourceStatus: session.sourceStatus,
    priceFrom: displayPriceFrom(session.priceFromRub, offer?.priceRub),
    vacant: session.ticketsVacant,
    purchaseUrl: resolvedPurchaseUrl,
    purchaseReady: purchase.ready || Boolean(resolvedPurchaseUrl),
    purchaseUrlSource: purchase.urlSource,
  };
}

function buildWidgetOnlySessions(
  sessions: PublicEventSession[],
  event: EventRecord,
  _sourceCode: string | null,
  purchase: ReturnType<typeof purchaseInfo>,
  purchaseUrl: string | null,
  _catalogSession?: PublicSessionDto,
): PublicEventSession[] {
  if (!shouldSynthesizeWidgetOnlySession({
    sessionsLength: sessions.length,
    kind: event.kind,
    sourceStatus: event.sourceStatus,
    purchaseReady: purchase.ready,
  })) {
    return [];
  }
  return [{
    id: `widget_tep_${event.id}`,
    eventId: event.id,
    startsAt: null,
    endsAt: null,
    dateLabel: 'В виджете',
    timeLabel: 'Выберите время',
    timeBucket: 'day',
    sourceStatus: 'widget',
    priceFrom: displayPriceFrom(event.priceFromRub),
    vacant: event.ticketsVacant,
    purchaseUrl,
    purchaseReady: true,
    purchaseUrlSource: purchase.urlSource,
  }];
}

function eventIdentity(event: EventRecord): EventIdentity {
  const providerLink = event.providerLinks[0];
  if (providerLink) {
    return {
      sourceCode: providerLink.source.code,
      sourceName: providerLink.source.name,
      externalId: providerLink.externalId,
      sourceUrl: providerLink.sourceUrl,
    };
  }
  const sourceLink = event.sourceLinks[0];
  return {
    sourceCode: sourceLink?.source.code || null,
    sourceName: sourceLink?.source.name || null,
    externalId: sourceLink?.externalId || null,
    sourceUrl: sourceLink?.sourceUrl || null,
  };
}

function mapOfferRecord(offer: OfferRecord): MappedOffer {
  const sourceLink = offer.providerLinks[0];
  return {
    id: offer.id,
    eventId: offer.eventId,
    sourceCode: offer.sourceCode,
    title: offer.title || 'Ticketscloud widget',
    priceRub: offer.priceRub,
    oldPriceRub: offer.oldPriceRub ?? null,
    widgetUrl: offer.widgetUrl,
    deeplinkUrl: offer.deeplinkUrl,
    active: offer.active,
    sortOrder: offerSortOrder(offer.payload),
    sourceTicketId: sourceLink?.externalId || null,
    payload: offer.payload,
  };
}

function primaryOfferMap(offers: MappedOffer[]): Map<string, MappedOffer> {
  const result = new Map<string, MappedOffer>();
  for (const offer of offers) {
    if (!result.has(offer.eventId)) result.set(offer.eventId, offer);
  }
  return result;
}

export function resolveTicketTariffEventIds(
  requestedEventId: string,
  representativeEventId: string,
  mergePeerEventIds: string[] = [],
  stablePagePurchaseOptionEventIds: string[] = [],
): string[] {
  return [...new Set([
    requestedEventId,
    representativeEventId,
    ...mergePeerEventIds,
    ...stablePagePurchaseOptionEventIds,
  ].filter(Boolean))];
}

function purchaseProviderForEvent(event: EventRecord): PurchaseProvider | null {
  return providerForSource(eventIdentity(event).sourceCode);
}

function pickGroupPurchaseProvider(
  catalogSession: PublicSessionDto | undefined,
  groupEvents: EventRecord[],
  requestedEvent: EventRecord,
): PurchaseProvider | null {
  const fromCatalog = providerForSource(
    catalogSession?.purchaseProvider || catalogSession?.offerSourceCode,
  );
  if (fromCatalog) return fromCatalog;

  const requestedProvider = purchaseProviderForEvent(requestedEvent);
  if (requestedProvider) return requestedProvider;

  for (const event of groupEvents) {
    if (purchaseProviderForEvent(event) === 'TEPLOHOD') return 'TEPLOHOD';
  }
  for (const event of groupEvents) {
    if (purchaseProviderForEvent(event) === 'TICKETSCLOUD') return 'TICKETSCLOUD';
  }
  return null;
}

function filterGroupEventIdsByPurchaseProvider(
  groupEventIds: string[],
  eventsById: Map<string, EventRecord>,
  provider: PurchaseProvider | null,
  requestedEventId: string,
): string[] {
  if (!provider || groupEventIds.length <= 1) {
    return groupEventIds.includes(requestedEventId)
      ? groupEventIds
      : [requestedEventId, ...groupEventIds];
  }

  const filtered = groupEventIds.filter((id) => {
    const event = eventsById.get(id);
    if (!event) return id === requestedEventId;
    return purchaseProviderForEvent(event) === provider;
  });

  if (!filtered.length) return [requestedEventId];
  if (!filtered.includes(requestedEventId)) return [requestedEventId, ...filtered];
  return filtered;
}

function scorePublicEventSession(session: PublicEventSession): number {
  let score = 0;
  if (session.purchaseReady !== false) score += 40;
  if (typeof session.vacant === 'number') {
    if (session.vacant > 0) score += 20 + Math.min(session.vacant, 180);
    if (session.vacant === 0) score -= 30;
  } else {
    score += 5;
  }
  return score;
}

function dedupePublicEventSessionsByStartsAt(sessions: PublicEventSession[]): PublicEventSession[] {
  const ranked = new Map<string, PublicEventSession>();

  for (const session of sessions) {
    // Keep simultaneous sessions at different departure points. Dated source
    // duplicates at the same time and venue can still collapse to one row.
    const venueKey = `${session.venueAddress || ''}|${session.venueTitle || ''}`.trim().toLocaleLowerCase('ru');
    const key = session.startsAt ? `${session.startsAt}|${venueKey}` : session.id;
    const current = ranked.get(key);
    if (!current || scorePublicEventSession(session) > scorePublicEventSession(current)) {
      ranked.set(key, session);
    }
  }

  return [...ranked.values()].sort((left, right) => {
    const leftTime = left.startsAt ? new Date(left.startsAt).getTime() : Number.POSITIVE_INFINITY;
    const rightTime = right.startsAt ? new Date(right.startsAt).getTime() : Number.POSITIVE_INFINITY;
    return leftTime - rightTime || String(left.id).localeCompare(String(right.id));
  });
}

function mergedCatalogTitle(event: EventRecord): string | null {
  return cleanImportedDescription(event.override?.title);
}

function normalizeMergeGroupKey(value: string | null | undefined): string | null {
  const raw = cleanImportedDescription(value)?.trim().toLowerCase();
  if (!raw) return null;
  const normalized = raw.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return normalized || null;
}

async function loadMergeGroupMembers(requestedEvents: EventRecord[]): Promise<EventRecord[]> {
  const groups = new Map<string, { mergeGroupKey: string; cityId: string; venueId: string | null }>();
  for (const event of requestedEvents) {
    const mergeGroupKey = normalizeMergeGroupKey(event.override?.mergeGroupKey);
    const cityId = event.primaryCityId;
    if (!mergeGroupKey || !cityId) continue;
    const venueId = event.venueId || null;
    groups.set(JSON.stringify([mergeGroupKey, cityId, venueId]), { mergeGroupKey, cityId, venueId });
  }
  if (!groups.size) return [];
  return prisma.event.findMany({
    where: {
      status: { notIn: ['HIDDEN', 'DRAFT'] },
      OR: [...groups.values()].map(({ mergeGroupKey, cityId, venueId }) => ({
        primaryCityId: cityId,
        venueId,
        override: { mergeGroupKey },
      })),
    },
    include: eventInclude,
  });
}

/** Same TicketsCloud meta product → sibling dated events with future slots. */
async function loadMetaGroupMembers(
  requestedEvent: EventRecord,
  knownEvents?: Map<string, EventRecord>,
  exclusionQuery: (sql: string, params: unknown[]) => Promise<Array<Record<string, unknown>>> =
    createPrismaExclusionQuery(prisma),
): Promise<EventRecord[]> {
  const tcMetaLinks = requestedEvent.sourceLinks
    .filter((link) => link.source.code.toUpperCase() === 'TICKETSCLOUD' && link.metaExternalId)
    .map((link) => ({ sourceId: link.sourceId, metaExternalId: link.metaExternalId!.trim() }));
  const sourceIds = [...new Set(tcMetaLinks.map((link) => link.sourceId))];
  const metaIds = [...new Set(tcMetaLinks.map((link) => link.metaExternalId))];
  if (!sourceIds.length || !metaIds.length) return [];

  // Critical: do NOT take an arbitrary 200 EventSourceLink rows - for large meta products
  // (600+ dated TC children) that sample often has zero upcoming sessions, so the event
  // page shows only the current slug's single slot. Prefer nearest future siblings.
  const upcomingRows = await prisma.$queryRaw<Array<{ eventId: string }>>`
    SELECT s."eventId" AS "eventId"
    FROM "EventSession" s
    INNER JOIN "EventSourceLink" sl ON sl."eventId" = s."eventId"
    INNER JOIN "Event" e ON e.id = s."eventId"
    WHERE sl."sourceId" IN (${join(sourceIds)})
      AND trim(sl."metaExternalId") IN (${join(metaIds)})
      AND e.status NOT IN ('HIDDEN', 'DRAFT')
      AND e."primaryCityId" IS NOT DISTINCT FROM ${requestedEvent.primaryCityId}
      AND s."eventId" <> ${requestedEvent.id}
      AND (
        s."startsAt" >= NOW() - INTERVAL '15 minutes'
        OR (s."endsAt" IS NOT NULL AND s."endsAt" >= NOW())
      )
    ORDER BY s."startsAt" ASC NULLS LAST, s.id ASC
    LIMIT 48
  `;
  let eventIds = [...new Set(upcomingRows.map((row) => row.eventId))];
  if (!eventIds.length) {
    const siblingRows = await prisma.$queryRaw<Array<{ eventId: string }>>`
      SELECT sl."eventId" AS "eventId"
      FROM "EventSourceLink" sl
      INNER JOIN "Event" e ON e.id = sl."eventId"
      WHERE sl."sourceId" IN (${join(sourceIds)})
        AND trim(sl."metaExternalId") IN (${join(metaIds)})
        AND e.status NOT IN ('HIDDEN', 'DRAFT')
        AND e."primaryCityId" IS NOT DISTINCT FROM ${requestedEvent.primaryCityId}
        AND sl."eventId" <> ${requestedEvent.id}
      ORDER BY sl."eventId"
      LIMIT 48
    `;
    eventIds = [...new Set(siblingRows.map((row) => row.eventId))];
  }
  if (!eventIds.length) return [];
  {
    const excludedHpEventIds = await loadExcludedHpEventIds(exclusionQuery, eventIds);
    eventIds = eventIds.filter((eventId) => !excludedHpEventIds.has(eventId));
    if (!eventIds.length) return [];
  }
  if (!knownEvents?.size) {
    return prisma.event.findMany({
      where: {
        id: { in: eventIds },
        status: { notIn: ['HIDDEN', 'DRAFT'] },
      },
      include: eventInclude,
    });
  }
  // PERF.P1.A reuse: hydrate only ids missing from the loaded group sets.
  const missingIds = eventIds.filter((eventId) => !knownEvents.has(eventId));
  const fetched = missingIds.length
    ? await prisma.event.findMany({
        where: {
          id: { in: missingIds },
          status: { notIn: ['HIDDEN', 'DRAFT'] },
        },
        include: eventInclude,
      })
    : [];
  // Existing records already have their positions in the caller's Map; newly
  // loaded rows keep the original relative database order of `id IN (...)`.
  const knownMembers = eventIds
    .map((eventId) => knownEvents.get(eventId))
    .filter((event): event is EventRecord => Boolean(event));
  return [...fetched, ...knownMembers];
}

/**
 * Past dated / unsaleable slug → nearest meta/merge sibling that still has a future
 * on-sale session. Used as soft-404 recovery so order deep-links stay useful.
 * Skip STAND_BY / closed siblings - they would soft-404 again under allowSoftRedirect=false.
 */
async function findNearestSaleableSiblingSlug(
  requestedEvent: EventRecord,
  metaMembers: EventRecord[],
  mergeMembers: EventRecord[],
): Promise<string | null> {
  const candidates = [...metaMembers, ...mergeMembers].filter((event) => {
    if (event.id === requestedEvent.id) return false;
    return isPublicSessionRowOnSale({ sourceStatus: event.sourceStatus });
  });
  if (!candidates.length) return null;

  const now = new Date();
  const sessions = await prisma.eventSession.findMany({
    where: {
      eventId: { in: candidates.map((event) => event.id) },
      isActive: true,
      cancelledAt: null,
      OR: [{ startsAt: { gte: now } }, { endsAt: { gte: now } }],
    },
    select: { eventId: true, startsAt: true, sourceStatus: true },
    orderBy: { startsAt: 'asc' },
    take: 50,
  });
  if (!sessions.length) return null;

  const byId = new Map(candidates.map((event) => [event.id, event]));
  for (const session of sessions) {
    if (!isPublicSessionRowOnSale(session)) continue;
    const event = byId.get(session.eventId);
    if (event?.slug) return event.slug;
  }
  return null;
}

/**
 * TC STAND_BY (or cancelled) product with a live Teplohod twin of the same title
 * (token-set equal, word order may differ). Same-city only.
 * Prod case: evt_6a1ef2c… STAND_BY → evt_tep_910.
 */
async function findSaleableTitleTwinSlug(requestedEvent: EventRecord): Promise<string | null> {
  const fingerprint = eventTitleTokenFingerprint(
    requestedEvent.override?.title || requestedEvent.title,
  );
  const tokens = fingerprint.split(' ').filter((token) => token.length >= 4);
  if (tokens.length < 4 || !requestedEvent.primaryCityId) return null;

  const keyTokens = [...tokens].sort((left, right) => right.length - left.length).slice(0, 5);
  const candidates = await prisma.event.findMany({
    where: {
      id: { not: requestedEvent.id },
      primaryCityId: requestedEvent.primaryCityId,
      status: { notIn: ['HIDDEN', 'DRAFT'] },
      AND: keyTokens.map((token) => ({
        title: { contains: token, mode: 'insensitive' as const },
      })),
    },
    select: {
      id: true,
      slug: true,
      title: true,
      sourceStatus: true,
    },
    take: 48,
  });

  const twins = candidates.filter(
    (row) =>
      eventTitleTokenFingerprint(row.title) === fingerprint &&
      isPublicSessionRowOnSale({ sourceStatus: row.sourceStatus }),
  );
  if (!twins.length) return null;

  const now = new Date();
  const sessions = await prisma.eventSession.findMany({
    where: {
      eventId: { in: twins.map((twin) => twin.id) },
      isActive: true,
      cancelledAt: null,
      startsAt: { gte: now },
    },
    select: { eventId: true, startsAt: true, sourceStatus: true },
    orderBy: { startsAt: 'asc' },
    take: 30,
  });

  const byId = new Map(twins.map((twin) => [twin.id, twin]));
  for (const session of sessions) {
    if (!isPublicSessionRowOnSale(session)) continue;
    const twin = byId.get(session.eventId);
    if (twin?.slug) return twin.slug;
  }
  return null;
}

/** Order-insensitive title key so TC/TEP twins with shuffled phrases still match. */
export function eventTitleTokenFingerprint(title: string): string {
  return String(title || '')
    .trim()
    .toLowerCase()
    .replace(/[«»""„']/g, '')
    .replace(/[^a-zа-яё0-9\s]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter((token) => token.length >= 2)
    .sort()
    .join(' ');
}

function resolveMultiPurchasePeers(groupEvents: EventRecord[], requestedEvent: EventRecord): EventRecord[] {
  const mergeGroupKey = normalizeMergeGroupKey(requestedEvent.override?.mergeGroupKey);
  if (mergeGroupKey) {
    // Explicit mergeGroupKey: allow cross-city merges (admin knows what they're doing).
    return groupEvents.filter(
      (event) =>
        normalizeMergeGroupKey(event.override?.mergeGroupKey) === mergeGroupKey,
    );
  }

  const mergeTitle = mergedCatalogTitle(requestedEvent);
  if (!mergeTitle) return [];

  // Automatic title merge: restrict to same city to avoid false positives.
  return groupEvents.filter(
    (event) =>
      mergedCatalogTitle(event) === mergeTitle &&
      event.primaryCityId === requestedEvent.primaryCityId,
  );
}

function isMultiProductMergedGroup(peers: EventRecord[]): boolean {
  if (peers.length < 2) return false;

  const distinctTitles = new Set(
    peers.map((event) => normalizeGroupPart(formatPublicEventTitle(event.title))).filter(Boolean),
  );
  return distinctTitles.size >= 2;
}

function buildPurchaseOptionDescription(event: EventRecord): string | null {
  const title = formatPublicEventTitle(event.title);
  if (isAdultOrChildPurchaseOptionTitle(title)) return null;

  const raw = cleanImportedDescription(
    event.override?.shortDescription || event.description || event.override?.description,
  );

  // Build venue + city prefix for cross-city merge context.
  const venueName = (event.venue?.editorialTitle || event.venue?.title)?.trim() || '';
  const cityName = event.primaryCity?.title?.trim() || '';
  const locationPrefix = venueName && cityName
    ? `${venueName}, ${cityName}`
    : venueName || cityName || '';

  if (!raw && !locationPrefix) return null;

  const lines = (raw || '')
    .split(/\n+/)
    .map((line) => line.replace(/^[-–—•*]\s*/, '').trim())
    .filter(Boolean);
  const snippet = lines.slice(0, 3).join(' · ');

  // Combine location prefix with description snippet.
  const parts = [locationPrefix, snippet].filter(Boolean);
  const combined = parts.join(' — ');
  if (!combined) return null;
  return combined.length > 260 ? `${combined.slice(0, 257).trim()}…` : combined;
}

function isAdultOrChildPurchaseOptionTitle(title: string): boolean {
  const normalized = normalizeGroupPart(title);
  if (!normalized) return false;
  return normalized.includes('взросл') || normalized.includes('детск');
}

function purchaseOptionDisplayPriority(title: string): number {
  const normalized = normalizeGroupPart(title);
  if (normalized.includes('взросл')) return 0;
  if (normalized.includes('детск')) return 1;
  return 100;
}

function purchaseOptionSortKey(title: string): number {
  const match = title.match(/(\d+)/);
  return match ? Number(match[1]) : 9999;
}

async function loadEarliestUpcomingStartsAt(eventIds: string[]): Promise<Map<string, number>> {
  if (!eventIds.length) return new Map();
  const now = new Date();
  const rows = await prisma.eventSession.findMany({
    where: {
      eventId: { in: eventIds },
      OR: [{ endsAt: { gte: now } }, { startsAt: { gte: now } }],
    },
    select: { eventId: true, startsAt: true },
    orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
  });

  const map = new Map<string, number>();
  for (const row of rows) {
    if (map.has(row.eventId) || !row.startsAt) continue;
    map.set(row.eventId, row.startsAt.getTime());
  }
  return map;
}

function pickBetterPurchaseOption(
  left: PublicPurchaseOptionDto,
  right: PublicPurchaseOptionDto,
  upcomingStartsAt: Map<string, number>,
): PublicPurchaseOptionDto {
  const leftStart = upcomingStartsAt.get(left.id);
  const rightStart = upcomingStartsAt.get(right.id);
  if (leftStart && !rightStart) return left;
  if (rightStart && !leftStart) return right;
  if (leftStart && rightStart && leftStart !== rightStart) {
    return leftStart < rightStart ? left : right;
  }

  const leftPrice = left.priceFrom ?? Number.POSITIVE_INFINITY;
  const rightPrice = right.priceFrom ?? Number.POSITIVE_INFINITY;
  if (leftPrice !== rightPrice) return leftPrice < rightPrice ? left : right;
  return left.title.localeCompare(right.title, 'ru') <= 0 ? left : right;
}

async function buildMergedPurchaseOptions(
  groupEvents: EventRecord[],
  offers: MappedOffer[],
  requestedEvent: EventRecord,
  fallbackPurchaseUrl: string | null,
): Promise<PublicPurchaseOptionDto[]> {
  const peers = resolveMultiPurchasePeers(groupEvents, requestedEvent);
  if (!isMultiProductMergedGroup(peers)) return [];

  const mergeGroupKey = normalizeMergeGroupKey(requestedEvent.override?.mergeGroupKey);
  const mergeTitle = mergedCatalogTitle(requestedEvent);
  const upcomingStartsAt = await loadEarliestUpcomingStartsAt(peers.map((event) => event.id));

  const offersByEventId = new Map<string, MappedOffer[]>();
  for (const offer of offers) {
    const bucket = offersByEventId.get(offer.eventId) || [];
    bucket.push(offer);
    offersByEventId.set(offer.eventId, bucket);
  }

  const options = peers
    .map((event) => {
      const identity = eventIdentity(event);
      const title = formatPublicEventTitle(event.title);
      const titleKey = normalizeGroupPart(title);
      if (!titleKey) return null;
      if (!mergeGroupKey && mergeTitle && titleKey === normalizeGroupPart(mergeTitle)) return null;

      const eventOffers = preferNamedTicketOffers(offersByEventId.get(event.id) || []);
      const primaryOffer = eventOffers[0] || offersByEventId.get(event.id)?.[0] || null;
      const purchase = purchaseInfo({
        sourceCode: identity.sourceCode,
        offerSourceCode: primaryOffer?.sourceCode,
        offerWidgetUrl: primaryOffer?.widgetUrl,
        offerDeeplinkUrl: primaryOffer?.deeplinkUrl,
        externalId: identity.externalId,
      });
      const priceFrom = displayPriceFrom(primaryOffer?.priceRub, event.priceFromRub);
      if (!priceFrom || !purchase.ready) return null;

      return {
        id: event.id,
        slug: publicSlug(event.slug),
        title,
        description: buildPurchaseOptionDescription(event) ?? null,
        priceFrom,
        externalId: identity.externalId,
        purchaseProvider: purchase.provider,
        purchaseUrl: purchase.url || fallbackPurchaseUrl,
        widgetUrl: primaryOffer?.widgetUrl || purchase.url || fallbackPurchaseUrl,
        deeplinkUrl: primaryOffer?.deeplinkUrl || null,
        purchaseReady: purchase.ready,
        purchaseMode: purchase.mode,
        purchaseUrlSource: purchase.urlSource,
      } as PublicPurchaseOptionDto;
    })
    .filter((option): option is PublicPurchaseOptionDto => option !== null);

  return dedupePurchaseOptionsByTitle(options, upcomingStartsAt);
}

function dedupePurchaseOptionsByTitle(
  options: PublicPurchaseOptionDto[],
  upcomingStartsAt: Map<string, number> = new Map(),
): PublicPurchaseOptionDto[] {
  const byTitle = new Map<string, PublicPurchaseOptionDto>();
  for (const option of options) {
    const key = normalizeGroupPart(option.title);
    const current = byTitle.get(key);
    if (!current) {
      byTitle.set(key, option);
      continue;
    }
    byTitle.set(key, pickBetterPurchaseOption(current, option, upcomingStartsAt));
  }

  return [...byTitle.values()].sort((left, right) =>
    purchaseOptionDisplayPriority(left.title) - purchaseOptionDisplayPriority(right.title) ||
    purchaseOptionSortKey(left.title) - purchaseOptionSortKey(right.title) ||
    (left.priceFrom ?? 0) - (right.priceFrom ?? 0) ||
    left.title.localeCompare(right.title, 'ru'),
  );
}

function buildTicketPrices(
  offers: MappedOffer[],
  sessions: PublicEventSession[],
  event: PublicEventDto,
): PublicTicketPriceDto[] {
  const rows: PublicTicketPriceDto[] = [];
  const eventTitleKey = normalizeGroupPart(event.title);
  for (const offer of preferNamedTicketOffers(offers)) {
    if (!Number.isFinite(offer.priceRub) || Number(offer.priceRub) < MIN_DISPLAY_PRICE_RUB) continue;
    const title = normalizeTicketTitle(offer.title, eventTitleKey);
    rows.push({
      key: `offer:${offer.id}:${normalizeGroupPart(title)}:${offer.priceRub}`,
      title,
      priceRub: Number(offer.priceRub),
      oldPriceRub:
        typeof offer.oldPriceRub === 'number' && offer.oldPriceRub > Number(offer.priceRub)
          ? Number(offer.oldPriceRub)
          : null,
      source: sourceLabel(offer.sourceCode),
      sourceTicketId: offer.sourceTicketId,
      description: resolveOfferTicketDescription(offer, title),
      purchaseUrl: offer.widgetUrl || offer.deeplinkUrl || event.purchaseUrl || null,
      kind: 'offer',
      sortOrder: offer.sortOrder ?? null,
    });
  }
  const offerPrices = new Set(rows.map((row) => row.priceRub));
  for (const session of sessions) {
    if (!Number.isFinite(session.priceFrom) || Number(session.priceFrom) < MIN_DISPLAY_PRICE_RUB || offerPrices.has(Number(session.priceFrom))) continue;
    rows.push({
      key: `session:${session.id || session.priceFrom}:${session.priceFrom}`,
      title: 'Билет на отдельные сеансы',
      priceRub: Number(session.priceFrom),
      source: null,
      description: null,
      purchaseUrl: session.purchaseUrl || event.purchaseUrl || null,
      kind: 'session',
      sortOrder: null,
    });
  }
  if (!rows.length && Number.isFinite(event.priceFrom) && Number(event.priceFrom) >= MIN_DISPLAY_PRICE_RUB) {
    rows.push({
      key: `fallback:${event.priceFrom}`,
      title: 'Билет',
      priceRub: Number(event.priceFrom),
      source: null,
      description: null,
      purchaseUrl: event.purchaseUrl || null,
      kind: 'fallback',
      sortOrder: null,
    });
  }
  const unique = new Map<string, PublicTicketPriceDto>();
  for (const row of rows) {
    const labelKey = normalizeGroupPart(normalizeTicketCategoryLabel(row.title));
    const mergeKey = `${labelKey}:${row.priceRub}`;
    const current = unique.get(mergeKey);
    if (!current || (row.kind === 'offer' && current.kind !== 'offer')) {
      unique.set(mergeKey, row);
    }
  }
  return [...unique.values()].sort((left, right) => {
    const leftOrder = left.sortOrder ?? 9999;
    const rightOrder = right.sortOrder ?? 9999;
    return leftOrder - rightOrder || left.priceRub - right.priceRub || left.title.localeCompare(right.title, 'ru');
  }).slice(0, 32);
}

/**
 * PERF.E5 related: same city only (no cross-city OR category bleed), scored +
 * product-title dedupe via pickRelatedSessions. Fetch a wide pool - dated twin
 * events share a title and must collapse before fill.
 */
async function loadRelatedSessionsFromDb(
  event: EventRecord,
  excludeEventIds: string[],
  limit: number,
): Promise<PublicSessionDto[]> {
  const exclude = new Set(excludeEventIds.map(String));
  const now = new Date();
  if (!event.primaryCityId) return [];

  const candidateTake = Math.max(limit * 24, 96);
  const rows = await prisma.event.findMany({
    where: {
      id: { notIn: [...exclude] },
      status: { in: ['READY', 'PUBLISHED'] },
      primaryCityId: event.primaryCityId,
      sessions: {
        some: {
          OR: [{ startsAt: { gte: now } }, { endsAt: { gte: now } }],
        },
      },
    },
    select: {
      id: true, slug: true, title: true, primaryCityId: true, venueId: true,
      ageLimit: true, kind: true, priceFromRub: true, ticketsVacant: true, imageUrl: true,
      primaryCity: { select: { title: true, slug: true, isDestination: true, region: { select: { title: true } } } },
      venue: { select: { slug: true, editorialTitle: true, title: true, kind: true, heroImageUrl: true } },
      category: { select: { title: true } },
      primarySubcategory: { select: { title: true } },
      subcategories: { select: { subcategory: { select: { title: true } } } },
      tags: { select: { tag: { select: { title: true } } } },
      override: { select: { title: true, mergeGroupKey: true, imageUrl: true } },
      sessions: {
        where: {
          OR: [{ startsAt: { gte: now } }, { endsAt: { gte: now } }],
        },
        select: { startsAt: true, priceFromRub: true, ticketsVacant: true },
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
        take: 1,
      },
    },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    take: candidateTake,
  });

  const catalogSessions: PublicSessionDto[] = [];
  for (const row of rows) {
    if (exclude.has(String(row.id))) continue;
    const next = row.sessions[0];
    if (!next) continue;
    const city = row.primaryCity;
    const destName =
      city?.isDestination === false && city.region
        ? city.region.title
        : city?.title || 'Не указан';
    const destSlug = city?.isDestination === false && city.region
      ? publicSlug(city.region.title)
      : city?.slug
        ? publicSlug(city.slug)
        : publicSlug(destName);
    const destType: 'city' | 'region' =
      city?.isDestination === false && city.region ? 'region' : 'city';
    const timeZone = resolveCityTimeZone(city?.title, destName);
    const startsAt = normalizeStartsAt(next.startsAt) || '';
    const tags = row.tags.map((entry) => entry.tag.title).filter(Boolean);
    const subcategories = [
      ...new Set(
        [
          row.primarySubcategory?.title,
          ...row.subcategories.map((entry) => entry.subcategory.title),
        ].filter((value): value is string => Boolean(value)),
      ),
    ];
    catalogSessions.push({
      id: row.id,
      slug: publicSlug(row.slug),
      sourceSlug: row.slug,
      title: formatPublicEventTitle(row.override?.title || row.title),
      cityId: row.primaryCityId,
      citySlug: destSlug,
      sourceCitySlug: city?.slug || null,
      city: city?.title || 'Не указан',
      destination: destName,
      destinationType: destType,
      venueId: row.venueId,
      venueSlug: row.venue?.slug || null,
      venue: row.venue?.editorialTitle || row.venue?.title || 'Не указано',
      venueKind: row.venue?.kind || 'OTHER',
      category: row.category?.title || 'События',
      tags,
      subcategories,
      ageLimit: row.ageLimit ?? null,
      kind: row.kind.toLowerCase(),
      startsAt,
      dateLabel: formatDate(next.startsAt, timeZone),
      timeLabel: formatTime(next.startsAt, timeZone),
      timeBucket: timeBucket(next.startsAt, timeZone),
      timeZone,
      priceFrom: displayPriceFrom(row.priceFromRub, next.priceFromRub),
      vacant: next.ticketsVacant ?? row.ticketsVacant,
      imageUrl:
        resolveEditorialEventGroupImage(row.override?.mergeGroupKey) ||
        resolveEditorialEventImage(row.id, row.slug, null) ||
        pickFirstUsableEventImageUrl(row.override?.imageUrl, row.imageUrl, row.venue?.heroImageUrl),
      purchaseReady: true,
    });
  }

  const subject = {
    cityId: event.primaryCityId,
    city: event.primaryCity?.title || '',
    category: event.category?.title || '',
    title: formatPublicEventTitle(event.override?.title || event.title),
    tags: event.tags.map((entry) => entry.tag.title).filter(Boolean),
    subcategories: eventSubcategories(event),
    venueKind: event.venue?.kind || 'OTHER',
    venueId: event.venueId,
    ageLimit: event.ageLimit ?? null,
  };

  const related = pickRelatedSessions(
    subject,
    catalogSessions,
    excludeEventIds,
    () => [],
    limit,
  ) as PublicSessionDto[];

  return spreadCatalogSessionsByCoverImage(related).slice(0, limit);
}

function eventDestination(event: EventRecord): {
  name: string;
  slug: string;
  type: 'city' | 'region';
} {
  const city = event.primaryCity;
  if (city?.isDestination === false && city.region) {
    return { name: city.region.title, slug: publicSlug(city.region.title), type: 'region' };
  }
  const name = city?.title || 'Не указан';
  return { name, slug: city?.slug ? publicSlug(city.slug) : publicSlug(name), type: 'city' };
}

function eventSubcategories(event: EventRecord): string[] {
  return [...new Set([
    event.primarySubcategory?.title,
    ...event.subcategories.map((row) => row.subcategory.title),
  ].filter((value): value is string => Boolean(value)))];
}

function orderedEventTags(event: EventRecord): string[] {
  return [...new Set(event.tags.map((row) => row.tag.title))].sort((left, right) =>
    tagPriority(left) - tagPriority(right) || left.localeCompare(right, 'ru'));
}

function tagPriority(tag: string): number {
  if (['Речные прогулки', 'Экскурсии', 'Водные экскурсии', 'Автобусные туры', 'Автобусные экскурсии', 'Смотровые площадки', 'Банкеты', 'Разводные мосты', 'Ночные'].includes(tag)) return 1;
  if (/^(Теплоход|Площадка):/i.test(tag)) return 2;
  if (/^\d+\s*(минут|мин\.?|час|часа|часов)\s*$/i.test(tag)) return 3;
  return 4;
}

function eventGroupKey(event: EventRecord, identity: EventIdentity): string {
  return [identity.sourceName || identity.sourceCode, event.title, event.primaryCity?.title, event.venueId || event.venue?.title]
    .map(normalizeGroupPart)
    .join('|');
}

function offerSortOrder(payload: Prisma.JsonValue | null): number | null {
  if (!payload || Array.isArray(payload) || typeof payload !== 'object') return null;
  const value = (payload as Record<string, unknown>).sortOrder;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function displayPriceFrom(...values: Array<number | null | undefined>): number | null {
  const prices = values.filter((value): value is number => Number.isFinite(value) && Number(value) >= MIN_DISPLAY_PRICE_RUB);
  return prices.length ? Math.min(...prices) : null;
}

function normalizeTicketTitle(value: string | null | undefined, eventTitleKey: string): string {
  const raw = cleanImportedDescription(value) || '';
  const key = normalizeGroupPart(raw);
  if (!key || key === eventTitleKey || key === 'widget' || key.includes('ticketscloud widget')) return 'Билет';
  return normalizeTicketCategoryLabel(raw);
}

function sourceLabel(sourceCode: string): string | null {
  const provider = providerForSource(sourceCode);
  if (provider === 'TICKETSCLOUD') return 'Ticketscloud';
  if (provider === 'TEPLOHOD') return 'Teplohod.info';
  return sourceCode || null;
}

function cleanImportedDescription(value?: string | null): string | null {
  const cleaned = String(value || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|li|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return cleaned || null;
}

function normalizeGroupPart(value: unknown): string {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function splitTitlePartsWithoutWeekdays(title: string): string[] {
  const parts = title.split(',').map((part) => part.trim()).filter(Boolean);
  const weekdayToken = /^(?:ПН|ВТ|СР|ЧТ|ПТ|СБ|ВС)$/iu;
  const weekdayRange = /^(?:ПН|ВТ|СР|ЧТ|ПТ|СБ|ВС)(?:\s*[,—–\-]\s*(?:ПН|ВТ|СР|ЧТ|ПТ|СБ|ВС))+$/iu;

  while (parts.length > 1) {
    const last = parts.at(-1);
    if (!last) break;
    if (weekdayToken.test(last) || weekdayRange.test(last)) {
      parts.pop();
      continue;
    }
    break;
  }

  return parts;
}

function isGenericTicketDescription(value?: string | null): boolean {
  const text = cleanImportedDescription(value)?.toLowerCase() || '';
  if (!text) return true;
  if (text.includes('покупка открывается в виджете')) return true;
  if (text.includes('уточняется в виджете')) return true;
  if (text.includes('минимальная доступная цена')) return true;
  return false;
}

function isTransportBoilerplate(value?: string | null): boolean {
  const text = cleanImportedDescription(value);
  if (!text) return false;
  return /перевозка\s+пас[-.\s]?в/i.test(text) && /\bТС\s*\d+/i.test(text);
}

function normalizeTicketCategoryLabel(raw?: string | null): string {
  let text = cleanImportedDescription(raw);
  if (!text) return 'Билет';

  const dashSplit = text.split(/\s[-–—]\s/);
  if (dashSplit.length > 1) {
    const head = dashSplit[0]?.trim() || '';
    const tail = dashSplit.slice(1).join(' - ').trim();
    if (head && (!tail || isTransportBoilerplate(tail))) return head;
  }

  text = text
    .replace(/\s*[-–—]?\s*перевозка\s+пас[-.\s]?в\s+.+?\s+ТС\s*\d+\s*$/iu, '')
    .trim();

  const parts = splitTitlePartsWithoutWeekdays(text);
  if (parts.length > 1) {
    const tail = parts.slice(1).join(', ').trim();
    if (!tail || isTransportBoilerplate(tail)) return parts[0] || 'Билет';
  }

  return text || 'Билет';
}

function extractOfferPayloadDescription(payload: Prisma.JsonValue | null): string | null {
  if (!payload || Array.isArray(payload) || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  for (const key of ['description', 'comment', 'text']) {
    const direct = cleanImportedDescription(String(record[key] || ''));
    if (direct && !isGenericTicketDescription(direct) && !isTransportBoilerplate(direct)) return direct;
  }
  const ticket = record.ticket;
  if (ticket && typeof ticket === 'object' && !Array.isArray(ticket)) {
    for (const key of ['description', 'comment', 'text']) {
      const nested = cleanImportedDescription(String((ticket as Record<string, unknown>)[key] || ''));
      if (nested && !isGenericTicketDescription(nested) && !isTransportBoilerplate(nested)) return nested;
    }
  }
  return null;
}

function parseTitleSupplement(rawTitle: string | null | undefined, normalizedTitle: string): string | null {
  const clean = cleanImportedDescription(rawTitle);
  if (!clean) return null;
  const parts = splitTitlePartsWithoutWeekdays(clean);
  if (parts.length <= 1) return null;
  const supplement = parts.slice(1).join(', ').trim();
  if (!supplement || isGenericTicketDescription(supplement) || isTransportBoilerplate(supplement)) return null;
  if (normalizeGroupPart(parts[0]) === normalizeGroupPart(normalizedTitle)) return supplement;
  if (normalizeGroupPart(clean) === normalizeGroupPart(normalizedTitle)) return supplement;
  return supplement;
}

function resolveOfferTicketDescription(offer: MappedOffer, normalizedTitle: string): string | null {
  const fromPayload = extractOfferPayloadDescription(offer.payload);
  if (fromPayload) return fromPayload;
  const fromTitle = parseTitleSupplement(offer.title, normalizedTitle);
  if (fromTitle) return fromTitle;
  return null;
}

export function publicSlug(value: string): string {
  const letters: Record<string, string> = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
    к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
    х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  };
  return String(value || '').trim().toLowerCase().split('').map((character) => letters[character] ?? character)
    .join('').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-');
}

export function extractEventTrailingLookupToken(eventSlugOrId: string): string | null {
  return eventSlugOrId.match(/-([a-z0-9]+)$/i)?.[1] ?? null;
}

export function buildTepEventIdFromTrailingToken(token: string): string {
  return `evt_tep_${token}`;
}

export function matchesPublicEventSlug(requestedSlug: string, dbSlug: string): boolean {
  return publicSlug(dbSlug) === publicSlug(requestedSlug);
}

function isDefined<T>(value: T | null | undefined): value is T {
  return value != null;
}
