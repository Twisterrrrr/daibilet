/**
 * DAIBILET Lite (Events read path): wire types of the compact city projections.
 *
 * A generation is a frozen copy of the catalog Events surface for one snapshot:
 * per-city rows that already carry the public list card plus the minimum keys the
 * catalog pipeline needs to filter, rank and count facets. The public reader never
 * parses the full catalog DTO (`public-catalog-dto.json`) per request.
 */
import { createHash } from 'node:crypto';
import type { PublicCatalogListItemDto } from '@daibilet/contracts/public';

export function liteEventsSha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export const LITE_EVENTS_CITY_SCHEMA = 'daibilet-lite-events-city-v6';
export const LITE_EVENTS_FACETS_SCHEMA = 'daibilet-lite-events-facets-v6';
export const LITE_EVENTS_MANIFEST_SCHEMA = 'daibilet-lite-events-manifest-v6';

/**
 * Compact session projection: only the fields `matchesCatalogQuery`,
 * `sortCatalogSessions` and `buildConditionalCatalogFacets` read. The card
 * (description, slots with physical ids, purchase fields) lives in `item`.
 *
 * R2 filters the snapshot rows *before* it hydrates the card slot preview
 * (`hydrateCatalogBeforeRanking` runs after `matchesCatalogQuery`), so the two
 * sources are kept apart on purpose: every date-filter field (`filterStartsAt`,
 * `slotDays`, `slotWeekends`, `hasValidCandidate`, `evening`, `startHour`,
 * `openDate`) is derived from the snapshot row, while the card (`item`) and the
 * ranking values come from the hydrated row. Hydration may move the primary slot
 * to another time of day, so the card's `timeBucket` is *not* a witness for
 * `evening`; the witness is the snapshot's own start instant (`filterStartsAt`),
 * from which `startHour`, `evening` and the first `slotDays` entry are
 * recomputed on load.
 */
/**
 * Fields every Lite row carries: the precomputed facet keys (schema v6, see
 * lite-events-index.ts) plus the raw values the request still compares
 * (`destination` for the destination filter, `priceFrom` for price filters and
 * ranking). Everything the R2 predicate derives per row (date preset days,
 * subcategory labels, tokens, age, landing ids, HP combo flag) is already
 * resolved here, so a request evaluates integer comparisons only.
 */
export interface LiteFilterFields {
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
  /**
   * `startsAt` of the snapshot row exactly as R2 filtered on it (`''` when the
   * snapshot had none). Source fact for the date-filter fields: `startHour`,
   * `evening` and the primary `slotDays` entry are recomputed from it.
   */
  filterStartsAt: string;
  slotDays: number[];
  slotWeekends: number[];
  hasValidCandidate: boolean;
  /** `timeBucket` of the snapshot row: the value R2's `evening` preset reads. */
  evening: boolean;
  /**
   * Local hour (0..23) of `filterStartsAt` in the row timezone, `-1` when that
   * instant is absent or unparseable. Derived from `filterStartsAt`, never from
   * the hydrated card.
   */
  startHour: number;
  openDate: boolean;
  hpCombo: boolean;
  destination: string;
  priceFrom?: number | null;
}

/** City document row: the fields ranking reads + the precomputed public list card. */
export interface LiteEventRow extends LiteFilterFields {
  id: string;
  title: string;
  startsAt: string;
  sessionCount?: number;
  manualLandingStatus?: string | null;
  landingSlugs?: string[];
  kind?: string | null;
  sourceStatus?: string | null;
  imageUrl?: string | null;
  item: PublicCatalogListItemDto;
}

/** National row for the `cities` facet: only the fields that facet evaluates. */
export type LiteFacetRow = LiteFilterFields;

/** Dictionary the numeric row keys point into (one per generation, stored in facets.json). */
export interface LiteEventsDict {
  destinations: string[];
  categories: string[];
  subcategories: string[];
  lists: Array<{ key: string; title: string }>;
  /** raw landing slug -> id (first appearance order) */
  landingRaw: Record<string, number>;
  /** lowercased trimmed landing slug -> id (first appearance order) */
  landingLc: Record<string, number>;
  landingSlugs: string[];
  landingTitles: string[];
  /** category/tag membership token -> id */
  tokens: Record<string, number>;
  timeZones: string[];
}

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

export type LiteDictInspection =
  | { ok: true; maxLandingLc: number; maxToken: number }
  | { ok: false; reason: string };

function denseIdProblem(table: unknown, label: string): { reason: string } | { max: number } {
  if (!table || typeof table !== 'object' || Array.isArray(table)) return { reason: `${label} must be a map` };
  const entries = Object.entries(table as Record<string, unknown>);
  const seen = new Array<boolean>(entries.length).fill(false);
  let max = -1;
  for (const [key, raw] of entries) {
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) {
      return { reason: `${label} id for ${key} is not a non-negative integer` };
    }
    if (seen[raw]) return { reason: `${label} id ${raw} is duplicated` };
    seen[raw] = true;
    if (raw > max) max = raw;
  }
  for (let id = 0; id <= max; id += 1) {
    if (!seen[id]) return { reason: `${label} id space has a gap at ${id}` };
  }
  return { max };
}

