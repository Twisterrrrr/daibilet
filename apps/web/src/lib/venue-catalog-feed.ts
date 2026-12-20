import type { PublicVenuesDto } from '@daibilet/contracts/public';

import { toVenueCatalogCard } from '@/lib/venue-catalog-card';
import type { VenueCatalogCard } from '@/lib/venue-map-types';

/** Catalog page size (24–48 band). Same chunk for SSR + ?page= navigation. */
export const VENUE_CATALOG_PAGE_SIZE = 24;

export type VenueCatalogFamily = 'institution' | 'location';
export type VenueCatalogSort = 'events' | 'asc' | 'desc' | 'mixed';

export type VenueCatalogFeedQuery = {
  geoScope?: 'city';
  /** Omit or `all` = mixed Places search (both families). */
  family?: VenueCatalogFamily | 'all';
  city?: string;
  type?: string;
  subtype?: string;
  scale?: string;
  logistics?: string;
  sort?: VenueCatalogSort;
  q?: string;
  /** Places hub: only institutions (площадки) with afisha/ticket events. */
  hasEvents?: boolean;
  /** 1-based page (preferred). */
  page?: number;
  /** Legacy cursor; ignored when page is set by clients that moved to pagination. */
  cursor?: string | null;
  limit?: number;
  /** Progressive /venues: skip waiting for distinct product counts. */
  counts?: boolean;
};

export type VenueCatalogFeedStats = {
  /** Filtered catalog size (includes 0-event content places). */
  venues: number;
  /** Venues with at least one distinct product; 0 while countsPending. */
  venuesWithEvents?: number;
  /** Filtered-universe event total (event≠slots); 0 while countsPending. */
  events?: number;
  cities: Record<string, number>;
  types: Record<string, number>;
  subtypes?: Record<string, number>;
  catalogCategories?: Record<string, number>;
  scales?: Record<string, number>;
  logistics?: Record<string, number>;
};

export type VenueCatalogFeedPage = {
  venues: VenueCatalogCard[];
  total: number;
  page: number;
  nextCursor: string | null;
  hasMore: boolean;
  limit: number;
  stats: VenueCatalogFeedStats;
  /** Shell response: client should enrich event counts. */
  countsPending?: boolean;
};

export type VenueCatalogMapPin = {
  id: string;
  slug: string;
  name: string;
  latitude: number;
  longitude: number;
  kind: string;
};

function emptyStats(): VenueCatalogFeedStats {
  return {
    venues: 0,
    venuesWithEvents: 0,
    events: 0,
    cities: {},
    types: {},
    subtypes: {},
    catalogCategories: {},
    scales: {},
    logistics: {},
  };
}

export function parseVenueCatalogPageParam(raw: string | null | undefined): number {
  const n = Number.parseInt(String(raw || '').trim(), 10);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(n, 10_000);
}

export function buildVenueCatalogSearchParams(query: VenueCatalogFeedQuery): URLSearchParams {
  const params = new URLSearchParams();
  if (query.family && query.family !== 'all') params.set('family', query.family);
  params.set('limit', String(query.limit || VENUE_CATALOG_PAGE_SIZE));
  if (query.city && query.city !== 'all') params.set('city', query.city);
  if (query.city && query.geoScope) {
    params.set('geoScope', query.geoScope);
    params.set('exactPlacesCity', '1');
  }
  if (query.type && query.type !== 'all') params.set('type', query.type);
  if (query.subtype && query.subtype !== 'all') params.set('subtype', query.subtype);
  if (query.scale && query.scale !== 'all') params.set('scale', query.scale);
  if (query.logistics && query.logistics !== 'all') params.set('logistics', query.logistics);
  if (query.sort && query.sort !== 'events') params.set('sort', query.sort);
  if (query.q?.trim()) params.set('q', query.q.trim());
  if (query.hasEvents) params.set('hasEvents', '1');
  const page = query.page && query.page > 1 ? query.page : 1;
  if (page > 1) params.set('page', String(page));
  // Prefer page over cursor for classic pagination clients.
  if (page <= 1 && query.cursor) params.set('cursor', query.cursor);
  if (query.counts === false) params.set('counts', '0');
  return params;
}

