import type { PublicCatalogDiskIndexes } from './public-catalog-disk-cache.js';
import { MIN_DISPLAY_PRICE_RUB } from './catalog-availability.js';
import { canonicalSessionPierKey, sessionHasCoverImage } from './public-catalog-grouping.js';
import { pickCatalogSubcategories } from './public-catalog.mapper.js';
import { publicDestinationFromSession } from './public-destination.js';
import { LANDING_RULES } from './landing-rules.js';
import type { PublicSessionDto } from './types/public.js';

const CITY_SLUG_CANONICAL: Record<string, string> = {
  moscow: 'moskva', moskva: 'moskva',
  'saint-petersburg': 'sankt-peterburg', 'sankt-peterburg': 'sankt-peterburg',
  'nizhny-novgorod': 'nizhniy-novgorod', 'nizhniy-novgorod': 'nizhniy-novgorod', 'nizhnii-novgorod': 'nizhniy-novgorod',
  'veliky-novgorod': 'velikiy-novgorod', 'velikiy-novgorod': 'velikiy-novgorod',
  rostov: 'rostov-na-donu', 'rostov-on-don': 'rostov-na-donu', 'rostov-na-donu': 'rostov-na-donu',
  'hanty-mansiysk': 'hanty-mansiysk', 'khanty-mansiysk': 'hanty-mansiysk',
  novokuzneck: 'novokuzneck', novokuznetsk: 'novokuzneck',
};

function canonicalCitySlug(value: string): string {
  const slug = legacyCatalogSlug(value);
  return CITY_SLUG_CANONICAL[slug] || slug;
}

// Keep the legacy slug-key semantics local and lightweight for the DTO worker;
// importing the full public event DTO here would pull its database graph.
function legacyCatalogSlug(value: string): string {
  const letters: Record<string, string> = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
    к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
    х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  };
  return String(value || '').trim().toLowerCase().split('').map((character) => letters[character] ?? character)
    .join('').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-');
}

function destinationIndexKeys(session: PublicSessionDto): Set<string> {
  const destination = publicDestinationFromSession(session);
  const keys = new Set<string>();
  const add = (value?: string | null) => {
    const normalized = String(value || '').trim();
    if (!normalized) return;
    keys.add(normalized.toLowerCase());
    const canonical = canonicalCitySlug(normalized);
    if (canonical) keys.add(canonical.toLowerCase());
  };
  add(destination.id);
  add(destination.slug);
  add(destination.sourceSlug);
  add(destination.name);
  add(session.cityId);
  add(session.sourceCitySlug);
  add(session.city);
  return keys;
}

function buildListIndex(sessions: PublicSessionDto[], keysFor: (session: PublicSessionDto) => string[]): Map<string, PublicSessionDto[]> {
  const index = new Map<string, PublicSessionDto[]>();
  for (const session of sessions) {
    for (const key of keysFor(session)) {
      const values = index.get(key) || [];
      values.push(session);
      index.set(key, values);
    }
  }
  return index;
}

export function buildPublicCatalogLegacyFacets(sessions: PublicSessionDto[]) {
  const count = (values: string[]) => {
    const counts = new Map<string, number>();
    for (const value of values) if (value) counts.set(value, (counts.get(value) || 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ru'));
  };
  const max = sessions.map((session) => session.priceFrom)
    .filter((price): price is number => typeof price === 'number' && Number.isFinite(price) && price >= MIN_DISPLAY_PRICE_RUB)
    .sort((a, b) => a - b).at(-1);
  const candidates = [500, 1000, 1500, 2000, 3000, 5000].filter((price) => Number.isFinite(max) && price <= max!);
  const priceSteps = candidates.length ? candidates : [1000, 2000, 3000];
  return {
    cities: count(sessions.map((session) => session.destination || session.city || ''))
      .filter(([name, events]) => name !== 'Не указан' && events >= 1).map(([name, events]) => ({ name, events })),
    categories: count(sessions.map((session) => session.category || '')).map(([name, events]) => ({ name, events })),
    subcategories: count(sessions.flatMap((session) => pickCatalogSubcategories(session, 8)))
      .filter(([name]) => name.length <= 32).slice(0, 24).map(([name, events]) => ({ name, events })),
    landings: count(sessions.flatMap((session) => session.landingSlugs || []))
      .map(([slug, events]) => ({ slug, title: LANDING_RULES.find((rule) => rule.slug === slug)?.title || slug.split('-').filter(Boolean).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' '), events })),
    priceSteps,
  };
}

function toLists(index: Map<string, PublicSessionDto[]>) {
  const result = Object.create(null) as Record<string, string[]>;
  for (const [key, rows] of index) result[key] = rows.map((row) => row.id).filter(Boolean);
  return result;
}

export function buildPublicCatalogLegacyIndexes(sessions: PublicSessionDto[]) {
  const destinations = buildListIndex(sessions, (session) => [...destinationIndexKeys(session)]);
  const venues = buildListIndex(sessions, (session) => {
    const pierKey = canonicalSessionPierKey(session);
    return [
      session.venueId || '', session.venueSlug || '',
      ...(session.venueSlug ? [canonicalCitySlug(session.venueSlug)] : []),
      ...(pierKey ? [`pier:${pierKey}`] : []),
    ].filter(Boolean).map((key) => key.toLowerCase());
  });
  const slugIndex = new Map<string, PublicSessionDto>();
  for (const session of sessions) {
    for (const key of [session.id, session.slug, session.sourceSlug, session.sourceSlug && legacyCatalogSlug(session.sourceSlug), session.slug && legacyCatalogSlug(session.slug), ...(session.groupEventIds || [])]) {
      if (key && !slugIndex.has(key.toLowerCase())) slugIndex.set(key.toLowerCase(), session);
    }
  }
  const catalogFacets = buildPublicCatalogLegacyFacets(sessions.filter(sessionHasCoverImage));
  return { destinationIndex: destinations, venueIndex: venues, slugIndex, catalogFacets };
}

export function serializePublicCatalogLegacyIndexes(sessions: PublicSessionDto[]): PublicCatalogDiskIndexes {
  const { destinationIndex, venueIndex, slugIndex, catalogFacets } = buildPublicCatalogLegacyIndexes(sessions);
  return {
    destinationIndex: toLists(destinationIndex),
    venueIndex: toLists(venueIndex),
    slugIndex: Object.fromEntries([...slugIndex].map(([key, row]) => [key, row.id])),
    catalogFacets,
  };
}

export function hydratePublicCatalogLegacyIndexes(sessions: PublicSessionDto[], serialized: PublicCatalogDiskIndexes | null | undefined) {
  if (!serialized || typeof serialized !== 'object') return null;
  const byId = new Map(sessions.map((session) => [String(session.id), session]));
  const hydrateList = (record: Record<string, string[]>) => new Map(Object.entries(record || {}).flatMap(([key, ids]) => {
    const rows = (Array.isArray(ids) ? ids : []).map((id) => byId.get(String(id))).filter((row): row is PublicSessionDto => Boolean(row));
    return rows.length ? [[key, rows] as const] : [];
  }));
  const slugIndex = new Map(Object.entries(serialized.slugIndex || {}).flatMap(([key, id]) => {
    const row = byId.get(String(id));
    return row ? [[key, row] as const] : [];
  }));
  return {
    destinationIndex: hydrateList(serialized.destinationIndex),
    venueIndex: hydrateList(serialized.venueIndex),
    slugIndex,
    catalogFacets: serialized.catalogFacets || buildPublicCatalogLegacyFacets(sessions.filter(sessionHasCoverImage)),
  };
}

