/**
 * DAIBILET Lite (Events read path): wire types of the compact city projections.
 *
 * A generation is a frozen copy of the catalog Events surface for one snapshot:
 * per-city rows that already carry the public list card plus the minimum keys the
 * catalog pipeline needs to filter, rank and count facets. The public reader never
 * parses the full catalog DTO (`public-catalog-dto.json`) per request.
 */
import { createHash } from 'node:crypto';
import type {
  CatalogListLabel,
  CatalogTaxonomyLabel,
  PublicCatalogListItemDto,
} from '@daibilet/contracts/public';
import type { TimeBucket } from './types/common.js';

export function liteEventsSha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export const LITE_EVENTS_CITY_SCHEMA = 'daibilet-lite-events-city-v4';
export const LITE_EVENTS_FACETS_SCHEMA = 'daibilet-lite-events-facets-v4';
export const LITE_EVENTS_MANIFEST_SCHEMA = 'daibilet-lite-events-manifest-v4';

/**
 * Compact session projection: only the fields `matchesCatalogQuery`,
 * `sortCatalogSessions` and `buildConditionalCatalogFacets` read. The card
 * (description, slots with physical ids, purchase fields) lives in `item`.
 *
 * `upcomingSlots` keeps the whole hydrated slot list but startsAt only, so date
 * presets count exactly the same slots as the R2 path.
 *
 * `filterStartsAt` / `filterTimeBucket` / `filterUpcomingSlots` carry the values
 * the R2 request path filters on. R2 filters the snapshot rows *before* it
 * hydrates the card slot preview (`hydrateCatalogBeforeRanking` runs after
 * `matchesCatalogQuery`), so when the producer projects hydrated rows the
 * snapshot inputs of those three fields must be kept for the date presets. A
 * field is stored only when the hydrated value differs; absent means "the row
 * value is also the filter value".
 */
export interface LiteCompactSession {
  id: string;
  slug?: string | null;
  groupKey?: string | null;
  sourceSlug?: string | null;
  title: string;
  city: string;
  citySlug?: string | null;
  sourceCitySlug?: string | null;
  destination: string;
  category: string;
  sourceCategory?: string | null;
  subcategories?: string[];
  tags: string[];
  catalogCategory?: CatalogTaxonomyLabel | null;
  catalogSubcategory?: CatalogTaxonomyLabel | null;
  catalogLists?: CatalogListLabel[];
  landingSlugs?: string[];
  ageLimit?: string | null;
  kind?: string | null;
  sourceStatus?: string | null;
  timeBucket: TimeBucket;
  timeZone?: string | null;
  startsAt: string;
  priceFrom?: number | null;
  venueId?: string | null;
  venue?: string;
  upcomingSlots: Array<{ startsAt: string }>;
  filterStartsAt?: string;
  filterTimeBucket?: TimeBucket;
  filterUpcomingSlots?: Array<{ startsAt: string }>;
  // --- precomputed facet index (schema v4, see lite-events-index.ts) ---
  destId: number;
  catId: number;
  subIds: number[];
  listIds: number[];
  landingRawIds: number[];
  landingLcIds: number[];
  catTokens: number[];
  tagTokens: number[];
  ageN: number;
  tzId: number;
  slotDays: number[];
  slotWeekends: number[];
  hasValidCandidate: boolean;
  evening: boolean;
  openDate: boolean;
}

/** Dictionary the numeric row keys point into (one per generation, stored in facets.json). */
export interface LiteEventsDict {
  destinations: string[];
  destinationRank: number[];
  categories: string[];
  categoryRank: number[];
  subcategories: string[];
  subcategoryRank: number[];
  lists: Array<{ key: string; title: string }>;
  listRank: number[];
  /** raw landing slug -> id (first appearance order) */
  landingRaw: Record<string, number>;
  /** lowercased trimmed landing slug -> id (first appearance order) */
  landingLc: Record<string, number>;
  landingSlugs: string[];
  landingLcRank: number[];
  landingTitles: string[];
  /** category/tag membership token -> id */
  tokens: Record<string, number>;
  timeZones: string[];
}