function stringArrayProblem(value: unknown, label: string): string | null {
  if (!Array.isArray(value)) return `${label} must be an array`;
  for (const entry of value) {
    if (typeof entry !== 'string') return `${label} must contain strings only`;
  }
  return null;
}

/**
 * Structural inspection of the generation index dictionary. Returns a reason
 * instead of throwing, so both the store (which maps it to `document_corrupt`)
 * and the reader can use it without importing each other. Kept free of runtime
 * imports: the DOT stand loads this module standalone.
 */
/**
 * A row timezone must be a real IANA zone: `todayDays` and the card labels are
 * derived from it, so a made-up zone name would silently shift every date preset.
 * Validated once per dictionary (cached), not per request.
 */
const knownTimeZones = new Map<string, boolean>();

function isKnownTimeZone(zone: string): boolean {
  const cached = knownTimeZones.get(zone);
  if (cached !== undefined) return cached;
  let ok = false;
  if (zone) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: zone });
      ok = true;
    } catch {
      ok = false;
    }
  }
  knownTimeZones.set(zone, ok);
  return ok;
}

export function inspectLiteEventsDict(dict: unknown): LiteDictInspection {
  if (!dict || typeof dict !== 'object' || Array.isArray(dict)) {
    return { ok: false, reason: 'dictionary is missing' };
  }
  const source = dict as Partial<LiteEventsDict>;
  for (const label of ['destinations', 'categories', 'subcategories', 'landingSlugs', 'landingTitles', 'timeZones'] as const) {
    const problem = stringArrayProblem(source[label], label);
    if (problem) return { ok: false, reason: problem };
  }
  if (!source.destinations!.length) return { ok: false, reason: 'destinations must not be empty' };
  if (!source.timeZones!.length) return { ok: false, reason: 'timeZones must not be empty' };
  for (const zone of source.timeZones!) {
    if (!isKnownTimeZone(zone)) return { ok: false, reason: `timeZones carries an unknown zone "${zone}"` };
  }
  if (source.landingSlugs!.length !== source.landingTitles!.length) {
    return { ok: false, reason: 'landingTitles must align with landingSlugs' };
  }
  if (!Array.isArray(source.lists)) return { ok: false, reason: 'lists must be an array' };
  for (const entry of source.lists) {
    if (!entry || typeof entry !== 'object' || typeof entry.key !== 'string' || typeof entry.title !== 'string') {
      return { ok: false, reason: 'lists entries must carry a key and a title' };
    }
  }
  if (!source.landingRaw || typeof source.landingRaw !== 'object' || Array.isArray(source.landingRaw)) {
    return { ok: false, reason: 'landingRaw must be a map' };
  }
  for (const raw of Object.values(source.landingRaw)) {
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0 || raw >= source.landingSlugs!.length) {
      return { ok: false, reason: 'landingRaw refers to an unknown landing slug' };
    }
  }
  const landingLc = denseIdProblem(source.landingLc, 'landingLc');
  if ('reason' in landingLc) return { ok: false, reason: landingLc.reason };
  const tokens = denseIdProblem(source.tokens, 'tokens');
  if ('reason' in tokens) return { ok: false, reason: tokens.reason };
  const landingProblem = landingMapProblem(source.landingSlugs!, source.landingRaw, source.landingLc!);
  if (landingProblem) return { ok: false, reason: landingProblem };
  return { ok: true, maxLandingLc: landingLc.max, maxToken: tokens.max };
}

/**
 * `landingRaw` / `landingLc` are lookup maps for the request-time landing
 * filters and are built straight from `landingSlugs`: raw ids are the slug
 * positions, lowercased ids follow the first-appearance order of the distinct
 * lowercased slugs. Emptied or shuffled maps would make a landing filter select
 * the wrong rows, so the three must stay exact inverses of each other.
 */
function landingMapProblem(
  slugs: string[],
  landingRaw: Record<string, number>,
  landingLc: Record<string, number>,
): string | null {
  const rawKeys = Object.keys(landingRaw);
  if (rawKeys.length !== slugs.length) {
    return `landingRaw carries ${rawKeys.length} keys for ${slugs.length} landing slugs`;
  }
  for (const [slug, id] of Object.entries(landingRaw)) {
    if (slugs[id] !== slug) return `landingRaw["${slug}"] resolves to "${String(slugs[id] ?? '')}"`;
  }
  const order: string[] = [];
  const seen = new Set<string>();
  for (const slug of slugs) {
    const lower = slug.trim().toLowerCase();
    if (!lower || seen.has(lower)) continue;
    seen.add(lower);
    order.push(lower);
  }
  if (Object.keys(landingLc).length !== order.length) {
    return `landingLc carries ${Object.keys(landingLc).length} keys for ${order.length} lowercased landing slugs`;
  }
  for (let id = 0; id < order.length; id += 1) {
    const lower = order[id]!;
    if (landingLc[lower] !== id) {
      return `landingLc["${lower}"] resolves to ${String(landingLc[lower] ?? 'missing')}, expected ${id}`;
    }
  }
  return null;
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
