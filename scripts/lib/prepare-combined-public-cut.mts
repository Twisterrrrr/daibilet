import { createHash } from 'node:crypto';
import { validatePlacesListExtension } from '../../apps/backend/src/places-list-admission.mjs';

import {assertQaLease,QA_LEASE_POLICY} from './catalog-qa-lease.mts';

const MAX_BYTES = 64 * 1024 * 1024;
type ObjectRecord = Record<string, unknown>;
const isObject = (x: unknown): x is ObjectRecord => x !== null && typeof x === 'object' && !Array.isArray(x);
const positive = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
const sha = (x: Uint8Array): string => createHash('sha256').update(x).digest('hex');
const hash = (x: unknown): x is string => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
function requireThat(ok: unknown, code: string): asserts ok {
  if (!ok) throw new Error(code);
}
function parse(bytes: Uint8Array): ObjectRecord {
  requireThat(bytes.byteLength > 0 && bytes.byteLength <= MAX_BYTES, 'INPUT_SIZE');
  const decoded: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  requireThat(isObject(decoded), 'INPUT_OBJECT');
  return decoded;
}

/** In-process independent MSK review input, not a producer self-attestation.
 * Caller must supply it from an independently verified same-cut receipt.
 * This adapter does not establish authority, sign, publish, or write files.
 */
/** Independently verified per-city receipt binding. The sourceDigest field is
 * that city's authorized producer inputSha256, NOT the common cutDigest.
 */
export interface VerifiedPlacesCityReceipt {
  readonly receiptId: string;
  readonly city: string;
  readonly cutId: string;
  readonly cutDigest: string;
  readonly builtAt: number;
  readonly catalogRevision: string;
  readonly sourceGeneration: string;
  readonly sourceDigest: string;
}
export interface VerifiedPublicCut {
  readonly cutId: string;
  readonly cutDigest: string;
  readonly qaLeasePolicy?: typeof QA_LEASE_POLICY;
  readonly builtAt: number;
  readonly expiresAt: number;
  readonly staleUntil: number;
  readonly eventsNativeSha256: string;
  readonly eventsCount: number;
  readonly placesExtensionSha256: string;
  readonly placesCounts: Readonly<Record<string, number>>;
  readonly catalogRevision: string;
  readonly placesReceipts: Readonly<Record<string, VerifiedPlacesCityReceipt>>;
}

/** MSK-local composition only: Events must already be complete native V3
 * with MSK-finalized commercial links. Places must already be R4-shaped.
 * No external URLs are requested; no fields, time, ranks or links synthesized.
 * Result is review-only because R4's authority remains capture-only.
 */
