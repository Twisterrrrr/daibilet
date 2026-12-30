import type { PublicSessionDto } from '@daibilet/contracts/public';
import { venueTemplate } from '@/lib/venue-kind-mapping';

type EventRouteSource = Pick<PublicSessionDto, 'id' | 'slug' | 'sourceSlug' | 'eventPageSlug' | 'eventPagePublishedSlug' | 'eventPageIndexableSlug' | 'seoImportPending' | 'title'>;
type CityRouteSource = { slug?: string | null; sourceSlug?: string | null; name: string; type?: string | null };
type VenueRouteSource = { id: string; slug?: string | null; name: string; type?: string | null };

const CYRILLIC_MAP: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
  х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

const CITY_SLUG_ALIASES: Record<string, string> = {
  moskva: 'moscow',
  'nizhniy-novgorod': 'nizhny-novgorod',
  'velikiy-novgorod': 'veliky-novgorod',
};

const CITY_API_SLUGS_BY_PUBLIC_SLUG: Record<string, string> = {
  'nizhny-novgorod': 'nizhniy-novgorod',
  'veliky-novgorod': 'velikiy-novgorod',
};

export function canonicalCitySlug(value?: string | null): string {
  const normalized = normalizeSlug(value);
  return CITY_SLUG_ALIASES[normalized] || normalized;
}

/** Map a reviewed public spelling to the slug currently accepted by the API. */
export function cityLookupSlug(value: string): string {
  const canonical = canonicalCitySlug(value);
  return CITY_API_SLUGS_BY_PUBLIC_SLUG[canonical] || canonical;
}

export function eventHref(event: EventRouteSource): string {
  return `/events/${eventSlug(event)}`;
}

export function eventSlug(event: EventRouteSource): string {
  const stablePageSlug = normalizeSlug(event.eventPagePublishedSlug || event.eventPageIndexableSlug);
  if (stablePageSlug && !isOpaqueId(stablePageSlug)) return stablePageSlug;
  const explicitSlug = normalizeSlug(event.slug);
  if (explicitSlug && !isOpaqueId(explicitSlug)) return explicitSlug;
  const sourceSlug = normalizeSlug(event.sourceSlug);
  if (sourceSlug && !isOpaqueId(sourceSlug)) return sourceSlug;
  const titleSlug = normalizeSlug(event.title) || 'event';
  return `${titleSlug}-${normalizeSlug(event.id) || event.id}`;
}

export function eventSitemapSlug(event: EventRouteSource): string | null {
  if (event.eventPageIndexableSlug) return event.eventPageIndexableSlug;
  if (event.eventPagePublishedSlug || event.seoImportPending === true) return null;
  return eventSlug(event);
}

export function cityHref(city: CityRouteSource): string {
  const slug = citySlug(city);
  if (isCityFirstUrlMode()) return city.type === 'region' ? `/regions/${slug}` : `/${slug}`;
  return `/cities/${slug}`;
}

export function isCityFirstUrlMode(): boolean {
  return process.env.NEXT_PUBLIC_CITY_URL_MODE === 'city-first';
}

export function citySlug(city: CityRouteSource): string {
  for (const candidate of [city.slug, city.sourceSlug]) {
    const normalized = normalizeSlug(candidate);
    if (normalized && !isOpaqueId(normalized)) return canonicalCitySlug(normalized);
  }
  return normalizeSlug(city.name) || 'city';
}

/**
 * Keep city canonicals on the public Latin route when stored metadata points
 * back to the same city through a legacy Cyrillic/alias URL. Explicit
 * cross-city canonical overrides remain intact.
 */
