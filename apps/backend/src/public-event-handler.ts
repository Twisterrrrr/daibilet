import { sendPublicJson } from './http.js';
import { matchPath, type RouteContext } from './routing.js';
import type { PublicEventPageDto } from './types/public.js';
import type { TypedRouteHandler } from './validated-handler.js';
import { parsePublicEventPagination, type PublicEventPagination, type PublicEventSchedulePage } from './public-event-pagination.js';

export interface PublicEventHandlerDependencies {
  buildPublicEventSchedule?: (slugOrId: string, pagination: PublicEventPagination) => Promise<PublicEventSchedulePage | null>;
  buildPublicEvent: (
    slugOrId: string,
    forceRefresh?: boolean,
    pagination?: PublicEventPagination,
  ) => Promise<PublicEventPageDto | null>;
}

export function createPublicEventRouteHandler(
  deps: PublicEventHandlerDependencies,
): TypedRouteHandler {
  return async (context: RouteContext) => {
    if (context.method !== 'GET') return false;
    // This collection endpoint is handled by the legacy router. Do not parse
    // "freshness" as an event slug and turn the sitemap data request into 404.
    if (context.pathname === '/api/public/events/freshness') return false;
    const match = matchPath(context.pathname, /^\/api\/public\/events\/([^/]+)$/);
    if (!match?.[0]) return false;
    const pagination = parsePublicEventPagination(context.searchParams);
    const scheduleBuilder = context.searchParams.get('view') === 'schedule-v1' ? deps.buildPublicEventSchedule : undefined;
    const payload = scheduleBuilder
      ? await scheduleBuilder(match[0], pagination)
      : await deps.buildPublicEvent(match[0], context.searchParams.get('refresh') === '1', pagination);
    if (!payload) {
      // Never 200+null: web generateMetadata treats thrown cache-miss as HTTP 500.
      sendPublicJson(context.response, { error: 'not_found' }, { statusCode: 404, cacheControl: 'no-store' });
      return true;
    }
    sendPublicJson(context.response, payload, scheduleBuilder ? { cacheControl: 'no-store' } : undefined);
    return true;
  };
}
