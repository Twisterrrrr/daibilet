import { sendPublicJson } from './http.js';
import type { RouteContext } from './routing.js';
import type { PublicSearchDto, PublicSearchResultsDto } from './public-search.dto.js';
import type { TypedRouteHandler } from './validated-handler.js';

export interface PublicSearchHandlerDependencies {
  buildSearch: (searchParams: URLSearchParams) => Promise<PublicSearchDto>;
  buildResults: (searchParams: URLSearchParams) => Promise<PublicSearchResultsDto>;
}

export function createPublicSearchRouteHandler(
  deps: PublicSearchHandlerDependencies,
): TypedRouteHandler {
  return async (context: RouteContext) => {
    if (context.method !== 'GET') return false;
    if (context.pathname === '/api/public/search') {
      sendPublicJson(context.response, await deps.buildSearch(context.searchParams));
      return true;
    }
    if (context.pathname === '/api/public/search/results') {
      sendPublicJson(context.response, await deps.buildResults(context.searchParams));
      return true;
    }
    return false;
  };
}
