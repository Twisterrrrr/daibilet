import { parseLandingScheduleDay } from './public-landing-page-sessions.js';
import { sendPublicJson } from './http.js';
import { matchPath, type RouteContext } from './routing.js';
import type { TypedRouteHandler } from './validated-handler.js';

export interface PublicHomeLandingHandlerDependencies {
  buildHome: (forceRefresh?: boolean) => Promise<unknown>;
  buildHomePreview: (forceRefresh?: boolean) => Promise<unknown>;
  buildLanding: (slug: string, forceRefresh?: boolean, city?: string, scheduleDay?: string) => Promise<unknown>;
  buildLandingsCatalog: (searchParams: URLSearchParams, forceRefresh?: boolean) => Promise<unknown>;
  invalidateCaches: (reason: string) => void;
}

export function createPublicHomeLandingRouteHandler(
  deps: PublicHomeLandingHandlerDependencies,
): TypedRouteHandler {
  return async (context: RouteContext) => {
    if (context.method !== 'GET') return false;

    if (context.pathname === '/api/public/home') {
      const refresh = context.searchParams.get('refresh') === '1';
      if (refresh) deps.invalidateCaches('public home refresh');
      sendPublicJson(context.response, await deps.buildHome(refresh));
      return true;
    }

    if (context.pathname === '/api/public/home/preview') {
      const refresh = context.searchParams.get('refresh') === '1';
      if (refresh) deps.invalidateCaches('public home preview refresh');
      sendPublicJson(context.response, await deps.buildHomePreview(refresh));
      return true;
    }

    if (context.pathname === '/api/public/landings-catalog') {
      sendPublicJson(context.response, await deps.buildLandingsCatalog(context.searchParams));
      return true;
    }

    const landing = matchPath(context.pathname, /^\/api\/public\/landings\/([^/]+)$/);
    if (landing) {
      const cityRaw = String(context.searchParams.get('city') || '').trim().toLowerCase();
      const city = cityRaw && cityRaw !== 'all' ? cityRaw : '';
      if (context.searchParams.has('on')) {
        const scheduleDay = parseLandingScheduleDay(context.searchParams.get('on'));
        if (!scheduleDay || context.searchParams.getAll('on').length !== 1) {
          sendPublicJson(context.response, { error: 'invalid_landing_schedule_day' }, { statusCode: 400, cacheControl: 'no-store' });
          return true;
        }
        const payload = await deps.buildLanding(landing[0]!, false, city, scheduleDay);
        if (!payload || typeof payload !== 'object') {
          sendPublicJson(context.response, { error: 'landing_not_found' }, { statusCode: 404, cacheControl: 'no-store' });
          return true;
        }
        sendPublicJson(context.response, { ...payload, scheduleDay }, { cacheControl: 'no-store' });
        return true;
      }
      const payload = await deps.buildLanding(landing[0]!, false, city);
      sendPublicJson(context.response, payload);
      return true;
    }

    return false;
  };
}
