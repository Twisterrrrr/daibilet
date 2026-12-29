// Exact pure helper source excerpt from main 15c0857 public-venue-read.js blob d982470dc6cea7a283735acaea2ed5fb1a4e37c4, lines 2297-2337 and 3326-3367. Only export list added.

const MUSEUM_SCALE_KINDS = new Set(['museum', 'art_space', 'museum_art_space']);
const LARGE_HALL_KINDS = new Set(['theater', 'concert_hall']);
const INTIMATE_KINDS = new Set(['bar', 'club_bar_restaurant']);
const LARGE_HALL_NAME_RE =
  /\b(большой|марийский|новат|оперн|балет|филармон|консерватор|дворец\s+спорт|ледовый|арена|стадион)\b/iu;
const INTIMATE_NAME_RE = /\b(камерн|лофт|клуб|бар|рюмочн|speakeasy|спикизи|галере)\b/iu;
const PIER_LOGISTICS_KINDS = new Set(['pier', 'pier_water']);
const BUS_LOGISTICS_KINDS = new Set(['bus']);
const WALKING_LOGISTICS_KINDS = new Set([
  'park',
  'monument',
  'outdoor_location',
  'attraction',
  'temple',
  'gastro',
  'meeting_point',
  'sport_activity_space',
]);

function resolveInstitutionScaleFromKind(type, name) {
  if (MUSEUM_SCALE_KINDS.has(type)) return 'museum';
  if (LARGE_HALL_KINDS.has(type)) return 'large_hall';
  if (INTIMATE_KINDS.has(type)) return 'intimate';
  const text = String(name || '');
  if (LARGE_HALL_NAME_RE.test(text)) return 'large_hall';
  if (INTIMATE_NAME_RE.test(text)) return 'intimate';
  return 'other';
}

function resolveLocationLogisticsFromKind(type, name) {
  if (PIER_LOGISTICS_KINDS.has(type)) return 'pier';
  if (BUS_LOGISTICS_KINDS.has(type)) return 'bus';
  if (WALKING_LOGISTICS_KINDS.has(type)) return 'walking';
  const text = String(name || '').toLowerCase();
  if (/причал|пристань|дебаркадер|набережн/.test(text)) return 'pier';
  if (/автобус|автовокзал|место посадки/.test(text)) return 'bus';
  if (/пешеход|прогулк|двор|улица|площад|парк|сквер/.test(text)) return 'walking';
  return 'other';
}

/** Explicit editorial placeType wins; legacy supplier type is fallback only. */
export function publicVenueRowMatchesTypeFilter(row, typeFilterRaw) {
  const typeSet = new Set(
    String(typeFilterRaw || '')
      .split(',')
      .map((part) =>
        String(part || '')
          .trim()
          .toLowerCase(),
      )
      .filter(Boolean),
  );
  if (!typeSet.size) return true;
  const placeType = String(row?.placeType || '')
    .trim()
    .toLowerCase();
  if (placeType) return typeSet.has(placeType);
  return typeSet.has(
    String(row?.type || '')
      .trim()
      .toLowerCase(),
  );
}

/** Subtype filters use explicit editorial assignments only. */
export function publicVenueRowMatchesSubtypeFilter(row, subtypeFilterRaw) {
  const subtypeSet = new Set(
    String(subtypeFilterRaw || '')
      .split(',')
      .map((part) =>
        String(part || '')
          .trim()
          .toLowerCase(),
      )
      .filter(Boolean),
  );
  if (!subtypeSet.size) return true;
  const subtype = String(row?.placeSubtype || '')
    .trim()
    .toLowerCase();
  if (!subtypeSet.has(subtype)) return false;
  if (
    subtype === 'club' &&
    String(row?.placeType || '')
      .trim()
      .toLowerCase() !== 'venue'
  )
    return false;
  return true;
}

/** A catalog facet can union reviewed subtypes and legacy type fallbacks. */
export function publicVenueRowMatchesCatalogFilter(row, typeFilterRaw, subtypeFilterRaw) {
  if (typeFilterRaw && subtypeFilterRaw) {
    return (
      publicVenueRowMatchesTypeFilter(row, typeFilterRaw) ||
      publicVenueRowMatchesSubtypeFilter(row, subtypeFilterRaw)
    );
  }
  return typeFilterRaw
    ? publicVenueRowMatchesTypeFilter(row, typeFilterRaw)
    : publicVenueRowMatchesSubtypeFilter(row, subtypeFilterRaw);
}
export { resolveInstitutionScaleFromKind, resolveLocationLogisticsFromKind };