/** Cache key for list API: city+kind+page(+scale/logistics[+sort/q]). */
export function venueCatalogCacheKey(query: VenueCatalogFeedQuery): string {
  const page = query.page && query.page > 1 ? query.page : 1;
  return [
    query.family || 'all',
    query.city || 'all',
    query.type || 'all',
    query.subtype || 'all',
    query.scale || 'all',
    query.logistics || 'all',
    query.sort || 'events',
    query.q?.trim() || '',
    query.hasEvents ? 'events' : '',
    page > 1 ? `p${page}` : query.cursor || '',
    String(query.limit || VENUE_CATALOG_PAGE_SIZE),
    query.counts === false ? 'shell' : 'full',
    ...(query.geoScope ? [query.geoScope] : []),
  ].join('|');
}

/** SSR default feed key: unfiltered «all cities», sort by events, page 1. */
export function venueCatalogDefaultQueryKey(family: VenueCatalogFamily | 'all'): string {
  return venueCatalogCacheKey({
    family,
    sort: 'events',
    page: 1,
    limit: VENUE_CATALOG_PAGE_SIZE,
  });
}

// Distinguish an authoritative zero-result city page from SSR's timeout sentinel.
export function isConfirmedEmptyVenueCatalogPayload(
  payload: PublicVenuesDto | null | undefined,
): boolean {
  return Boolean(payload?.page === 1 &&
    Array.isArray(payload.venues) && payload.venues.length === 0 &&
    payload.total === 0 && payload.stats?.venues === 0 &&
    payload.hasMore === false && payload.nextCursor === null);
}

/** Only reuse an SSR result representing the same requested first-page list. */
export function canReuseInitialVenueCatalogPage(
  page: Pick<VenueCatalogFeedPage, 'venues' | 'page' | 'limit' | 'total' | 'countsPending'>,
  initialQueryKey: string,
  query: VenueCatalogFeedQuery,
  allowPendingCounts = false,
  confirmedEmpty = false,
): boolean {
  const reusableEmpty = confirmedEmpty && page.total === 0 && page.venues.length === 0;
  return (
    page.page === (query.geoScope === 'city' ? query.page || 1 : 1) &&
    page.limit === (query.limit || VENUE_CATALOG_PAGE_SIZE) &&
    (page.venues.length > 0 || reusableEmpty) &&
    (!page.countsPending || allowPendingCounts || reusableEmpty) &&
    initialQueryKey !== '' &&
    venueCatalogCacheKey(query) === initialQueryKey
  );
}

export function mapVenueCatalogFeedPage(payload: PublicVenuesDto | null | undefined): VenueCatalogFeedPage {
  const countsPending = Boolean(payload?.countsPending);
  const venues = (payload?.venues ?? []).map((item) => {
    const card = toVenueCatalogCard(item);
    if (countsPending) return { ...card, events: 0, eventsPending: true };
    return card;
  });
  const stats = payload?.stats;
  const limit = Number(payload?.limit) || VENUE_CATALOG_PAGE_SIZE;
  return {
    venues,
    total: Number(payload?.total) || venues.length,
    page: Number(payload?.page) || 1,
    nextCursor: payload?.nextCursor ?? null,
    hasMore: Boolean(payload?.hasMore ?? payload?.nextCursor),
    limit,
    countsPending,
    stats: {
      venues: Number(stats?.venues) || Number(payload?.total) || venues.length,
      venuesWithEvents: Number(stats?.venuesWithEvents) || 0,
      events: Number(stats?.events) || 0,
      cities: stats?.cities || {},
      types: stats?.types || {},
      subtypes: stats?.subtypes || {},
      catalogCategories: stats?.catalogCategories || {},
      scales: stats?.scales || {},
      logistics: stats?.logistics || {},
    },
  };
}

export async function fetchVenueCatalogPage(
  query: VenueCatalogFeedQuery,
  init?: RequestInit,
): Promise<VenueCatalogFeedPage> {
  const params = buildVenueCatalogSearchParams(query);
  const response = await fetch(`/api/public/venues?${params.toString()}`, init);
  if (!response.ok) {
    return {
      venues: [],
      total: 0,
      page: query.page || 1,
      nextCursor: null,
      hasMore: false,
      limit: query.limit || VENUE_CATALOG_PAGE_SIZE,
      stats: emptyStats(),
    };
  }
  const payload = (await response.json()) as PublicVenuesDto;
  return mapVenueCatalogFeedPage(payload);
}

