import { sendPublicJson } from './http.js';
import { matchPath, type RouteContext } from './routing.js';
import type { PublicVenuePageDto, PublicVenuesDto } from './types/public.js';
import type { TypedRouteHandler } from './validated-handler.js';
import type { VenueMapTip } from './public-venue-map-tip.js';
import type { readCommittedPlaces } from './public-catalog.dto.js';
import { paginateVenueCatalogItems } from './public-venue-read.js';
import { placeRouteFilters } from './cityfirst-places-physical.js';
import { buildMyDayCityPlaces } from './my-day-city-places.js';

export interface PreparedMapPinsPage {
  pins: NonNullable<PublicVenuesDto['pins']>;
  snapshot: string;
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
}

export interface PublicVenueHandlerDependencies {
  buildVenues: (searchParams: URLSearchParams, forceRefresh?: boolean) => Promise<PublicVenuesDto>;
  buildVenue: (slugOrId: string, forceRefresh?: boolean) => Promise<PublicVenuePageDto | null>;
  buildVenueEventCounts?: (venueIds: string[]) => Promise<{ generatedAt: string; counts: Record<string, number> }>;
  buildVenueMapTip: (idOrSlug: string) => Promise<VenueMapTip | null>;
  /** Immutable prepared scope reader, wired by the process lifecycle. Never fetches from a request. */
  readPreparedPins?: (searchParams: URLSearchParams) => PreparedMapPinsPage | null;
  invalidatePublicVenues?: () => void;
  readCommittedPlaces?: typeof readCommittedPlaces;
}