export function prepareCombinedPublicCut(
  eventsBytes: Uint8Array,
  placesBytes: Uint8Array | undefined,
  verifiedCut: VerifiedPublicCut | undefined,
) {
  const events = parse(eventsBytes);
  requireThat(
    events.version === 3 &&
      Array.isArray(events.sessions) &&
      events.sessions.length > 0 &&
      positive(events.builtAt) &&
      positive(events.expiresAt) &&
      positive(events.staleUntil),
    'NATIVE_V3_REQUIRED',
  );
  requireThat(
    events.builtAt <= events.expiresAt &&
      events.expiresAt <= events.staleUntil &&
      events.builtAt <= Date.now() &&
      Date.now() < events.expiresAt &&
      Date.now() < events.staleUntil,
    'FRESH_NATIVE_LEASE_REQUIRED',
  );
  requireThat(!Object.hasOwn(events, 'placesV1'), 'EVENTS_ALREADY_COMBINED');
  const ids = new Set<string>();
  const physicalIds = new Set<string>();
  for (const row of events.sessions) {
    requireThat(
      isObject(row) && typeof row.id === 'string' && row.id.length > 0 && !ids.has(row.id),
      'NATIVE_SESSION_IDENTITY',
    );
    const group = row.groupEventIds;
    const count = row.groupedEventsCount;
    // Native groupedEventsCount is optional, but SQL supplies a positive count
    // for every grouped event. A malformed provided count is not absence.
    const hasCount = Object.hasOwn(row, 'groupedEventsCount');
    requireThat(!hasCount || positive(count), 'NATIVE_GROUP_COUNT');
    requireThat(
      (group === undefined && (!hasCount || count === 1)) ||
        (Array.isArray(group) &&
          group.length > 0 &&
          group.includes(row.id) &&
          group.every((id) => typeof id === 'string' && id.trim().length > 0) &&
          new Set(group).size === group.length &&
          (!hasCount || count === group.length)),
      'NATIVE_GROUP_IDENTITY',
    );
    for (const id of (group === undefined ? [row.id] : group as string[])) {
      requireThat(typeof id === 'string' && id.trim().length > 0 && !physicalIds.has(id), 'NATIVE_GROUP_MEMBERSHIP');
      physicalIds.add(id);
    }
    ids.add(row.id);
  }
  const indexes = events.indexes;
  requireThat(
    isObject(indexes) &&
      isObject(indexes.destinationIndex) &&
      isObject(indexes.venueIndex) &&
      isObject(indexes.slugIndex) &&
      Object.hasOwn(indexes, 'catalogFacets') &&
      isObject(indexes.catalogFacets),
    'NATIVE_INDEXES_REQUIRED',
  );
  for (const index of [indexes.destinationIndex, indexes.venueIndex]) {
    for (const values of Object.values(index)) {
      requireThat(
        Array.isArray(values) && values.every((id) => typeof id === 'string' && ids.has(id)),
        'NATIVE_INDEX_REFERENCE',
      );
    }
  }
  requireThat(
    Object.values(indexes.slugIndex).every((id) => typeof id === 'string' && ids.has(id)),
    'NATIVE_SLUG_REFERENCE',
  );
  requireThat(verifiedCut && placesBytes, 'INDEPENDENT_SAME_CUT_RECEIPT_AND_PLACES_REQUIRED');
  requireThat(
    typeof verifiedCut.cutId === 'string' &&
      verifiedCut.cutId.length > 0 &&
      hash(verifiedCut.cutDigest) &&
      hash(verifiedCut.eventsNativeSha256) &&
      hash(verifiedCut.placesExtensionSha256) &&
      verifiedCut.builtAt === events.builtAt &&
      verifiedCut.expiresAt === events.expiresAt &&
      verifiedCut.staleUntil === events.staleUntil &&
      verifiedCut.eventsCount === events.sessions.length &&
      verifiedCut.eventsNativeSha256 === sha(eventsBytes) &&
      verifiedCut.placesExtensionSha256 === sha(placesBytes),
    'INDEPENDENT_CUT_OR_LEASE_MISMATCH',
  );

  assertQaLease(events,verifiedCut as unknown as Record<string,unknown>,process.env);
  const places = parse(placesBytes);
  requireThat(validatePlacesListExtension(places, events.builtAt), 'PLACES_R4_ADMISSION');
  const cities = places.cities;
  requireThat(
    isObject(cities) &&
      isObject(verifiedCut.placesCounts) &&
      typeof verifiedCut.catalogRevision === 'string' &&
      verifiedCut.catalogRevision.length > 0,
    'PLACES_SCOPE_REQUIRED',
  );
  requireThat(isObject(verifiedCut.placesReceipts), 'INDEPENDENT_CITY_RECEIPTS_REQUIRED');
  const actualCities = Object.keys(cities).sort();
  const expectedCities = Object.keys(verifiedCut.placesCounts).sort();
  requireThat(
    actualCities.length > 0 &&
      actualCities.length === expectedCities.length &&
      actualCities.every((city, i) => city === expectedCities[i]),
    'PLACES_SCOPE_MISMATCH',
  );
  const receiptCities = Object.keys(verifiedCut.placesReceipts).sort();
  requireThat(
    receiptCities.length === actualCities.length &&
      receiptCities.every((city, i) => city === actualCities[i]),
    'INDEPENDENT_CITY_RECEIPT_SCOPE_MISMATCH',
  );
  const receiptIds = new Set<string>();
  for (const city of actualCities) {
    const slice = cities[city];
    const receipt = verifiedCut.placesReceipts[city];
    requireThat(
      isObject(receipt) &&
        typeof receipt.receiptId === 'string' &&
        receipt.receiptId.length > 0 &&
        !receiptIds.has(receipt.receiptId) &&
        receipt.city === city &&
        receipt.cutId === verifiedCut.cutId &&
        receipt.cutDigest === verifiedCut.cutDigest &&
        receipt.builtAt === events.builtAt &&
        receipt.catalogRevision === verifiedCut.catalogRevision &&
        typeof receipt.sourceGeneration === 'string' &&
        receipt.sourceGeneration.length > 0 &&
        hash(receipt.sourceDigest),
      'INDEPENDENT_CITY_RECEIPT_CUT_MISMATCH',
    );
    receiptIds.add(receipt.receiptId);
    requireThat(
      isObject(slice) &&
        isObject(slice.source) &&
        positive(slice.total) &&
        slice.total === verifiedCut.placesCounts[city] &&
        slice.source.sourceGeneration === receipt.sourceGeneration &&
        slice.source.sourceDigest === receipt.sourceDigest &&
        slice.source.sourceBuiltAt === receipt.builtAt,
      'PLACES_SAME_CUT_OR_MEMBERSHIP_REQUIRED',
    );
  }
  // Preserve all native fields and bind Places to the original lease and same-cut receipt.
  const dto = { ...events, placesV1: places, builtAt: events.builtAt, expiresAt: events.expiresAt };
  const text = JSON.stringify(dto);
  requireThat(
    Buffer.byteLength(text) <= MAX_BYTES && Date.now() < events.expiresAt && Date.now() < events.staleUntil,
    'OUTPUT_SIZE_OR_LEASE',
  );
  return { dto, text, checksum: sha(Buffer.from(text, 'utf8')) };
}
