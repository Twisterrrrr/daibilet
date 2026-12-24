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
import { isExcludedHpProviderCatalogSession } from './excluded-provider-scope.js';
import { sessionHasCoverImage } from './public-catalog-grouping.js';
import { LiteEventsGenerationError } from './lite-events-generation.js';
import {
  createLiteEventsDict,
  finalizeLiteEventsDict,
  liteEventIndexFields,
  liteEventIndexFieldsFingerprint,
  validateFacetRowsAgainstCityRows,
  validateLiteFilterRows,
} from './lite-events-index.js';
import {
  LITE_EVENTS_CITY_SCHEMA,
  LITE_EVENTS_FACETS_SCHEMA,
  LITE_EVENTS_MANIFEST_SCHEMA,
  liteEventsSha256,
  type LiteCityDocument,
  type LiteEventRow,
  type LiteEventsCityRef,
  type LiteEventsDict,
  type LiteEventsManifest,
  type LiteFacetRow,
  type LiteFacetsDocument,
  type LiteFilterFields,
} from './lite-events-types.js';

export { liteEventsSha256 };

/** Same slot hydration the R2 request path applies before ranking city lists. */
export function prepareLiteEventsSessions(sessions: PublicSessionDto[]): Promise<PublicSessionDto[]> {
  return hydrateCatalogUpcomingSlots(sessions, LIST_SLOT_PREVIEW_LIMIT);
}


/** Row builders: the request path reads only the fields written here. */
function copyOptional<T>(value: T | null | undefined): T | undefined {
  return value == null ? undefined : value;
}

/** Row builders: the request path reads only the fields written here. */
function rowCore(
  session: PublicSessionDto,
  filterSource: PublicSessionDto,
  indexDict: ReturnType<typeof createLiteEventsDict>,
): LiteEventRow {
  const index = liteEventIndexFields(session, filterSource, indexDict);
  return {
    ...index,
    destination: session.destination || '',
    ...(session.priceFrom !== undefined ? { priceFrom: session.priceFrom } : {}),
    id: session.id,
    title: session.title,
    startsAt: session.startsAt,
  } as LiteEventRow;
}

/** City document row: ranking fields + the precomputed public list card. */
export function compactLiteEventRow(
  session: PublicSessionDto,
  filterSource: PublicSessionDto = session,
  indexDict: ReturnType<typeof createLiteEventsDict>,
): LiteEventRow {
  const row = rowCore(session, filterSource, indexDict);
  row.item = toPublicCatalogListItem(session);
  if (session.sessionCount !== undefined) row.sessionCount = session.sessionCount;
  const manualLandingStatus = copyOptional(session.manualLandingStatus);
  if (manualLandingStatus !== undefined) row.manualLandingStatus = manualLandingStatus;
  const imageUrl = copyOptional(session.imageUrl);
  if (imageUrl !== undefined) row.imageUrl = imageUrl;
  if (session.landingSlugs?.length) row.landingSlugs = [...session.landingSlugs];
  const kind = copyOptional(session.kind);
  if (kind !== undefined) row.kind = kind;
  const sourceStatus = copyOptional(session.sourceStatus);
  if (sourceStatus !== undefined) row.sourceStatus = sourceStatus;
  return row;
}

/** National facet index row: only the fields the `cities` facet evaluates. */
export function compactLiteFacetRow(
  session: PublicSessionDto,
  filterSource: PublicSessionDto = session,
  indexDict: ReturnType<typeof createLiteEventsDict>,
): LiteFacetRow {
  return {
    ...liteEventIndexFields(session, filterSource, indexDict),
    destination: session.destination || '',
    ...(session.priceFrom !== undefined ? { priceFrom: session.priceFrom } : {}),
  } as LiteFacetRow;
}

/**
 * Query `city` keys a session matches, following `matchesCatalogCity`:
 * exact `city`/`destination`, plus trimmed lowercase city slugs.
 */
