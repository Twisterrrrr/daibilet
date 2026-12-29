import { sendJson, sendPublicJson } from './http.js';
import { type RouteContext } from './routing.js';
import { publicCatalogQuerySchema, type PublicCatalogQuery } from './types/schemas.js';
import type { PublicCatalogDto } from './types/public.js';
import type { TypedRouteHandler } from './validated-handler.js';
import { parseSearchParams, RequestValidationError } from './validation.js';
import { CATALOG_FILTER_PREVIEW_COUNT_PARAM, CATALOG_FILTER_PREVIEW_COUNT_VERSION, supportsCatalogFilterPreviewCount } from '@daibilet/contracts/catalog';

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
  cacheControl?: 'no-store';
  buildPublicCatalogCount: (query: PublicCatalogQuery, options?: { narrowDateCandidates?: boolean }) => Promise<{ total: number }>;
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

    if (context.searchParams.has(CATALOG_FILTER_PREVIEW_COUNT_PARAM)) {
      const params = new URLSearchParams(context.searchParams);
      const versions = params.getAll(CATALOG_FILTER_PREVIEW_COUNT_PARAM);
      params.delete(CATALOG_FILTER_PREVIEW_COUNT_PARAM);
      if (versions.length !== 1 || versions[0] !== CATALOG_FILTER_PREVIEW_COUNT_VERSION || !supportsCatalogFilterPreviewCount(params)) {
        throw new RequestValidationError([{path: CATALOG_FILTER_PREVIEW_COUNT_PARAM, message: 'Unsupported catalog filter preview'}]);
      }
      const query = parseSearchParams(publicCatalogQuerySchema, params);
      sendPublicJson(context.response, await deps.buildPublicCatalogCount(query, { narrowDateCandidates: true }), { cacheControl: 'no-store' });
      return true;
    }

    const refresh = context.searchParams.get('refresh') === '1';
    if (refresh) deps.invalidatePublicCatalog?.();

    const query = parseSearchParams(publicCatalogQuerySchema, context.searchParams);
    const payload = await deps.buildPublicCatalog(query);
    if (refresh) sendJson(context.response, payload);
    else sendPublicJson(context.response, payload, deps.cacheControl ? { cacheControl: deps.cacheControl } : undefined);
    return true;
  };
}