export function createPublicVenueRouteHandler(
  deps: PublicVenueHandlerDependencies,
): TypedRouteHandler {
  return async (context: RouteContext) => {
    if (context.method !== 'GET') return false;
    // Canonical Places API namespace shares the exact old handler and IDs.
    // Legacy /venues remains compatible; public page canonical URLs are unchanged.
    const pathname = context.pathname.replace(/^\/api\/public\/places(?=\/|$)/, '/api/public/venues');
    const forceRefresh = context.searchParams.get('refresh') === '1';
    if (pathname === '/api/public/venues') {
      const city = context.searchParams.get('city');
      if (context.searchParams.has('placesEpoch') && deps.readCommittedPlaces) {
        const result = city && context.searchParams.size === 2 && context.searchParams.get('placesEpoch') === '1'
          ? deps.readCommittedPlaces(city) : null;
        if (result?.status === 'ready') {
          sendPublicJson(context.response, { epoch: result.epoch }, { cacheControl: 'no-store' });
        } else {
          sendPublicJson(context.response, { error: 'places_epoch_unavailable' },
            { statusCode: result?.status === 'unavailable' ? 503 : 404, cacheControl: 'no-store' });
        }
        return true;
      }
      if (context.searchParams.get('mode') === 'pins' &&
          context.searchParams.get('pinSource') === 'prepared') {
        const city = String(context.searchParams.get('city') || '').trim().toLowerCase();
        const allowed = new Set(['mode','pinSource','geoScope','city','type','page','limit','snapshot']);
        const snapshot = context.searchParams.get('snapshot');
        const page = context.searchParams.get('page') || '1';
        const valid = context.searchParams.get('geoScope') === 'city' && city && city !== 'all'
          && /^\d{1,4}$/.test(page) && Number(page) >= 1 && Number(page) <= 1000
          && (Number(page) === 1 || Boolean(snapshot))
          && (snapshot === null || /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(snapshot))
          && [...context.searchParams.keys()].every((param) => allowed.has(param) && context.searchParams.getAll(param).length === 1);
        if (!valid && !forceRefresh) {
          sendPublicJson(context.response, { error: 'unsupported_map_scope' },
            { statusCode: 400, cacheControl: 'no-store' });
          return true;
        }
        const pins = forceRefresh ? null : deps.readPreparedPins?.(context.searchParams);
        if (!pins || (snapshot !== null && pins.snapshot !== snapshot)) {
          sendPublicJson(context.response, { error: 'map_snapshot_unavailable' },
            { statusCode: 503, cacheControl: 'no-store' });
          return true;
        }
        sendPublicJson(context.response, pins, { cacheControl: 'no-store' });
        return true;
      }
      if (context.searchParams.get('mode') === 'my-day') {
        const allowed = new Set(['city','mode','limit','q','refs']);
        const limit=context.searchParams.get('limit');
        const q=context.searchParams.get('q')?.trim()||'';
        const refRaw=context.searchParams.get('refs')||'';
        const refs=refRaw?refRaw.split(','):[];
        const valid = city && (limit==='30'||limit==='500') && (!q||q.length>=2&&q.length<=100) && (!refs.length||refs.length<=100&&refs.every(x=>x.length>0&&x.length<=180)) && !(q&&refs.length) && (!q||limit==='30')
          && [...context.searchParams.keys()].every(k=>allowed.has(k)&&context.searchParams.getAll(k).length===1);
        if (!valid || !deps.readCommittedPlaces) {
          sendPublicJson(context.response,{error:'my_day_city_scope_missing'},{statusCode:404,cacheControl:'no-store'});
          return true;
        }
        const result=deps.readCommittedPlaces(city!);
        if(result.status!=='ready'){
          sendPublicJson(context.response,{error:'my_day_city_snapshot_unavailable'},{statusCode:result.status==='unavailable'?503:404,cacheControl:'no-store'});
          return true;
        }
        context.response.setHeader('X-Catalog-Epoch',result.epoch);
        sendPublicJson(context.response,buildMyDayCityPlaces(result.slice.cards.map(card=>card.row),{limit:limit==='500'?500:30,query:q,refs}),{cacheControl:'no-store'});
        return true;
      }
      const page = context.searchParams.get('page') ?? '1';
      const type = context.searchParams.get('type') || '';
      const subtype = context.searchParams.get('subtype') || '';
      const routeType = !type && !subtype ? 'all' : Object.entries(placeRouteFilters).find(([, pair]) => pair[0] === type && pair[1] === subtype)?.[0];
      const placeList = routeType && city && context.searchParams.get('limit') === '24' && context.searchParams.get('counts') === '0'
        && /^[1-9][0-9]{0,3}$/.test(page) && Number(page) <= 1000
        && [...context.searchParams.keys()].every(key => ['city', 'limit', 'counts', 'page', 'type', 'subtype'].includes(key)
          && context.searchParams.getAll(key).length === 1);
      if (placeList && city && deps.readCommittedPlaces) {
        const result = deps.readCommittedPlaces(city, routeType);
        if (result.status === 'unavailable') {
          sendPublicJson(context.response, { error: 'places_snapshot_unavailable' },
            { statusCode: 503, cacheControl: 'no-store' });
          return true;
        }
        if (result.status === 'ready') {
          const { slice } = result;
          const pagination = paginateVenueCatalogItems(slice.cards.map(card => card.row),
            { cursor: '', limit: 24, page: Number(page) });
          context.response.setHeader('X-Catalog-Epoch', result.epoch);
          sendPublicJson(context.response, {
            generatedAt: slice.generatedAt, total: slice.total, venues: pagination.page,
            nextCursor: pagination.nextCursor, hasMore: pagination.hasMore, limit: 24, page: pagination.pageIndex,
            countsPending: slice.countsPending, stats: slice.stats,
          }, { cacheControl: 'no-store' });
          return true;
        }
      }
      if (forceRefresh) deps.invalidatePublicVenues?.();
      sendPublicJson(context.response, await deps.buildVenues(context.searchParams, forceRefresh));
      return true;
    }
    if (pathname === '/api/public/venues/event-counts') {
      const raw = String(context.searchParams.get('ids') || '').trim();
      const ids = raw
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
        .slice(0, 100);
      if (!deps.buildVenueEventCounts) {
        sendPublicJson(context.response, { error: 'unavailable' }, { statusCode: 503 });
        return true;
      }
      sendPublicJson(context.response, await deps.buildVenueEventCounts(ids));
      return true;
    }
    if (pathname === '/api/public/venues/map-tip') {
      const tipId = String(context.searchParams.get('id') || context.searchParams.get('slug') || '').trim();
      const tip = await deps.buildVenueMapTip(tipId);
      if (!tip) {
        sendPublicJson(context.response, { error: 'not_found' }, { statusCode: 404 });
        return true;
      }
      sendPublicJson(context.response, { tip });
      return true;
    }
    const match = matchPath(pathname, /^\/api\/public\/venues\/([^/]+)$/);
    if (!match?.[0]) return false;
    const venue = await deps.buildVenue(match[0], forceRefresh);
    if (!venue) {
      // Never 200+null: web generateMetadata treats thrown cache-miss as HTTP 500.
      sendPublicJson(context.response, { error: 'not_found' }, { statusCode: 404 });
      return true;
    }
    sendPublicJson(context.response, venue);
    return true;
  };
}
