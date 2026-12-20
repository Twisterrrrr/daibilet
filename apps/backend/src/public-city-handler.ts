import { sendPublicJson } from './http.js';
import { CitySnapshotUnavailable } from './public-city-readiness.js';
import { matchPath, type RouteContext } from './routing.js';
import type { PublicCityPageDto } from './types/public.js';
import type { PublicDestinationsDto } from './public-city.dto.js';
import type { TypedRouteHandler } from './validated-handler.js';

export interface PublicCityHandlerDependencies {
  buildDestinations: (forceRefresh?: boolean) => Promise<PublicDestinationsDto>;
  buildCity: (slugOrId: string, forceRefresh?: boolean) => Promise<PublicCityPageDto | null>;
}

export function createPublicCityRouteHandler(
  deps: PublicCityHandlerDependencies,
): TypedRouteHandler {
  return async (context: RouteContext) => {
    if (context.method !== 'GET') return false;
    const forceRefresh = context.searchParams.get('refresh') === '1';
    if (context.pathname === '/api/public/destinations') {
      sendPublicJson(context.response, await deps.buildDestinations(forceRefresh));
      return true;
    }
    const match = matchPath(context.pathname, /^\/api\/public\/cities\/([^/]+)$/);
    if (!match?.[0]) return false;
    let city: PublicCityPageDto | null;
    try {
      city = await deps.buildCity(match[0], forceRefresh);
    } catch (error) {
      if (!(error instanceof CitySnapshotUnavailable)) throw error;
      sendPublicJson(context.response, { error: 'city_snapshot_unavailable' },
        { statusCode: 503, cacheControl: 'no-store' });
      return true;
    }
    if (!city) {
      // Never 200+null: web generateMetadata treats thrown cache-miss as HTTP 500.
      sendPublicJson(context.response, { error: 'not_found' }, { statusCode: 404 });
      return true;
    }
    sendPublicJson(context.response, city);
    return true;
  };
}