/** Distinct product counts (event≠slots) for progressive card enrich. */
export async function fetchVenueCatalogEventCounts(
  venueIds: string[],
  init?: RequestInit,
): Promise<{ counts: Record<string, number>; stopCounts: Record<string, number> }> {
  const ids = [...new Set(venueIds.map((id) => String(id || '').trim()).filter(Boolean))].slice(0, 100);
  if (!ids.length) return { counts: {}, stopCounts: {} };
  const response = await fetch(`/api/public/venues/event-counts?ids=${encodeURIComponent(ids.join(','))}`, init);
  if (!response.ok) return { counts: {}, stopCounts: {} };
  const payload = (await response.json()) as {
    counts?: Record<string, number>;
    stopCounts?: Record<string, number>;
  };
  const counts: Record<string, number> = {};
  const stopCounts: Record<string, number> = {};
  for (const [id, value] of Object.entries(payload.counts || {})) {
    counts[id] = Number(value) || 0;
  }
  for (const [id, value] of Object.entries(payload.stopCounts || {})) {
    stopCounts[id] = Number(value) || 0;
  }
  return { counts, stopCounts };
}

export function applyVenueCatalogEventCounts(
  page: VenueCatalogFeedPage,
  counts: Record<string, number>,
  stopCounts: Record<string, number> = {},
): VenueCatalogFeedPage {
  if (!page.venues.length) return { ...page, countsPending: false };
  const venues = page.venues.map((venue) => {
    const stops = Number(stopCounts[venue.id] ?? venue.stopEventCount ?? 0) || 0;
    return {
      ...venue,
      events: counts[venue.id] ?? venue.events ?? 0,
      stopEventCount: stops > 0 ? stops : undefined,
      eventsPending: false,
    };
  });
  return { ...page, venues, countsPending: false };
}

export async function fetchVenueCatalogPins(
  query: Omit<VenueCatalogFeedQuery, 'cursor' | 'limit' | 'page'>,
  init?: RequestInit,
  source: 'legacy' | 'prepared' = 'legacy',
): Promise<VenueCatalogMapPin[]> {
  const city = query.city?.trim();
  if (!city || city === 'all') return [];
  const seen = new Map<string, NonNullable<PublicVenuesDto['pins']>[number]>();
  let snapshot: string | undefined;
  for (let page = 1; page <= 20; page++) {
    const params = buildVenueCatalogSearchParams({ ...query, city, limit: 250, page });
    params.set('mode', 'pins');
    params.set('geoScope', 'city');
    if (source === 'prepared') {
      params.set('pinSource', 'prepared');
      if (snapshot) params.set('snapshot', snapshot);
    }
    const response = await fetch(`/api/public/venues?${params.toString()}`, init);
    if (!response.ok) {
      if (source === 'prepared') throw new Error('map_snapshot_unavailable');
      break;
    }
    const payload = (await response.json()) as PublicVenuesDto & { snapshot?: string };
    if (source === 'prepared') {
      if (!payload.snapshot || (snapshot && payload.snapshot !== snapshot)) {
        throw new Error('map_snapshot_unavailable');
      }
      snapshot = payload.snapshot;
    }
    const before = seen.size;
    for (const pin of payload.pins ?? []) seen.set(String(pin.id), pin);
    if (!payload.hasMore || seen.size === before) break;
  }
  return [...seen.values()]
    .map((pin) => ({
      id: String(pin.id),
      slug: String(pin.slug || pin.id),
      name: String(pin.name || ''),
      latitude: Number(pin.latitude),
      longitude: Number(pin.longitude),
      kind: String(pin.kind || 'other'),
    }))
    .filter(
      (pin) =>
        Number.isFinite(pin.latitude) &&
        Number.isFinite(pin.longitude) &&
        !(pin.latitude === 0 && pin.longitude === 0),
    );
}
