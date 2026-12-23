/**
 * DAIBILET Lite (Events read path): compact city projections.
 *
 * The producer applies the same static selection as the R2 catalog read
 * (museum admission excluded, cover-gated) and stores, per query `city` key,
 * the rows already carrying the public list card. Slot hydration runs before
 * the projection, exactly like the R2 request path hydrates before ranking.
 */
import type { PublicSessionDto } from './types/public.js';
import { LIST_SLOT_PREVIEW_LIMIT, toPublicCatalogListItem } from './public-catalog-list-item.js';
import { hydrateCatalogUpcomingSlots } from './public-catalog.dto.js';
import { isPublicCatalogExcludedMuseumAdmission } from './public-catalog-exclusions.js';
import { sessionHasCoverImage } from './public-catalog-grouping.js';
import { createLiteEventsDict, finalizeLiteEventsDict, liteEventIndexFields } from './lite-events-index.js';
import {
  LITE_EVENTS_CITY_SCHEMA,
  LITE_EVENTS_FACETS_SCHEMA,
  LITE_EVENTS_MANIFEST_SCHEMA,
  liteEventsSha256,
  type LiteCityDocument,
  type LiteCompactSession,
  type LiteEventRow,
  type LiteEventsCityRef,
  type LiteEventsManifest,
  type LiteFacetRow,
  type LiteFacetsDocument,
} from './lite-events-types.js';

export { liteEventsSha256 };

/** Same slot hydration the R2 request path applies before ranking city lists. */
export function prepareLiteEventsSessions(sessions: PublicSessionDto[]): Promise<PublicSessionDto[]> {
  return hydrateCatalogUpcomingSlots(sessions, LIST_SLOT_PREVIEW_LIMIT);
}

function copyOptional<T>(value: T | null | undefined): T | undefined {
  return value == null ? undefined : value;
}

/**
 * Keep the snapshot inputs R2 filters on when the row itself was hydrated:
 * R2 filters before it hydrates the card slot preview, so date presets must be
 * evaluated against the snapshot values, not against the hydrated ones.
 */
function applyFilterSource(
  row: LiteCompactSession,
  hydrated: PublicSessionDto,
  snapshot: PublicSessionDto,
): void {
  if (snapshot.startsAt !== hydrated.startsAt) row.filterStartsAt = snapshot.startsAt;
  if (snapshot.timeBucket !== hydrated.timeBucket) row.filterTimeBucket = snapshot.timeBucket;
  const snapshotSlots = (snapshot.upcomingSlots || [])
    .map((slot) => (slot && slot.startsAt ? { startsAt: String(slot.startsAt) } : null))
    .filter((slot): slot is { startsAt: string } => slot !== null);
  const identical = snapshotSlots.length === row.upcomingSlots.length
    && snapshotSlots.every((slot, index) => slot.startsAt === row.upcomingSlots[index]?.startsAt);
  if (!identical) row.filterUpcomingSlots = snapshotSlots;
}

/** Prune a mapped catalog session to the fields the catalog pipeline reads. */
export function compactLiteSession(
  session: PublicSessionDto,
  filterSource: PublicSessionDto = session,
  indexDict?: ReturnType<typeof createLiteEventsDict>,
): LiteCompactSession {
  const upcomingSlots = (session.upcomingSlots || [])
    .map((slot) => (slot && slot.startsAt ? { startsAt: String(slot.startsAt) } : null))
    .filter((slot): slot is { startsAt: string } => slot !== null);
  const row = {
    id: session.id,
    title: session.title,
    city: session.city,
    destination: session.destination,
    category: session.category,
    tags: [...(session.tags || [])],
    timeBucket: session.timeBucket,
    startsAt: session.startsAt,
    upcomingSlots,
  } as LiteCompactSession;
  const slug = copyOptional(session.slug);
  if (slug !== undefined) row.slug = slug;
  const groupKey = copyOptional(session.groupKey);
  if (groupKey !== undefined) row.groupKey = groupKey;
  const sourceSlug = copyOptional(session.sourceSlug);
  if (sourceSlug !== undefined) row.sourceSlug = sourceSlug;
  const citySlug = copyOptional(session.citySlug);
  if (citySlug !== undefined) row.citySlug = citySlug;
  const sourceCitySlug = copyOptional(session.sourceCitySlug);
  if (sourceCitySlug !== undefined) row.sourceCitySlug = sourceCitySlug;
  if (session.subcategories?.length) row.subcategories = [...session.subcategories];
  if (session.catalogCategory !== undefined) row.catalogCategory = session.catalogCategory;
  if (session.catalogSubcategory !== undefined) row.catalogSubcategory = session.catalogSubcategory;
  if (session.catalogLists?.length) row.catalogLists = session.catalogLists;
  if (session.landingSlugs?.length) row.landingSlugs = [...session.landingSlugs];
  const ageLimit = copyOptional(session.ageLimit);
  if (ageLimit !== undefined) row.ageLimit = ageLimit;
  const kind = copyOptional(session.kind);
  if (kind !== undefined) row.kind = kind;
  const sourceStatus = copyOptional(session.sourceStatus);
  if (sourceStatus !== undefined) row.sourceStatus = sourceStatus;
  const timeZone = copyOptional(session.timeZone);
  if (timeZone !== undefined) row.timeZone = timeZone;
  if (session.priceFrom !== undefined) row.priceFrom = session.priceFrom;
  const venueId = copyOptional(session.venueId);
  if (venueId !== undefined) row.venueId = venueId;
  if (session.venue !== undefined) row.venue = session.venue;
  if (filterSource !== session) applyFilterSource(row, session, filterSource);
  if (indexDict) Object.assign(row, liteEventIndexFields(session, filterSource, indexDict));
  return row;
}

