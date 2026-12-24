/**
 * DAIBILET Lite (Events read path): request evaluation over compact city rows.
 *
 * The generation rows carry the precomputed facet keys (see lite-events-index.ts),
 * so a request evaluates the compiled predicate and counts integer ids instead of
 * running `matchesCatalogQuery`, `pickCatalogSubcategories` and `Intl` date math per
 * row. Ordering, page window and the card stay the R2 ones: `sortCatalogSessions`,
 * `orderHydratedCatalogPage`, `resolveCatalogPageWindow` and the precomputed
 * `toPublicCatalogListItem` output.
 *
 * Facet semantics mirror `buildConditionalCatalogFacets`: each dimension counts
 * against sibling filters only, and `cities` is counted over the national index.
 */
import {
  orderHydratedCatalogPage,
  resolveCatalogPageWindow,
  sortCatalogSessions,
} from './public-catalog.dto.js';
import { compileLiteQuery, validateFacetRowsAgainstCityRows, validateLiteFilterRows } from './lite-events-index.js';
import { LiteEventsGenerationError } from './lite-events-generation.js';
import type { PublicCatalogDto, PublicSessionDto } from './types/public.js';
import type { PublicCatalogQuery } from './types/schemas.js';
import type { LiteEventRow, LiteEventsDict, LiteFacetRow, LiteFilterFields } from './lite-events-types.js';
import type { CatalogListLabel } from '@daibilet/contracts/public';

const PRICE_STEP_CANDIDATES = [500, 1000, 1500, 2000, 3000, 5000];
const DEFAULT_PRICE_STEPS = [1000, 2000, 3000];
const MIN_DISPLAY_PRICE_RUB = 100;
const NO_CITY_FACET_NAME = 'Не указан';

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
  /** Generation dictionary the numeric row keys point into. */
  dict?: LiteEventsDict;
  /** Clock used for date presets (tests inject it; production uses now). */
  now?: number;
}

/**
 * Counts by numeric key ordered exactly like R2 `countCatalogValues`: events
 * descending, then `value.localeCompare(other, 'ru')` over the entries in
 * first-appearance order (the Map preserves it). The comparator is the R2 one on
 * purpose: `localeCompare` treats Unicode-equivalent strings as equal (for example
 * a composed and a decomposed `й`), and only the same stable sort over the same
 * insertion order reproduces R2's tie order.
 */
function sortedCounts(
  counts: Map<number, number>,
  valueOf: (id: number) => string,
): Array<[number, number]> {
  return [...counts.entries()].sort(
    (left, right) => right[1] - left[1] || valueOf(left[0]).localeCompare(valueOf(right[0]), 'ru'),
  );
}

