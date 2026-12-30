// Production-shaped offline admission proposal. No runtime route or publisher wiring.
import { createHash } from 'node:crypto';
import {
  resolveInstitutionScaleFromKind,
  resolveLocationLogisticsFromKind,
  publicVenueRowMatchesCatalogFilter,
  publicVenueRowMatchesSubtypeFilter,
} from './legacy-facet-helpers.mjs';
const obj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const str = (x) => typeof x === 'string' && x.trim().length > 0;
const textOrNull = (x) => x === null || typeof x === 'string';
const num = (x) => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const digest = (x) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const exactKeys = (x, keys) =>
  obj(x) && Object.keys(x).length === keys.length && keys.every((k) => Object.hasOwn(x, k));
const countBy = (values) => {
  let a = new Map();
  for (const x of values.filter(Boolean)) a.set(x, (a.get(x) || 0) + 1);
  return Object.fromEntries(a);
};
const stable = (x) =>
  Array.isArray(x)
    ? x.map(stable)
    : obj(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, stable(x[k])]),
        )
      : x;
export const valueHash = (x) =>
  createHash('sha256')
    .update(JSON.stringify(stable(x)))
    .digest('hex');
const equal = (a, b) => valueHash(a) === valueHash(b);
function fail(code) {
  throw new Error(code);
}
const req = (ok, code) => {
  if (!ok) fail(code);
};
const requiredString = ['id', 'slug', 'name', 'city', 'type', 'template', 'canonicalPath'];
const nullable = [
  'cityId',
  'citySlug',
  'metroStation',
  'wayToFind',
  'hookFact',
  'placeType',
  'placeSubtype',
  'shortDescription',
  'nextSlot',
];
const optionalNullable = ['address', 'heroImageUrl', 'pageStatus'];
const bools = ['hasEditorialPack', 'mustSee', 'isMainPlace', 'isIndexable'];
const allowed = new Set([
  ...requiredString,
  ...nullable,
  ...optionalNullable,
  ...bools,
  'latitude',
  'longitude',
  'events',
  'futureSessionCount',
  'stopEventCount',
  'hubTags',
  'nextEvent',
]);
export function validatePublicVenueListRow(x) {
  req(obj(x) && Object.keys(x).every((k) => allowed.has(k)), 'ROW_FIELDS');
  req(
    requiredString.every((k) => str(x[k])),
    'ROW_REQUIRED_STRINGS',
  );
  req(
    nullable.every((k) => Object.hasOwn(x, k) && textOrNull(x[k])),
    'ROW_NULLABLE_FIELDS',
  );
  req(
    optionalNullable.every((k) => !Object.hasOwn(x, k) || textOrNull(x[k])),
    'ROW_OPTIONAL_FIELDS',
  );
  req(
    bools.every((k) => typeof x[k] === 'boolean'),
    'ROW_FLAGS',
  );
  req(['institution', 'location'].includes(x.template), 'ROW_TEMPLATE');
  req(
    x.canonicalPath.startsWith(x.template === 'institution' ? '/venues/' : '/locations/') &&
      x.canonicalPath.length > (x.template === 'institution' ? 8 : 11),
    'ROW_CANONICAL_FAMILY',
  );
  req(
    (x.latitude === null && x.longitude === null) ||
      (finite(x.latitude) &&
        finite(x.longitude) &&
        Math.abs(x.latitude) <= 90 &&
        Math.abs(x.longitude) <= 180),
    'ROW_COORDS',
  );
  req(
    num(x.events) &&
      num(x.futureSessionCount) &&
      (!Object.hasOwn(x, 'stopEventCount') || num(x.stopEventCount)),
    'ROW_COUNTS',
  );
  req(Array.isArray(x.hubTags) && x.hubTags.every((k) => typeof k === 'string'), 'ROW_HUB_TAGS');
  if (Object.hasOwn(x, 'nextEvent') && x.nextEvent !== null)
    req(
      exactKeys(x.nextEvent, ['title', 'dateLabel']) &&
        typeof x.nextEvent.title === 'string' &&
        typeof x.nextEvent.dateLabel === 'string',
      'ROW_NEXT_EVENT',
    );
  return true;
}
export function deriveIdentityHolds(rows) {
  let out = [];
  for (const field of ['slug', 'canonicalPath']) {
    const groups = new Map();
    for (const r of rows) {
      const a = groups.get(r[field]) || [];
      a.push(r.id);
      groups.set(r[field], a);
    }
    for (const [key, ids] of [...groups].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      if (ids.length > 1) out.push({ field, key, ids, status: 'HOLD_UNRESOLVED_IDENTITY' });
  }
  return out;
}
// Read-only capture quarantine: exclude every ambiguous member, never choose a winner.
// The original roster and reasons remain available for independent review.
export function quarantinePlaceIdentityConflicts(rows) {
  req(Array.isArray(rows) && rows.every(r => str(r.id) && str(r.slug) && str(r.canonicalPath))
    && new Set(rows.map(r => r.id)).size === rows.length, 'PLACES_QUARANTINE_INPUT');
  const groups = deriveIdentityHolds(rows);
  const excluded = new Set(groups.flatMap(g => g.ids));
  const retained = rows.filter(r => !excluded.has(r.id));
  req(deriveIdentityHolds(retained).length === 0 && retained.length + excluded.size === rows.length, 'PLACES_QUARANTINE_CONSERVATION');
  return { retained, receipt: { policy: 'OBSERVED_IDENTITY_QUARANTINE_NOT_AUTHORITY', observedCount: rows.length,
    retainedCount: retained.length, excludedIds: [...excluded].sort(), groups,
    originalRosterSha256: valueHash(rows.map(r => r.id)), retainedRosterSha256: valueHash(retained.map(r => r.id)) } };
}
export function deriveStats(rows, cityLabels) {
  return {
    venues: rows.length,
    venuesWithEvents: rows.filter((r) => r.events > 0).length,
    events: rows.reduce((n, r) => n + r.events, 0),
    cities: countBy(cityLabels),
    types: countBy(rows.map((r) => r.placeType || r.type)),
    subtypes: countBy(rows.map((r) => r.placeSubtype)),
    catalogCategories: {
      bar_restaurant: rows.filter((r) =>
        publicVenueRowMatchesCatalogFilter(r, 'food,gastro,bar,club_bar_restaurant', 'restaurant,cafe,bar'),
      ).length,
      clubs: rows.filter((r) => publicVenueRowMatchesSubtypeFilter(r, 'club')).length,
    },
    scales: countBy(
      rows
        .filter((r) => r.template === 'institution')
        .map((r) => resolveInstitutionScaleFromKind(r.type, r.name))
        .filter((x) => x !== 'other'),
    ),
    logistics: countBy(
      rows
        .filter((r) => r.template === 'location')
        .map((r) => resolveLocationLogisticsFromKind(r.type, r.name))
        .filter((x) => x !== 'other'),
    ),
  };
}
function checkCountMap(x) {
  return obj(x) && Object.entries(x).every(([k, v]) => str(k) && num(v));
}
export function assertPlacesListExtension(value, builtAt) {
  req(num(builtAt) && builtAt > 0, 'GENERATION_BUILT_AT');
  req(
    exactKeys(value, ['version', 'cities']) &&
      value.version === 1 &&
      obj(value.cities) &&
      Object.keys(value.cities).length > 0,
    'PLACES_EXTENSION_SHAPE',
  );
  for (const [city, g] of Object.entries(value.cities)) {
    req(str(city) && city === city.trim().toLowerCase() && city !== 'all', 'CITY_SCOPE');
    req(
      exactKeys(g, [
        'city',
        'query',
        'generatedAt',
        'source',
        'membership',
        'total',
        'countsPending',
        'stats',
        'cityFacetBasis',
        'identityHolds',
        'cards',
      ]) && g.city === city,
      'SLICE_SHAPE',
    );
    req(
      exactKeys(g.query, ['city', 'family', 'sort', 'counts', 'limit']) &&
        g.query.city === city &&
        g.query.family === 'all' &&
        g.query.sort === 'events' &&
        g.query.counts === '0' &&
        g.query.limit === 24,
      'LEGACY_QUERY_SCOPE',
    );
    req(g.generatedAt === new Date(builtAt).toISOString(), 'SLICE_GENERATED_AT');
    req(
      exactKeys(g.source, ['sourceGeneration', 'sourceDigest', 'sourceBuiltAt', 'authority']) &&
        str(g.source.sourceGeneration) &&
        digest(g.source.sourceDigest) &&
        num(g.source.sourceBuiltAt) &&
        g.source.sourceBuiltAt > 0 &&
        g.source.sourceBuiltAt <= builtAt &&
        g.source.authority === 'CAPTURE_ONLY_NOT_CURRENT_AUTHORITY',
      'SOURCE_METADATA',
    );
    req(
      Array.isArray(g.cards) && num(g.total) && g.total === g.cards.length && g.countsPending === false,
      'SLICE_CARDINALITY_COUNTS',
    );
    let rows = [],
      seen = new Set();
    for (let i = 0; i < g.cards.length; i++) {
      const card = g.cards[i];
      req(exactKeys(card, ['ordinal', 'row']) && card.ordinal === i, 'ROW_ORDINAL');
      validatePublicVenueListRow(card.row);
      const row = card.row;
      req(!seen.has(row.id), 'ROW_DUPLICATE_PHYSICAL_ID');
      seen.add(row.id);
      rows.push(row);
      if (i > 0) {
        const prev = rows[i - 1];
        const byPopularity =
          (Number(row.futureSessionCount) || 0) - (Number(prev.futureSessionCount) || 0) ||
          String(prev.name || '').localeCompare(String(row.name || ''), 'ru');
        req(byPopularity <= 0, 'LEGACY_EVENT_POPULARITY_ORDER');
      }
    }
    // Exact ordered captured IDs and rows, including optional absence/null, not authority on identity/completeness.
    req(
      exactKeys(g.membership, ['city', 'method', 'orderedIdsSha256', 'orderedRowsSha256', 'coverage']) &&
        g.membership.city === city &&
        g.membership.method === 'CAPTURED_LEGACY_QUERY' &&
        g.membership.coverage === 'OBSERVED_SCOPE_NOT_COMPLETE_AUTHORITY' &&
        g.membership.orderedIdsSha256 === valueHash(rows.map((r) => r.id)) &&
        g.membership.orderedRowsSha256 === valueHash(rows),
      'MEMBERSHIP_ORDER_EVIDENCE',
    );
    req(equal(g.identityHolds, deriveIdentityHolds(rows)), 'IDENTITY_HOLD_INVENTORY');
    let labels;
    if (exactKeys(g.cityFacetBasis, ['kind']) && g.cityFacetBasis.kind === 'SAME_SLICE')
      labels = rows.map((r) => r.city);
    else {
      const b = g.cityFacetBasis;
      req(
        exactKeys(b, ['kind', 'sourceDigest', 'cityLabels']) &&
          b.kind === 'SEPARATE_CITY_UNIVERSE' &&
          digest(b.sourceDigest) &&
          Array.isArray(b.cityLabels) &&
          b.cityLabels.every(textOrNull),
        'CITY_FACET_SOURCE',
      );
      labels = b.cityLabels;
    }
    req(
      exactKeys(g.stats, [
        'venues',
        'venuesWithEvents',
        'events',
        'cities',
        'types',
        'subtypes',
        'catalogCategories',
        'scales',
        'logistics',
      ]) &&
        num(g.stats.venues) &&
        num(g.stats.venuesWithEvents) &&
        num(g.stats.events),
      'STATS_SHAPE',
    );
    req(
      ['cities', 'types', 'subtypes', 'catalogCategories', 'scales', 'logistics'].every((k) =>
        checkCountMap(g.stats[k]),
      ),
      'STATS_BUCKET_TYPES',
    );
    const expected = deriveStats(rows, labels);
    req(num(expected.events) && equal(g.stats, expected), 'STATS_DRIFT');
  }
  return true;
}
export function parseDeliveryPlacesScope(raw) {
  const cities = (raw || '').split(',');
  req(cities.length <= 100 && new Set(cities).size === cities.length
    && cities.every(city => city !== 'all' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(city)), 'DELIVERY_PLACES_SCOPE');
  return new Set(cities);
}

export function validatePlacesListExtension(value, builtAt) {
  try {
    return assertPlacesListExtension(value, builtAt);
  } catch {
    return false;
  }
}
