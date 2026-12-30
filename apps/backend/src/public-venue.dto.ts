import { buildPublicVenuePage, buildPublicVenuesCatalog, buildPublicVenueEventCounts } from './public-venue-read.js';
import { createPublicVenueListCache } from './public-venue-list-cache.js';
import { createPublicVenuePageCache } from './public-venue-page-cache.js';
import { getPublicCatalogSessionsSoft, readVenuePageCatalogEpoch } from './public-catalog.dto.js';
import { PublicCatalogUnavailableError } from './public-catalog-unavailable.js';
import { createDb } from './db.js';
import { resolveProjectRoot } from './project-root.js';
import { prisma } from '@daibilet/db';
import type {
  PublicPdpDocumentDto,
  PublicVenueDto,
  PublicVenuePageDto,
  PublicVenuesDto,
} from './types/public.js';

const projectRoot = resolveProjectRoot(import.meta.url);

const listCache = createPublicVenueListCache<PublicVenuesDto>(
  async (params, forceRefresh) =>
    (await buildPublicVenuesCatalog(getLegacyDb(), params, {
      freshHub: forceRefresh,
      awaitFreshHub: true,
    })) as PublicVenuesDto,
  (payload) => (payload.venues?.length ?? 0) + (payload.pins?.length ?? 0),
);
const pageCache = createPublicVenuePageCache<PublicVenuePageDto>(async (venueSlugOrId) => {
  const payload = (await buildPublicVenuePage(getLegacyDb(), venueSlugOrId)) as PublicVenuePageDto | null;
  return payload ? withTypedVenueSeoFallbacks(await attachReadyPdp(payload)) : null;
}, Date.now, readVenuePageCatalogEpoch);
let legacyDb: ReturnType<typeof createDb> | null = null;

function getLegacyDb() {
  if (!legacyDb) legacyDb = createDb(projectRoot);
  return legacyDb;
}

export function clearPublicVenueDtoCache(): void {
  listCache.clear();
  pageCache.clear();
}

export async function buildPublicVenuesDto(
  searchParams: URLSearchParams = new URLSearchParams(),
  forceRefresh = false,
): Promise<PublicVenuesDto> {
  return listCache.read(searchParams, forceRefresh);
}

export async function buildPublicVenueDto(
  venueSlugOrId: string,
  forceRefresh = false,
): Promise<PublicVenuePageDto | null> {
  if (readVenuePageCatalogEpoch() === null) {
    // Prepare the initial generation once; never use an expired positive or negative PDP.
    const sessions = await getPublicCatalogSessionsSoft(2_500, { hydrateSlots: false });
    if (sessions === null || readVenuePageCatalogEpoch() === null) throw new PublicCatalogUnavailableError();
  }
  return pageCache.read(venueSlugOrId, forceRefresh);
}

async function attachReadyPdp(payload: PublicVenuePageDto): Promise<PublicVenuePageDto> {
  let document;
  try {
    document = await prisma.pdpDocument.findUnique({
      where: { venueId: payload.venue.id },
      select: { variant: true, status: true, content: true },
    });
  } catch (error) {
    // Rollouts must not take existing public venue pages down if the editorial table
    // has not been migrated yet. The optional PDP stays hidden until the schema is ready.
    console.warn('[public-venue-pdp] optional document lookup failed', error);
    return { ...payload, pdp: null };
  }
  if (!document || document.status !== 'READY') return { ...payload, pdp: null };
  return {
    ...payload,
    pdp: {
      variant: document.variant,
      content: document.content as PublicPdpDocumentDto['content'],
    },
  };
}

function withTypedVenueSeoFallbacks(payload: PublicVenuePageDto): PublicVenuePageDto {
  const venue = payload.venue;
  const cityLabel = venue.city && venue.city !== 'Не указан' ? ` в городе ${venue.city}` : '';
  return {
    ...payload,
    venue: {
      ...venue,
      seoH1: venue.seoH1 ?? venue.title ?? venue.name,
      seoTitle: venue.seoTitle ?? `${venue.title || venue.name}: события и билеты | Дайбилет`,
      seoDescription: venue.seoDescription ??
        `${venue.title || venue.name}${cityLabel}: афиша событий, ближайшие даты, цены и билеты.`,
      canonicalPath: venue.canonicalPath ?? `/venues/${venue.slug}`,
    },
  };
}

export async function buildPublicVenueEventCountsDto(venueIds: string[]) {
  return buildPublicVenueEventCounts(venueIds);
}

function venueCatalogCore(venue: PublicVenueDto) {
  return {
    id: venue.id,
    slug: venue.slug,
    name: venue.name,
    city: venue.city,
    type: venue.type,
    heroImageUrl: venue.heroImageUrl,
    events: venue.events,
    shortDescription: venue.shortDescription,
  };
}

export { venueCatalogCore };