export function readLiteEventsCatalog(input: ReadLiteEventsCatalogInput): PublicCatalogDto {
  const { query, dict } = input;
  if (!dict || !Array.isArray(dict.destinations)) {
    // A generation without the index dictionary cannot be served from the compact
    // rows; the caller counts the error and stays on R2 (fail-closed).
    throw new LiteEventsGenerationError('document_corrupt', 'generation has no facet index dictionary');
  }
  // Strict dictionary + row index validation. Both are cached per parsed document,
  // so a corrupt or mismatched generation fails over to R2 once instead of
  // silently hiding cards or returning empty facets.
  validateLiteFilterRows(input.cityRows, dict, 'city');
  validateLiteFilterRows(input.facetRows, dict, 'facets');
  validateFacetRowsAgainstCityRows(input.cityRows, input.facetRows, dict);
  const now = input.now ?? Date.now();
  // The temporary HP combo switch is read once per request (R2 reads it per row).
  const hideHpCombo = String(process.env.DAIBILET_TEMP_HIDE_HP_COMBO ?? '') === '1';
  const excludedByHpCombo = (row: LiteFilterFields): boolean =>
    hideHpCombo && row.hpCombo;

  const predicates = compileLiteQuery(query, dict, now);

  // 1. Paged list: HP combo switch + every query predicate.
  const filtered: LiteEventRow[] = [];
  for (const row of input.cityRows) {
    if (excludedByHpCombo(row)) continue;
    if (predicates.filter(row)) filtered.push(row);
  }

  // 2. Facet dimensions: each counts against sibling filters only.
  const citiesCount = new Map<number, number>();
  for (const row of input.facetRows) {
    if (excludedByHpCombo(row)) continue;
    if (!predicates.filter(row)) continue;
    if (row.destId < 0) continue;
    citiesCount.set(row.destId, (citiesCount.get(row.destId) ?? 0) + 1);
  }
  const cities = sortedCounts(citiesCount, (id) => dict.destinations[id] ?? '')
    .map(([id, events]) => ({ name: dict.destinations[id] ?? '', events }))
    .filter((entry) => Boolean(entry.name) && entry.name !== NO_CITY_FACET_NAME && entry.events >= 1);

  const categoryCount = new Map<number, number>();
  const subcategoryCount = new Map<number, number>();
  const listCount = new Map<number, number>();
  const landingCount = new Map<number, number>();
  let maxPrice = Number.NaN;
  for (const row of input.cityRows) {
    if (excludedByHpCombo(row)) continue;
    if (predicates.ignoreCategory(row)) {
      if (row.catId >= 0) categoryCount.set(row.catId, (categoryCount.get(row.catId) ?? 0) + 1);
      for (const id of row.subIds) subcategoryCount.set(id, (subcategoryCount.get(id) ?? 0) + 1);
      for (const id of row.listIds) listCount.set(id, (listCount.get(id) ?? 0) + 1);
    }
    if (predicates.ignoreLanding(row)) {
      for (const id of row.landingRawIds) landingCount.set(id, (landingCount.get(id) ?? 0) + 1);
    }
    if (predicates.ignorePrice(row)) {
      const price = row.priceFrom;
      if (price != null && Number.isFinite(price) && price >= MIN_DISPLAY_PRICE_RUB) {
        if (!Number.isFinite(maxPrice) || price > maxPrice) maxPrice = price;
      }
    }
  }

  const categories = sortedCounts(categoryCount, (id) => dict.categories[id] ?? '')
    .map(([id, events]) => ({ name: dict.categories[id] ?? '', events }))
    .filter((entry) => entry.events >= 1);
  const subcategories = sortedCounts(subcategoryCount, (id) => dict.subcategories[id] ?? '')
    .map(([id, events]) => ({ name: dict.subcategories[id] ?? '', events }))
    .filter((entry) => entry.name.length <= 32 && entry.events >= 1)
    .slice(0, 24);
  const catalogLists = sortedCounts(listCount, (id) => `${dict.lists[id]?.key ?? ''}\u0000${dict.lists[id]?.title ?? ''}`).map(([id, events]) => ({
    key: (dict.lists[id]?.key ?? '') as CatalogListLabel['key'],
    title: dict.lists[id]?.title ?? '',
    events,
  }));
  const landings = sortedCounts(landingCount, (id) => dict.landingSlugs[id] ?? '')
    .map(([id, events]) => ({ slug: dict.landingSlugs[id] ?? '', title: dict.landingTitles[id] ?? '', events }))
    .filter((entry) => entry.events >= 1);
  const priceSteps = (() => {
    if (!Number.isFinite(maxPrice)) return DEFAULT_PRICE_STEPS;
    const candidates = PRICE_STEP_CANDIDATES.filter((price) => price <= maxPrice);
    return candidates.length ? candidates : DEFAULT_PRICE_STEPS;
  })();

  // 3. Ranking, page window and cards: exactly the R2 pipeline.
  const sortKey = query.sort || 'time';
  const sorted = sortCatalogSessions(filtered as unknown as PublicSessionDto[], sortKey, query);
  const total = sorted.length;
  const { limit, offset } = resolveCatalogPageWindow(query, total, false);
  const pageRows = sorted.slice(offset, offset + limit);
  const orderedPage = orderHydratedCatalogPage(pageRows, sortKey);
  const items = orderedPage.map((session) => (session as unknown as LiteEventRow).item);

  return {
    generatedAt: new Date().toISOString(),
    total,
    offset,
    limit,
    hasMore: offset + items.length < total,
    items,
    facets: {
      cities,
      categories,
      subcategories,
      catalogLists,
      landings,
      priceSteps,
    },
  };
}
