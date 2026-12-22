/**
 * DAIBILET Lite (Events read path): request evaluation over compact city rows.
 *
 * The reader composes the response through the same functions the R2 catalog
 * path uses (`matchesCatalogQuery`, `sortCatalogSessions`,
 * `orderHydratedCatalogPage`, `buildConditionalCatalogFacets`), so the ordering,
 * prices, availability, physical slot ids and TC/TEP purchase fields are the
 * precomputed R2 values. Only the `cities` facet is counted over the national
 * compact index, as R2 counts it against sibling filters only.
 */
import {
  buildCatalogCitiesFacet,
  composeHydratedCatalogDto,
  matchesCatalogQuery,
} from './public-catalog.dto.js';
import { isTemporaryHpComboListingExcluded } from './public-catalog-exclusions.js';
import type { PublicCatalogDto, PublicSessionDto } from './types/public.js';
import type { PublicCatalogQuery } from './types/schemas.js';
import type { LiteEventRow, LiteFacetRow } from './lite-events-types.js';

export type LiteEventsFallbackReason = 'city-required' | 'ids' | 'search' | 'date-range' | 'refresh';

export type LiteEventsQuerySupport =
  | { supported: true; city: string }
  | { supported: false; reason: LiteEventsFallbackReason };

/**
 * Frozen surface of the Lite reader inside the Events route: a city-scoped
 * catalog query without id lookup, text search, explicit date range or refresh.
 * Everything else stays on R2 (and is counted as a fallback).
 */
export function classifyLiteEventsQuery(query: PublicCatalogQuery): LiteEventsQuerySupport {
  if (query.refresh === 1) return { supported: false, reason: 'refresh' };
  if (query.ids?.length) return { supported: false, reason: 'ids' };
  if (String(query.q ?? '').trim()) return { supported: false, reason: 'search' };
  if (query.from || query.to) return { supported: false, reason: 'date-range' };
  const city = String(query.city ?? '').trim();
  if (!city || city.toLowerCase() === 'all') return { supported: false, reason: 'city-required' };
  return { supported: true, city };
}

export interface ReadLiteEventsCatalogInput {
  query: PublicCatalogQuery;
  /** Rows of the requested city document (`[]` when the city key is unknown). */
  cityRows: LiteEventRow[];
  /** National compact index used for the `cities` facet only. */
  facetRows: LiteFacetRow[];
}

export function readLiteEventsCatalog(input: ReadLiteEventsCatalogInput): PublicCatalogDto {
  const { query } = input;
  // Keep the temporary HP combo switch effective per request, as R2 does.
  const cityRows = input.cityRows.filter((row) => !isTemporaryHpComboListingExcluded(row as unknown as PublicSessionDto));
  const facetRows = input.facetRows.filter((row) => !isTemporaryHpComboListingExcluded(row as unknown as PublicSessionDto));
  const sourceSessions = cityRows as unknown as PublicSessionDto[];
  const filtered = sourceSessions.filter((session) => matchesCatalogQuery(session, query, { date: false }));
  const citiesFacet = buildCatalogCitiesFacet(facetRows as unknown as PublicSessionDto[], query);

  return composeHydratedCatalogDto({
    byIds: false,
    sourceSessions,
    ranked: filtered,
    query,
    toItem: (session) => (session as unknown as LiteEventRow).item,
    citiesFacet,
  });
}