/** City document row: compact session + the public card R2 would return. */
export function compactLiteEventRow(
  session: PublicSessionDto,
  filterSource: PublicSessionDto = session,
  indexDict?: ReturnType<typeof createLiteEventsDict>,
): LiteEventRow {
  const row: LiteEventRow = {
    ...compactLiteSession(session, filterSource, indexDict),
    item: toPublicCatalogListItem(session),
  };
  if (session.sessionCount !== undefined) row.sessionCount = session.sessionCount;
  const manualLandingStatus = copyOptional(session.manualLandingStatus);
  if (manualLandingStatus !== undefined) row.manualLandingStatus = manualLandingStatus;
  const imageUrl = copyOptional(session.imageUrl);
  if (imageUrl !== undefined) row.imageUrl = imageUrl;
  return row;
}

/**
 * Query `city` keys a session matches, following `matchesCatalogCity`:
 * exact `city`/`destination`, plus trimmed lowercase city slugs.
 */
export function liteCityKeysForSession(
  session: Pick<LiteCompactSession, 'city' | 'destination' | 'citySlug' | 'sourceCitySlug'>,
): string[] {
  const keys = new Set<string>();
  if (session.city) keys.add(session.city);
  if (session.destination) keys.add(session.destination);
  const citySlug = String(session.citySlug || '').trim().toLowerCase();
  if (citySlug) keys.add(citySlug);
  const sourceCitySlug = String(session.sourceCitySlug || '').trim().toLowerCase();
  if (sourceCitySlug) keys.add(sourceCitySlug);
  return [...keys];
}

export interface LiteEventsProjectionInput {
  /** Catalog sessions of one snapshot; hydrate with `prepareLiteEventsSessions` first. */
  sessions: PublicSessionDto[];
  /**
   * Sessions the R2 request path filters on (the snapshot before slot hydration).
   * When omitted, `sessions` is used for filtering too.
   */
  filterSessions?: PublicSessionDto[];
  /** Build time of the R2 snapshot (its own `builtAt`); bounded by the reader. */
  sourceBuiltAt: number;
  sequence: number;
  builtAt: number;
}

export interface LiteEventsProjection {
  manifest: LiteEventsManifest;
  /** Relative path inside the generation directory -> UTF-8 JSON payload. */
  files: Map<string, string>;
}

const CITY_FILE_PREFIX = 'cities/c-';

/**
 * Build one immutable generation from a frozen snapshot. Row order keeps the
 * snapshot order of catalog sessions, so ranking ties, cover spreading and
 * near-duplicate dedupe resolve exactly like R2.
 */
export function buildLiteEventsProjection(input: LiteEventsProjectionInput): LiteEventsProjection {
  const generation = { sequence: input.sequence, builtAt: input.builtAt };
  const filterById = new Map<string, PublicSessionDto>();
  for (const session of input.filterSessions ?? []) filterById.set(session.id, session);
  const indexDict = createLiteEventsDict();
  const rows: LiteEventRow[] = [];
  const facetRows: LiteFacetRow[] = [];
  const keyToIndexes = new Map<string, number[]>();

  for (const session of input.sessions) {
    if (isPublicCatalogExcludedMuseumAdmission(session)) continue;
    if (!sessionHasCoverImage(session)) continue;
    const filterSource = filterById.get(session.id) ?? session;
    const row = compactLiteEventRow(session, filterSource, indexDict);
    const rowIndex = rows.length;
    rows.push(row);
    facetRows.push(compactLiteSession(session, filterSource, indexDict));
    for (const key of liteCityKeysForSession(row)) {
      const bucket = keyToIndexes.get(key);
      if (bucket) bucket.push(rowIndex);
      else keyToIndexes.set(key, [rowIndex]);
    }
  }

  const files = new Map<string, string>();
  const manifestCities: Record<string, LiteEventsCityRef> = {};
  const fileBySignature = new Map<string, LiteEventsCityRef>();
  for (const [key, indexes] of [...keyToIndexes.entries()].sort((left, right) => left[0].localeCompare(right[0], 'en'))) {
    const signature = indexes.join(',');
    let ref = fileBySignature.get(signature);
    if (!ref) {
      const file = `${CITY_FILE_PREFIX}${fileBySignature.size}.json`;
      const document: LiteCityDocument = {
        schema: LITE_EVENTS_CITY_SCHEMA,
        generation,
        rows: indexes.map((index) => rows[index]!),
      };
      const body = JSON.stringify(document);
      files.set(file, body);
      ref = { file, sha256: liteEventsSha256(body), bytes: Buffer.byteLength(body), events: indexes.length };
      fileBySignature.set(signature, ref);
    }
    manifestCities[key] = { ...ref };
  }

  const facetsDocument: LiteFacetsDocument = {
    schema: LITE_EVENTS_FACETS_SCHEMA,
    generation,
    dict: finalizeLiteEventsDict(indexDict),
    rows: facetRows,
  };
  const facetsBody = JSON.stringify(facetsDocument);
  files.set('facets.json', facetsBody);

  const manifest: LiteEventsManifest = {
    schema: LITE_EVENTS_MANIFEST_SCHEMA,
    sequence: input.sequence,
    sourceBuiltAt: input.sourceBuiltAt,
    builtAt: input.builtAt,
    validFrom: input.builtAt,
    validUntil: input.builtAt,
    facets: {
      file: 'facets.json',
      sha256: liteEventsSha256(facetsBody),
      bytes: Buffer.byteLength(facetsBody),
      events: facetRows.length,
    },
    cities: manifestCities,
  };

  return { manifest, files };
}