export function liteCityKeysForSession(
  session: Pick<PublicSessionDto, 'city' | 'destination' | 'citySlug' | 'sourceCitySlug'>,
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
/** Build one immutable generation from a frozen snapshot. */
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
  const sources: LiteRowSource[] = [];
  const keyToIndexes = new Map<string, number[]>();

  for (const session of input.sessions) {
    if (isPublicCatalogExcludedMuseumAdmission(session)) continue;
    if (isExcludedHpProviderCatalogSession(session)) continue;
    if (!sessionHasCoverImage(session)) continue;
    const filterSource = filterById.get(session.id) ?? session;
    const row = compactLiteEventRow(session, filterSource, indexDict);
    const rowIndex = rows.length;
    rows.push(row);
    facetRows.push(compactLiteFacetRow(session, filterSource, indexDict));
    sources.push({ session, filterSource });
    for (const key of liteCityKeysForSession(session)) {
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

  const dict = finalizeLiteEventsDict(indexDict);
  // Fail closed before anything is written: a generation that violates the reader
  // invariants must never be published, and every emitted row must be exactly what
  // its source sessions produce (the source rows are the oracle for both documents).
  assertLiteEventsGenerationValid(rows, facetRows, dict);
  assertLiteRowsMatchSource(rows, facetRows, sources, indexDict);

  const facetsDocument: LiteFacetsDocument = {
    schema: LITE_EVENTS_FACETS_SCHEMA,
    generation,
    dict,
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

/**
 * Fail-closed check before publication: the published generation must satisfy the
 * same invariants the reader verifies, so a producer defect or a snapshot/hydration
 * disagreement stops the build instead of being served (or silently falling back).
 */
function assertLiteEventsGenerationValid(
  cityRows: LiteEventRow[],
  facetRows: LiteFacetRow[],
  dict: LiteEventsDict,
): void {
  try {
    validateLiteFilterRows(cityRows, dict, 'city');
    validateLiteFilterRows(facetRows, dict, 'facets');
    validateFacetRowsAgainstCityRows(cityRows, facetRows, dict);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new LiteEventsGenerationError('validation_failed', `generation invariants: ${detail}`);
  }
}

export interface LiteRowSource {
  /** Hydrated row: the card and the ranking values come from it. */
  session: PublicSessionDto;
  /** Snapshot row: every date-filter field comes from it (R2 filters before hydration). */
  filterSource: PublicSessionDto;
}

/**
 * Source oracle. R2 filters the snapshot row and renders the card from the
 * hydrated row, and both documents (the city document and the national facet
 * index) carry the same filter fields for that source. Re-evaluating the row
 * builder over the source sessions and comparing the result with what was
 * emitted catches a drift of either document from its source - something the
 * reader-side checks cannot see, because they only compare the documents with
 * each other and with the row's own facts.
 */
export function assertLiteRowsMatchSource(
  cityRows: LiteEventRow[],
  facetRows: LiteFacetRow[],
  sources: LiteRowSource[],
  indexDict: ReturnType<typeof createLiteEventsDict>,
): void {
  for (let index = 0; index < sources.length; index += 1) {
    const { session, filterSource } = sources[index]!;
    const expected = {
      ...liteEventIndexFields(session, filterSource, indexDict),
      destination: session.destination || '',
      ...(session.priceFrom !== undefined ? { priceFrom: session.priceFrom } : {}),
    } as LiteFilterFields;
    const wanted = liteEventIndexFieldsFingerprint(expected);
    const city = cityRows[index]!;
    const facet = facetRows[index]!;
    const cityFingerprint = liteEventIndexFieldsFingerprint(city);
    const facetFingerprint = liteEventIndexFieldsFingerprint(facet);
    if (cityFingerprint !== wanted || facetFingerprint !== wanted) {
      const detail =
        cityFingerprint !== wanted && facetFingerprint !== wanted
          ? 'both documents drifted'
          : cityFingerprint !== wanted
            ? 'the city document drifted'
            : 'the facet document drifted';
      throw new LiteEventsGenerationError(
        'validation_failed',
        `source oracle: row ${session.id} (${detail}) does not match its source sessions`,
      );
    }
  }
  // The ticket payload is the card the response ships, so the oracle compares the
  // whole card - slots, price, purchase links, labels, taxonomy - with the card the
  // hydrated session produces. Only `item` is in the city document; the facet
  // document carries filter fields only.
  for (let index = 0; index < sources.length; index += 1) {
    const { session } = sources[index]!;
    const card = cityRows[index]!.item;
    if (!sameJsonValue(card, toPublicCatalogListItem(session))) {
      throw new LiteEventsGenerationError(
        'validation_failed',
        `source oracle: the card of row ${session.id} does not match its hydrated session`,
      );
    }
  }
}

/**
 * Structural equality for JSON values (no allocation): the oracle compares the
 * stored card with a freshly built one field by field, arrays included.
 */
function sameJsonValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  if (typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!sameJsonValue(left[index], right[index])) return false;
    }
    return true;
  }
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keysA = Object.keys(a);
  if (keysA.length !== Object.keys(b).length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!sameJsonValue(a[key], b[key])) return false;
  }
  return true;
}

