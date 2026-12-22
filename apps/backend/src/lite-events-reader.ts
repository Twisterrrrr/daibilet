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
import type { LiteCompactSession, LiteEventRow, LiteFacetRow } from './lite-events-types.js';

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

/**
 * Filter view of a compact row. R2 filters the snapshot rows before it hydrates
 * the card slot preview, so the date presets (`today`, `tomorrow`, `weekend`,
 * `evening`) must read the snapshot `startsAt`/`timeBucket`/`upcomingSlots` that
 * the producer kept in the `filter*` fields. Sorting and the card keep reading
 * the hydrated row values. The view is only built for date-preset queries; every
 * other predicate reads fields hydration never changes.
 */
function liteFilterView(row: LiteCompactSession): PublicSessionDto {
  if (row.filterStartsAt === undefined && row.filterTimeBucket === undefined && row.filterUpcomingSlots === undefined) {
    return row as unknown as PublicSessionDto;
  }
  const view: LiteCompactSession = { ...row };
  if (row.filterStartsAt !== undefined) view.startsAt = row.filterStartsAt;
  if (row.filterTimeBucket !== undefined) view.timeBucket = row.filterTimeBucket;
  if (row.filterUpcomingSlots !== undefined) view.upcomingSlots = row.filterUpcomingSlots;
  return view as unknown as PublicSessionDto;
}

export function readLiteEventsCatalog(input: ReadLiteEventsCatalogInput): PublicCatalogDto {
  const { query } = input;
  // Date presets are the only predicates hydration can change.
  const needsFilterView = Boolean(query.date) && query.date !== 'all';
  const view = (row: LiteCompactSession): PublicSessionDto =>
    (needsFilterView ? liteFilterView(row) : (row as unknown as PublicSessionDto));
  // Keep the temporary HP combo switch effective per request, as R2 does.
  const cityRows = input.cityRows.filter((row) => !isTemporaryHpComboListingExcluded(row as unknown as PublicSessionDto));
  const facetRows = input.facetRows.filter((row) => !isTemporaryHpComboListingExcluded(row as unknown as PublicSessionDto));
  const filtered = cityRows.filter((row) => matchesCatalogQuery(view(row), query, { date: false }));
  const citiesFacet = buildCatalogCitiesFacet(facetRows.map((row) => view(row)), query);

  return composeHydratedCatalogDto({
    byIds: false,
    // Facets are conditional: every dimension counts against sibling filters, so they
    // must see the same filter inputs as the matches (snapshot values for date presets).
    sourceSessions: cityRows.map((row) => view(row)),
    // Ranking, sorting and the card keep the hydrated row values.
    ranked: filtered as unknown as PublicSessionDto[],
    query,
    toItem: (session) => (session as unknown as LiteEventRow).item,
    citiesFacet,
  });
}