export function cityCanonicalPath(
  city: CityRouteSource & { canonicalPath?: string | null },
): string {
  const href = cityHref(city);
  const stored = String(city.canonicalPath || '').trim();
  if (!stored) return href;

  let pathname = stored;
  try {
    pathname = new URL(stored, 'https://daibilet.ru').pathname;
  } catch {
    return href;
  }

  const match = pathname.match(/^\/(?:cities|regions)\/([^/]+)\/?$/i);
  if (!match) return stored;

  let storedSlug = match[1];
  try {
    storedSlug = decodeURIComponent(storedSlug);
  } catch {
    // Keep the raw segment; normalizeSlug will safely reduce it below.
  }

  const aliases = [city.slug, city.sourceSlug, city.name]
    .map((value) => canonicalCitySlug(value))
    .filter(Boolean);
  return aliases.includes(canonicalCitySlug(storedSlug)) ? href : stored;
}

/** Городская афиша в city-first mode; legacy mode keeps the CityPage anchor. */
export function cityEventsHref(city: CityRouteSource): string {
  return isCityFirstUrlMode()
    ? `${cityHref(city).replace(/\/$/, '')}/events`
    : `${cityHref(city)}#affiche`;
}

/** Public Place identity must be explicitly admitted, not derived from an Event or provider ID. */
export function publicEventPlaceHref(event:{venuePageIndexable?:boolean;venueSlug?:string|null;venueId?:string|null;venue?:string|null;venueKind?:string|null}):string|null{
 const slug=event.venueSlug;
 if(event.venuePageIndexable!==true||!event.venue||!slug||!(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).test(slug)||isOpaqueId(slug))return null;
 return venueHref({id:event.venueId||slug,slug,name:event.venue,type:event.venueKind});
}

export function venueHref(venue: VenueRouteSource): string {
  const base = venuePageTemplate(venue.type) === 'location' ? '/locations' : '/venues';
  return `${base}/${venueSlug(venue)}`;
}

/**
 * Prefer stored canonicalPath only when its route family matches venue type.
 * Mismatched `/locations` vs `/venues` paths caused permanentRedirect loops.
 */
export function venueCanonicalPath(
  venue: VenueRouteSource & { canonicalPath?: string | null },
): string {
  const href = venueHref(venue);
  const stored = String(venue.canonicalPath || '').trim();
  if (!stored) return href;
  const storedFamily = stored.startsWith('/locations/')
    ? 'location'
    : stored.startsWith('/venues/')
      ? 'institution'
      : null;
  if (!storedFamily) return href;
  if (storedFamily !== venuePageTemplate(venue.type)) return href;
  return stored.startsWith('/') ? stored : `/${stored}`;
}

export function venueSlug(venue: VenueRouteSource): string {
  const rawSlug = String(venue.slug || '').trim();
  if (rawSlug) {
    const normalized = normalizeSlug(rawSlug);
    if (normalized && !isOpaqueId(normalized)) return normalized;
  }
  const fromName = normalizeSlug(venue.name);
  const idPart = String(venue.id || '').replace(/^venue_/, '');
  if (fromName) return `${fromName}-${normalizeSlug(idPart) || idPart}`;
  return normalizeSlug(idPart) || idPart;
}

/** Family/template из единого mapping (venue-kind-mapping.ts). */
export function venuePageTemplate(type?: string | null): 'institution' | 'location' {
  return venueTemplate(type);
}

export function venueCatalogHref(template: 'institution' | 'location' = 'institution'): string {
  return template === 'location' ? '/locations' : '/venues';
}

export function sessionVenueHref(
  session: Pick<PublicSessionDto, 'venueId' | 'venueSlug' | 'venue' | 'venueKind'>,
): string | null {
  if (!session.venueSlug && !session.venueId) return null;
  return venueHref({
    id: session.venueId || session.venueSlug || '',
    slug: session.venueSlug,
    name: session.venue,
    type: session.venueKind,
  });
}

/**
 * Транслитерация кириллицы → латиница для CHPU slug (import/create/href).
 * Совместима с `publicCitySlug` в backend dto.js.
 */
export function transliterateSlug(value?: string | null): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .split('')
    .map((char) => CYRILLIC_MAP[char] ?? char)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
}

function normalizeSlug(value?: string | null): string {
  return transliterateSlug(value);
}

function isOpaqueId(value: string): boolean {
  return /^[a-f0-9]{20,}$/i.test(value) || /^c[a-z0-9]{20,}$/i.test(value);
}
