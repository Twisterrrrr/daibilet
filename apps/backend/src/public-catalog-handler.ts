import { sendJson, sendPublicJson } from './http.js';
import { type RouteContext } from './routing.js';
import { publicCatalogQuerySchema, type PublicCatalogQuery } from './types/schemas.js';
import type { PublicCatalogDto } from './types/public.js';
import type { TypedRouteHandler } from './validated-handler.js';
import { parseSearchParams } from './validation.js';

export interface PublicCatalogHandlerDependencies {
  buildPublicCatalog: (query: PublicCatalogQuery) => Promise<PublicCatalogDto>;
  buildCityPublicCatalog?: (query: PublicCatalogQuery) => Promise<PublicCatalogDto | null>;
  invalidatePublicCatalog?: () => void;
}

export function createPublicCatalogRouteHandler(
  deps: PublicCatalogHandlerDependencies,
): TypedRouteHandler {
  return async (context: RouteContext) => {
    if (context.route !== 'GET /api/public/events') return false;

    const refresh = context.searchParams.get('refresh') === '1';
    if (refresh) deps.invalidatePublicCatalog?.();

    const query = parseSearchParams(publicCatalogQuerySchema, context.searchParams);
    const cityPayload = query.city && query.city !== 'all' && !refresh && deps.buildCityPublicCatalog
      ? await deps.buildCityPublicCatalog(query)
      : null;
    const payload = cityPayload || await deps.buildPublicCatalog(query);
    if (refresh) sendJson(context.response, payload);
    else sendPublicJson(context.response, payload);
    return true;
  };
}
