import { sendJson, sendPublicJson } from './http.js';
import { type RouteContext } from './routing.js';
import { publicCatalogQuerySchema, type PublicCatalogQuery } from './types/schemas.js';
import type { PublicCatalogDto } from './types/public.js';
import type { TypedRouteHandler } from './validated-handler.js';
import { parseSearchParams, RequestValidationError } from './validation.js';
import { isNewYearScheduleDay } from '@daibilet/contracts/catalog';
import { LandingScheduleGenerationMismatch, LandingScheduleLimitExceeded } from './landing-preview-schedule.js';

// Keep the v1 selector bounded to the current static sitemap cohort. Updating
// Web's priority/pilot city list requires a coordinated API contract change.
const sitemapCatalogCountCities = new Set([
  'moscow', 'saint-petersburg', 'kazan', 'ekaterinburg',
  'kaliningrad', 'nizhny-novgorod', 'perm',
]);

const sitemapCatalogCountQuerySchema = publicCatalogQuerySchema.pick({
  city: true,
  date: true,
  minPrice: true,
  maxPrice: true,
  sort: true,
}).strict().refine((query) => {
  if (query.city && !sitemapCatalogCountCities.has(query.city)) return false;
  const { date, minPrice, maxPrice, sort } = query;
  // v1 supports only the five static.xml collection intents. A newly added
  // intent must explicitly extend the API contract, not silently change XML.
  if (date === 'weekend') return sort === 'popular' && minPrice == null && maxPrice == null;
  if (date === 'evening') return sort === 'time' && minPrice == null && maxPrice == null;
  if (date != null) return false;
  if (sort === 'popular') return minPrice === 0 && maxPrice === 0;
  if (sort === 'price_asc') return minPrice == null && maxPrice === 2000;
  return sort === 'time' && minPrice == null && maxPrice == null;
}, { message: 'Unsupported static sitemap collection query' });

export interface PublicCatalogHandlerDependencies {
  buildPublicCatalog: (query: PublicCatalogQuery) => Promise<PublicCatalogDto>;
  invalidatePublicCatalog?: () => void;
  buildPublicCatalogCount: (query: PublicCatalogQuery) => Promise<{ total: number }>;
}

export function createPublicCatalogRouteHandler(
  deps: PublicCatalogHandlerDependencies,
): TypedRouteHandler {
  return async (context: RouteContext) => {
    const isCount = context.route === 'GET /api/public/catalog/sitemap-count/v1';
    if (!isCount && context.route !== 'GET /api/public/events') return false;

    if (isCount) {
      const query = parseSearchParams(sitemapCatalogCountQuerySchema, context.searchParams);
      const count = await deps.buildPublicCatalogCount(query);
      sendPublicJson(context.response, count, { cacheControl: 'no-store' });
      return true;
    }

    const refresh = context.searchParams.get('refresh') === '1';
    const query = parseSearchParams(publicCatalogQuerySchema, context.searchParams);
    const scheduleKeys = new Set(['landing', 'landingSchedule', 'limit', 'offset', 'from', 'to', 'scheduleGeneration', 'scheduleEncoding']);
    if (query.landingSchedule === 1 && (
      query.landing !== 'new-year' || !isNewYearScheduleDay(query.from) ||
      !isNewYearScheduleDay(query.to) || query.from > query.to ||
      Array.from(context.searchParams).some(([key]) => !scheduleKeys.has(key) || context.searchParams.getAll(key).length !== 1)
    )) {
      throw new RequestValidationError([{ path: 'landingSchedule', message: 'Expected a bounded New Year calendar window' }]);
    }
    if (refresh) deps.invalidatePublicCatalog?.();
    let payload: PublicCatalogDto;
    try {
      payload = await deps.buildPublicCatalog(query);
    } catch (error) {
      if (query.landingSchedule === 1 && error instanceof LandingScheduleGenerationMismatch) {
        sendPublicJson(context.response, { error: 'landing_schedule_generation_mismatch' }, { statusCode: 503, cacheControl: 'no-store' });
        return true;
      }
      if (query.landingSchedule !== 1 || !(error instanceof LandingScheduleLimitExceeded)) throw error;
      sendPublicJson(context.response, { error: 'landing_schedule_budget_exceeded' }, { statusCode: 503, cacheControl: 'no-store' });
      return true;
    }
    if (refresh) sendJson(context.response, payload);
    else if (query.landingSchedule === 1) sendPublicJson(context.response, payload, { cacheControl: 'no-store' });
    else sendPublicJson(context.response, payload);
    return true;
  };
}