/** City document row: compact session + the precomputed public list card. */
export interface LiteEventRow extends LiteCompactSession {
  sessionCount?: number;
  manualLandingStatus?: string | null;
  imageUrl?: string | null;
  item: PublicCatalogListItemDto;
}

/** National row for the `cities` facet (counted against sibling filters only). */
export type LiteFacetRow = LiteCompactSession;

export interface LiteCityDocument {
  schema: typeof LITE_EVENTS_CITY_SCHEMA;
  generation: { sequence: number; builtAt: number };
  rows: LiteEventRow[];
}

export interface LiteFacetsDocument {
  schema: typeof LITE_EVENTS_FACETS_SCHEMA;
  generation: { sequence: number; builtAt: number };
  /** Dictionary for the numeric row keys; shipped with the national facet index. */
  dict: LiteEventsDict;
  rows: LiteFacetRow[];
}

export interface LiteEventsFileRef {
  file: string;
  sha256: string;
  bytes: number;
}

export interface LiteEventsCityRef extends LiteEventsFileRef {
  events: number;
}

export interface LiteEventsManifest {
  schema: typeof LITE_EVENTS_MANIFEST_SCHEMA;
  sequence: number;
  /**
   * Build time of the R2 snapshot this generation was projected from. The lease
   * can be renewed, this cannot: the reader rejects a generation whose *source*
   * is older than the allowed age, so an old snapshot cannot be republished as
   * fresh just by extending `validFrom`/`validUntil`.
   */
  sourceBuiltAt: number;
  builtAt: number;
  validFrom: number;
  validUntil: number;
  /** National facet index (`cities` facet of a city-scoped query). */
  facets: LiteEventsFileRef & { events: number };
  /** Query `city` key -> immutable city document. */
  cities: Record<string, LiteEventsCityRef>;
}

export interface LiteGenerationRef {
  sequence: number;
  manifestSha256: string;
  sourceBuiltAt: number;
  builtAt: number;
  validFrom: number;
  validUntil: number;
}

/** A generation the pointer no longer serves; `retiredAt` drives the prune grace window. */
export interface LiteRetiredGeneration {
  ref: LiteGenerationRef;
  retiredAt: number;
}

/**
 * Full identity of a generation: the sequence alone is not unique over time (a
 * rolled-back sequence can be reused by a careless publisher), so every cache and
 * every pointer comparison keys on `sequence` plus the manifest digest.
 */
export function liteGenerationIdentity(
  ref: Pick<LiteGenerationRef, 'sequence' | 'manifestSha256'>,
): string {
  return `${ref.sequence}|${ref.manifestSha256}`;
}

export interface LitePointer {
  version: 3;
  current: LiteGenerationRef | null;
  previous: LiteGenerationRef | null;
  retired: LiteRetiredGeneration[];
  /**
   * Highest sequence ever published into this directory. Monotonic: a rollback
   * moves `current` back but never lowers the watermark, so a rolled-back
   * sequence cannot be republished with different content.
   */
  watermark: number;
}

export function isLiteGenerationRef(value: unknown): value is LiteGenerationRef {
  if (!value || typeof value !== 'object') return false;
  const ref = value as Partial<LiteGenerationRef>;
  return (
    typeof ref.sequence === 'number' &&
    Number.isSafeInteger(ref.sequence) &&
    ref.sequence > 0 &&
    typeof ref.manifestSha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(ref.manifestSha256) &&
    typeof ref.sourceBuiltAt === 'number' &&
    Number.isFinite(ref.sourceBuiltAt) &&
    ref.sourceBuiltAt > 0 &&
    typeof ref.builtAt === 'number' &&
    Number.isFinite(ref.builtAt) &&
    ref.builtAt > 0 &&
    typeof ref.validFrom === 'number' &&
    Number.isFinite(ref.validFrom) &&
    typeof ref.validUntil === 'number' &&
    Number.isFinite(ref.validUntil) &&
    ref.validUntil > ref.validFrom
  );
}
