/** Capture-only R4 adapter, based on the independently reviewed 25.12 shape.
 * No authority is self-issued: input hashes and observed memberships are evidence
 * for a later independently reviewed same-cut receipt. */
import { assertPlacesListExtension, deriveIdentityHolds, deriveStats, valueHash } from '../../apps/backend/src/places-list-admission.mjs';

type Row = Record<string, unknown> & { id: string };
type Membership = { id: string; memberIds: string[] };
export type PlacesObservation = {
  rowsByCity: Record<string, Row[]>;
  cityLabels: (string|null)[];
  premergeIds: string[];
  membershipByCity: Record<string, Membership[]>;
  inputEvidence: unknown;
  identityQuarantine?: {policy:string;observedCount:number;retainedCount:number;excludedIds:string[];groups:unknown[];originalRosterSha256:string;retainedRosterSha256:string};
};
function requireThat(ok: unknown, code: string): asserts ok { if (!ok) throw new Error(code); }

export function prepareObservedPlacesR4(input: PlacesObservation, {builtAt, cutId, snapshotIdentity}: {
  builtAt: number; cutId: string; snapshotIdentity: string;
}) {
  requireThat(Number.isSafeInteger(builtAt) && builtAt > 900000 && cutId && snapshotIdentity, 'R4_CAPTURE_METADATA');
  requireThat(new Set(input.premergeIds).size === input.premergeIds.length, 'R4_CAPTURE_DUPLICATE_INPUT');
  const premerge = new Set(input.premergeIds);
  const nationalFacetSourceDigest = valueHash(input.cityLabels);
  const inputSha256 = valueHash({ snapshotIdentity, builtAt, input: input.inputEvidence });
  const seenCities=new Set<string>();
  const cities = Object.fromEntries(Object.entries(input.rowsByCity).map(([city, rows]) => {
    const membership = input.membershipByCity[city];
    requireThat(rows.length > 0 && Array.isArray(membership) && membership.length === rows.length &&
      membership.every((record,i) => record.id === rows[i]?.id && Array.isArray(record.memberIds) &&
        record.memberIds.length > 0 && record.memberIds.includes(record.id) && record.memberIds.every(id=>premerge.has(id))),
      'R4_CAPTURE_MEMBER_SCOPE');
    for(const row of rows){requireThat(!seenCities.has(row.id),'R4_CAPTURE_CROSS_CITY_DUPLICATE');seenCities.add(row.id);}
    const memberDigest = valueHash(membership);
    const sourceDigest = valueHash({inputSha256, city, memberDigest, snapshotIdentity});
    const identityHolds = deriveIdentityHolds(rows);
    requireThat(identityHolds.length === 0, 'R4_CAPTURE_UNRESOLVED_IDENTITY');
    // Exact existing admission fields; capture-only and observed-only authority labels intentionally retained.
    const slice = {
      city, query:{city,family:'all',sort:'events',counts:'0',limit:24}, generatedAt:new Date(builtAt).toISOString(),
      source:{sourceGeneration:cutId,sourceDigest,sourceBuiltAt:builtAt,authority:'CAPTURE_ONLY_NOT_CURRENT_AUTHORITY'},
      membership:{city,method:'CAPTURED_LEGACY_QUERY',orderedIdsSha256:valueHash(rows.map(r=>r.id)),orderedRowsSha256:valueHash(rows),coverage:'OBSERVED_SCOPE_NOT_COMPLETE_AUTHORITY'},
      total:rows.length,countsPending:false,stats:deriveStats(rows,input.cityLabels),cityFacetBasis:{kind:'SEPARATE_CITY_UNIVERSE',sourceDigest:nationalFacetSourceDigest,cityLabels:[...input.cityLabels]},
      identityHolds, cards:rows.map((row,ordinal)=>({ordinal,row})),
    };
    return [city, slice];
  }));
  const places={version:1,cities};
  assertPlacesListExtension(places,builtAt);
  return { places, evidence:{inputSha256,nationalFacetSourceDigest,premergeOrderedIdsSha256:valueHash(input.premergeIds),premergeCount:input.premergeIds.length,
    cities:Object.fromEntries(Object.entries(cities).map(([city,slice])=>[city,{sourceDigest:slice.source.sourceDigest,observedCount:slice.total,membershipSha256:valueHash(input.membershipByCity[city]),orderedIdsSha256:slice.membership.orderedIdsSha256}])),
    ...(input.identityQuarantine ? {identityQuarantine:input.identityQuarantine} : {})} };
}
