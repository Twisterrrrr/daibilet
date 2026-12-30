import type {
  PublicCatalogListItemDto,
  PublicCityPageDto,
  PublicEventDto,
  PublicEventPageDto,
  PublicSessionDto,
  PublicVenuePageDto,
} from '@daibilet/contracts/public';

import { buildCityFaqItems, visibleCityFaqItems, type CityFaqItem } from '@/lib/city-faq';
import { cityPlacesCatalogHref,buildCatalogHref } from '@/lib/catalog-url';
import { isCityHubSectionHidden, resolveCityHubConfig } from '@/lib/city-hub-config';
import { resolveCityInfo } from '@/lib/cityInfo';
import { getTicketPriceRange, isFlexibleScheduleSession } from '@/lib/event-page-utils';
import { displayEventDescription } from '@/lib/event-description-lead';
import { stripTitleDuplicateLead } from '@/lib/event-description-format';
import { stripSessionDateLines } from '@/lib/event-description-session-lines';
import { evaluateCityIndexability, evaluateRegionIndexability } from '@/lib/hub-indexability';
import { resolveLandingCityName } from '@/lib/landing-city';
import { landingCategoryHref } from '@/lib/landing-routes';
import { canonicalCitySlug,isCityFirstUrlMode,publicEventPlaceHref,cityCanonicalPath, cityHref, eventHref, venueCanonicalPath, venuePageTemplate } from '@/lib/routes';
import { resolveVenueBreadcrumbRegion } from '@/lib/cityRegionHub';
import {
  cityHubPathFromLandingCity,
  landingBreadcrumbLabel,

} from '@/lib/seo-internal-links';
import { eventTypeLabel } from '@/lib/typed-pdp-review';
import { isCityFirstLegacyRouteSlug } from '@/lib/city-first-route-slugs';
import { absoluteUrl } from '@/lib/seo-meta';
import {
  resolvePublicVenueType,
  venueTypeBreadcrumbPlural,
  venueTypeCatalogHref,
} from '@/lib/venue-meta';
import { resolveVenueCuratedFaqItems } from '@/lib/venue-editorial-content';
import { formatPublicTitle } from '@/lib/format-public-title';

const SITE_URL = (process.env.DAIBILET_SITE_URL || 'https://daibilet.ru').replace(/\/$/, '');
const SITE_NAME = 'Дайбилет';

function toAbsoluteUrl(pathOrUrl: string): string {
  const value = String(pathOrUrl || '').trim();
  if (!value) return SITE_URL;
  if (/^https?:\/\//i.test(value)) return value;
  return absoluteUrl(value.startsWith('/') ? value : `/${value}`);
}

export type StructuredBreadcrumb = {
  name: string;
  path: string;
};

/** Хлебные крошки события: Главная → Город → Категория (CHPU) → Title */
export function buildEventBreadcrumbs(event: PublicEventDto): StructuredBreadcrumb[] {
  const path = event.canonicalPath || eventHref(event);
  const crumbs: StructuredBreadcrumb[] = [{ name: 'Главная', path: '/' }];

  if (event.city && (event.citySlug || event.sourceCitySlug || event.city)) {
    crumbs.push({
      name: event.city,
      path: cityHref({
        name: event.city,
        slug: event.citySlug,
        sourceSlug: event.sourceCitySlug,
      }),
    });
  }

  // Taxonomy is the catalogue, not a themed editorial landing.
  const type=event.catalogSubcategory?.slug;
  const typeLabel=eventTypeLabel(type);
  const city=event.citySlug||event.sourceCitySlug||null;
  const canonical=canonicalCitySlug(city);
  const typed=process.env.NEXT_PUBLIC_DAIBILET_TYPED_PDP_REVIEW==='1'&&isCityFirstUrlMode()&&isCityFirstLegacyRouteSlug(canonical);
  if(typeLabel&&type){
    crumbs.push({name:typeLabel,path:typed?'/'+canonical+'/events/'+type:buildCatalogHref({city:city||undefined,category:type})});
  }else{
    crumbs.push({name:'Афиша',path:typed?'/'+canonical+'/events':buildCatalogHref({city:city||undefined})});
  }
  // Never fabricate a slug from a provider/DB ID, or promise an unpublished Place.
  const placeHref=publicEventPlaceHref(event);
  if(placeHref&&event.venue)crumbs.push({name:event.venue,path:placeHref});

  crumbs.push({ name: event.seoH1 || event.title, path });
  return crumbs;
}

/** Хлебные крошки CHPU-листинга: Главная → Город? → Категория */
export function buildLandingBreadcrumbs(input: {
  landingSlug: string;
  citySlug?: string | null;
  landingTitle?: string | null;
  canonicalPath: string;
}): StructuredBreadcrumb[] {
  const crumbs: StructuredBreadcrumb[] = [{ name: 'Главная', path: '/' }];
  const cityName = resolveLandingCityName(input.citySlug);
  const cityHub = cityHubPathFromLandingCity(input.citySlug);
  if (cityName && cityHub) {
    crumbs.push({ name: cityName, path: cityHub });
  }
  crumbs.push({
    name: landingBreadcrumbLabel(input.landingSlug, input.landingTitle),
    path: input.canonicalPath,
  });
  return crumbs;
}

/** ItemList для CHPU-листингов с непустой выдачей. */
export function buildLandingItemListJsonLd(input: {
  sessions: Array<Pick<PublicSessionDto, 'title' | 'slug' | 'sourceSlug' | 'id'>>;
  canonicalPath: string;
  name: string;
}): Record<string, unknown> | null {
  const items = (input.sessions || []).slice(0, 48);
  if (!items.length) return null;

  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: input.name,
    numberOfItems: items.length,
    url: toAbsoluteUrl(input.canonicalPath),
    itemListElement: items.map((session, index) => {
      const path = eventHref(session);
      return {
        '@type': 'ListItem',
        position: index + 1,
        name: session.title,
        url: toAbsoluteUrl(path),
        item: toAbsoluteUrl(path),
      };
    }),
  };
}

/** `/events` index: crawlable event URLs without pretending the listing is an Event detail page. */
export function buildEventsCatalogItemListJsonLd(
  sessions: Array<Pick<PublicCatalogListItemDto, 'title' | 'slug' | 'id'>>,
  name = 'Афиша событий',
  listPath = '/events',
): Record<string, unknown> | null {
  const items = sessions.slice(0, 48);
  if (!items.length) return null;

  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name,
    url: toAbsoluteUrl(listPath),
    numberOfItems: items.length,
    itemListElement: items.map((session, index) => {
      const path = eventHref(session);
      return {
        '@type': 'ListItem',
        position: index + 1,
        name: formatPublicTitle(session.title),
        url: toAbsoluteUrl(path),
        item: toAbsoluteUrl(path),
      };
    }),
  };
}

export function buildCollectionPageJsonLd(input: {
  name: string;
  description?: string | null;
  canonicalPath: string;
  items: Array<{ name: string; path: string }>;
}): Record<string, unknown> {
  const items = input.items.slice(0, 100);
  return {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: input.name,
    description: input.description || undefined,
    url: toAbsoluteUrl(input.canonicalPath),
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: items.length,
      itemListElement: items.map((item, index) => ({
        '@type': 'ListItem',
        position: index + 1,
        name: item.name,
        url: toAbsoluteUrl(item.path),
        item: toAbsoluteUrl(item.path),
      })),
    },
  };
}

/** SSR blocks для CHPU landing: BreadcrumbList + ItemList (если есть офферы). */
export function buildLandingPageJsonLd(input: {
  landingSlug: string;
  citySlug?: string | null;
  landingTitle?: string | null;
  canonicalPath: string;
  sessions: Array<Pick<PublicSessionDto, 'title' | 'slug' | 'sourceSlug' | 'id'>>;
}): Array<Record<string, unknown>> {
  const crumbs = buildLandingBreadcrumbs(input);
  const blocks: Array<Record<string, unknown>> = [buildBreadcrumbListJsonLd(crumbs)];
  const listName = input.citySlug
    ? `${landingBreadcrumbLabel(input.landingSlug, input.landingTitle)} - ${resolveLandingCityName(input.citySlug) || ''}`.trim()
    : landingBreadcrumbLabel(input.landingSlug, input.landingTitle);
  const itemList = buildLandingItemListJsonLd({
    sessions: input.sessions,
    canonicalPath: input.canonicalPath || landingCategoryHref(input.landingSlug, input.citySlug),
    name: listName,
  });
  if (itemList) blocks.push(itemList);
  return blocks;
}

export function buildBreadcrumbListJsonLd(items: StructuredBreadcrumb[]): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      item: toAbsoluteUrl(item.path),
    })),
  };
}

function pickEventSchedule(payload: PublicEventPageDto): {
  startDate?: string;
  endDate?: string;
} {
  const now = Date.now();
  const dated = (payload.sessions ?? [])
    .filter((session) => session.startsAt && !Number.isNaN(Date.parse(session.startsAt)))
    .sort((left, right) => Date.parse(left.startsAt!) - Date.parse(right.startsAt!));
  const future = dated.filter((session) => Date.parse(session.startsAt!) >= now);
  const ongoing = dated.filter((session) =>
    session.endsAt && !Number.isNaN(Date.parse(session.endsAt)) && Date.parse(session.endsAt) > now,
  );
  const chosen = future.find((session) => !isFlexibleScheduleSession(session))
    || future[0]
    || ongoing.find((session) => !isFlexibleScheduleSession(session))
    || ongoing[0]
    || dated.find((session) => !isFlexibleScheduleSession(session))
    || dated[0];
  return chosen?.startsAt ? {
    startDate: chosen.startsAt,
    endDate: chosen.endsAt && !Number.isNaN(Date.parse(chosen.endsAt)) ? chosen.endsAt : undefined,
  } : {};
}

function resolveOfferPrice(payload: PublicEventPageDto): number | null {
  const range = getTicketPriceRange(payload);
  if (range?.min && range.min > 0) return range.min;

  const statsPrice = payload.stats?.priceFrom;
  if (typeof statsPrice === 'number' && statsPrice > 0) return statsPrice;

  const eventPrice = payload.event.priceFrom;
  if (typeof eventPrice === 'number' && eventPrice > 0) return eventPrice;

  return null;
}

/** Schema.org Event (+ Offer при наличии цены). AggregateRating — только при ≥10 реальных отзывов. */
export function buildEventJsonLd(
  payload: PublicEventPageDto,
  options?: { aggregateRating?: { ratingValue: number; reviewCount: number } | null },
): Record<string, unknown> {
  const event = payload.event;
  const path = event.canonicalPath || eventHref(event);
  const canonical = toAbsoluteUrl(path);
  const schedule = pickEventSchedule(payload);
  const image = event.imageUrl ? toAbsoluteUrl(event.imageUrl) : undefined;
  const seoDescription = String(event.seoDescription || '').trim();
  const genericSeo = /^Расписание, цены и билеты на /iu.test(seoDescription);
  const concertLead = displayEventDescription(event).split(/\n\s*\n/u)[0] || '';
  const description =
    genericSeo
      ? concertLead || stripSessionDateLines(seoDescription)
      : stripSessionDateLines(seoDescription) ||
        concertLead ||
        stripTitleDuplicateLead(String(event.description || ''), event.title, event.city) ||
        undefined;
  const price = resolveOfferPrice(payload);

  const locationName = event.venue || event.city || SITE_NAME;
  const location: Record<string, unknown> = {
    '@type': 'Place',
    name: locationName,
    address: {
      '@type': 'PostalAddress',
      addressLocality: event.city || undefined,
      streetAddress: event.venueAddress || undefined,
      addressCountry: 'RU',
    },
  };
  const placeHref=publicEventPlaceHref(event);
  if(placeHref)location.url=toAbsoluteUrl(placeHref);

  const block: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: event.seoH1 || event.title,
    description,
    url: canonical,
    image: image ? [image] : undefined,
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    eventStatus: 'https://schema.org/EventScheduled',
    startDate: schedule.startDate,
    endDate: schedule.endDate,
    location,
    organizer: {
      '@type': 'Organization',
      name: SITE_NAME,
      url: SITE_URL,
    },
  };

  if (price != null) {
    block.offers = {
      '@type': 'Offer',
      url: canonical,
      price: String(Math.round(price)),
      priceCurrency: 'RUB',
      availability: 'https://schema.org/InStock',
    };
  }

  const aggregate = options?.aggregateRating;
  if (aggregate && aggregate.reviewCount >= 10 && aggregate.ratingValue > 0) {
    block.aggregateRating = {
      '@type': 'AggregateRating',
      ratingValue: String(aggregate.ratingValue),
      reviewCount: String(aggregate.reviewCount),
      bestRating: '5',
      worstRating: '1',
    };
  }

  return block;
}

/** SSR blocks для страницы события: Event (+ Offer) и BreadcrumbList. */
export function buildEventPageJsonLd(
  payload: PublicEventPageDto,
  options?: { aggregateRating?: { ratingValue: number; reviewCount: number } | null },
): Array<Record<string, unknown>> {
  const eventLd = buildEventJsonLd(payload, options);
  // Google Rich Results require startDate (GSC: «Отсутствует поле startDate»).
  // Undated events (open-date / no dated sessions) emit no Event block at all
  // instead of invalid markup that blocks rich results for the whole page.
  const blocks: Array<Record<string, unknown>> = [];
  if (eventLd.startDate) blocks.push(eventLd);
  blocks.push(buildBreadcrumbListJsonLd(buildEventBreadcrumbs(payload.event)));
  return blocks;
}

export function buildFaqPageJsonLd(items: CityFaqItem[]): Record<string, unknown> | null {
  if (!items.length) return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: items.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: item.answer,
      },
    })),
  };
}

/** Хлебные крошки города: Главная → Города → City */
export function buildCityBreadcrumbs(payload: PublicCityPageDto): StructuredBreadcrumb[] {
  const city = payload.city;
  const path = cityCanonicalPath(city);
  return [
    { name: 'Главная', path: '/' },
    { name: 'Города', path: '/cities' },
    { name: city.seoH1 || city.name, path },
  ];
}

/** SSR blocks для city page: FAQPage (если не thin) + BreadcrumbList. */
export function buildCityPageJsonLd(payload: PublicCityPageDto): Array<Record<string, unknown>> {
  if (payload.city.type === 'region') {
    return buildRegionPageJsonLd(payload);
  }

  const city = payload.city;
  const canonicalPath = cityCanonicalPath(city);
  const blocks: Array<Record<string, unknown>> = [
    {
      '@context': 'https://schema.org',
      '@type': 'City',
      name: city.seoH1 || city.name,
      description: city.seoDescription || undefined,
      url: toAbsoluteUrl(canonicalPath),
      containedInPlace: {
        '@type': 'Country',
        name: 'Россия',
      },
    },
    buildBreadcrumbListJsonLd(buildCityBreadcrumbs(payload)),
  ];

  const decision = evaluateCityIndexability({
    events: payload.stats?.events ?? payload.city.events ?? 0,
    slug: payload.city.slug,
    sourceSlug: payload.city.sourceSlug,
    isIndexable: payload.city.isIndexable,
  });

  if (decision.indexable) {
    const faq = buildFaqPageJsonLd(visibleCityFaqItems(
      city.name,
      resolveCityInfo(city.slug, city.sourceSlug)?.faq,
      buildCityFaqItems(payload),
    ));
    if (faq) blocks.unshift(faq);

    const suburbs = resolveCityInfo(city.slug, city.sourceSlug)?.significantSuburbs || [];
    if (suburbs.length) {
      blocks.push({
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        name: `Значимые пригороды: ${city.name}`,
        numberOfItems: suburbs.length,
        itemListElement: suburbs.map((suburb, index) => ({
          '@type': 'ListItem',
          position: index + 1,
          item: {
            '@type': 'Place',
            name: suburb.name,
            description: suburb.desc,
            containsPlace: (suburb.places || []).map((place) => ({
              '@type': 'Place',
              name: place.name,
              description: place.desc || undefined,
            })),
          },
        })),
      });
    }

    const hubConfig = resolveCityHubConfig(city.slug || city.sourceSlug || '');
    const eligibleVenues = (payload.venues || []).filter((venue) => venue.id && venue.name);
    const venues = isCityHubSectionHidden(hubConfig, 'venues')
      ? []
      : [
          ...eligibleVenues.filter((venue) => venuePageTemplate(venue.type) !== 'location'),
          ...eligibleVenues.filter((venue) => venuePageTemplate(venue.type) === 'location'),
        ].slice(0, Math.max(1, hubConfig?.venuesTopN ?? 6));
    if (venues.length) {
      blocks.push({
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        name: `Места и площадки: ${city.name}`,
        url: toAbsoluteUrl(cityPlacesCatalogHref(city.slug || city.sourceSlug || '')),
        numberOfItems: venues.length,
        itemListElement: venues.map((venue, index) => {
          const path = venueCanonicalPath(venue);
          return {
            '@type': 'ListItem',
            position: index + 1,
            item: {
              '@type': 'Place',
              name: venue.seoH1 || venue.title || venue.name,
              url: toAbsoluteUrl(path),
              address: venue.address
                ? {
                    '@type': 'PostalAddress',
                    addressLocality: city.name,
                    streetAddress: venue.address,
                    addressCountry: 'RU',
                  }
                : undefined,
            },
          };
        }),
      });
    }
  }

  return blocks;
}

/** Region hub: BreadcrumbList + FAQPage + ItemList(Place). */
export function buildRegionPageJsonLd(payload: PublicCityPageDto): Array<Record<string, unknown>> {
  const city = payload.city;
  const path = cityCanonicalPath(city);
  const childEventTotal = (payload.childCities || []).reduce(
    (sum, item) => sum + (Number(item.eventCount) || 0),
    0,
  );
  const decision = evaluateRegionIndexability({
    childEventTotal: childEventTotal || payload.stats?.events || city.events || 0,
    isIndexable: city.isIndexable,
  });

  const blocks: Array<Record<string, unknown>> = [
    buildBreadcrumbListJsonLd([
      { name: 'Главная', path: '/' },
      { name: 'Направления', path: '/cities' },
      { name: city.seoH1 || city.name, path },
    ]),
  ];

  if (!decision.indexable) return blocks;

  const faqItems = (payload.regionInfo?.faq || [])
    .filter((item) => item.q?.trim() && item.a?.trim())
    .map((item) => ({ question: item.q, answer: item.a }));
  const faq = buildFaqPageJsonLd(faqItems);
  if (faq) blocks.unshift(faq);

  const places = (payload.regionInfo?.topPlaces || []).filter((place) => place.name?.trim());
  if (places.length) {
    blocks.push({
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      name: `Куда съездить в ${city.name}`,
      itemListElement: places.map((place, index) => ({
        '@type': 'ListItem',
        position: index + 1,
        item: {
          '@type': 'Place',
          name: place.name,
          description: place.desc || undefined,
        },
      })),
    });
  }

  return blocks;
}

/**
 * Хлебные крошки площадки / локации:
 * - крупный город: Главная → Город → Тип → Title
 * - мелкий с region: Главная → Область → Город → Тип → Title
 * Без промежуточного «Площадки» / «Локации». Ссылка типа → хаб города
 * (фильтр `?type=` в UI каталога пока не URL-driven). Регион → `/cities/{regionSlug}`.
 */
export function buildVenueBreadcrumbs(payload: PublicVenuePageDto): StructuredBreadcrumb[] {
  const venue = payload.venue;
  const path = venueCanonicalPath(venue);
  const venueTitle = venue.seoH1 || venue.title || venue.name;
  const publicType = resolvePublicVenueType(venue.type, venueTitle);
  const crumbs: StructuredBreadcrumb[] = [{ name: 'Главная', path: '/' }];

  const hasCity = Boolean(venue.city && venue.city !== 'Не указан');
  const cityPath = hasCity
    ? cityHref({
        name: venue.city,
        slug: venue.citySlug,
      })
    : null;

  const region = resolveVenueBreadcrumbRegion({
    city: venue.city,
    citySlug: venue.citySlug,
    regionSlug: venue.regionSlug,
    regionTitle: venue.regionTitle,
  });
  if (region) {
    crumbs.push({
      name: region.name,
      path: cityHref({ name: region.name, slug: region.slug, type: 'region' }),
    });
  }

  if (hasCity && cityPath) {
    crumbs.push({ name: venue.city, path: cityPath });
  }

  crumbs.push({
    name: venueTypeBreadcrumbPlural(publicType, venueTitle),
    path: venueTypeCatalogHref({
      type: publicType,
      name: venueTitle,
      city: hasCity ? venue.city : null,
    }),
  });

  crumbs.push({ name: venueTitle, path });
  return crumbs;
}

/**
 * Schema.org Place for venue PDP (+ GeoCoordinates).
 * Institution → EventVenue+Place (ticketed indoor). Location → TouristAttraction+Place.
 */
export function buildVenuePlaceJsonLd(payload: PublicVenuePageDto): Record<string, unknown> {
  const venue = payload.venue;
  const path = venueCanonicalPath(venue);
  const canonical = toAbsoluteUrl(path);
  const image = venue.heroImageUrl ? toAbsoluteUrl(venue.heroImageUrl) : undefined;
  const description = venue.seoDescription || venue.shortDescription || venue.description || undefined;
  const isLocation = venuePageTemplate(venue.type) === 'location';
  const placeTypes = isLocation
    ? (['TouristAttraction', 'Place'] as const)
    : (['EventVenue', 'Place'] as const);

  const block: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': venue.type === 'concert_hall' ? 'PerformingArtsTheater' : [...placeTypes],
    name: venue.seoH1 || venue.title || venue.name,
    description,
    url: canonical,
    image: image ? [image] : undefined,
    telephone: venue.phone || undefined,
    address: {
      '@type': 'PostalAddress',
      addressLocality: venue.city && venue.city !== 'Не указан' ? venue.city : undefined,
      streetAddress: venue.address || undefined,
      addressCountry: 'RU',
    },
  };

  if (
    typeof venue.latitude === 'number' &&
    typeof venue.longitude === 'number' &&
    Number.isFinite(venue.latitude) &&
    Number.isFinite(venue.longitude)
  ) {
    block.geo = {
      '@type': 'GeoCoordinates',
      latitude: venue.latitude,
      longitude: venue.longitude,
    };
  }

  return block;
}

/** Upcoming venue sessions as Event nodes (schedule in SERP). Cap keeps payload lean. */
export function buildVenueEventListJsonLd(
  payload: PublicVenuePageDto,
  limit = 12,
): Record<string, unknown> | null {
  const venue = payload.venue;
  const venueName = venue.seoH1 || venue.title || venue.name;
  const venueUrl = toAbsoluteUrl(venueCanonicalPath(venue));
  const sessions = (payload.sessions || [])
    .filter((session) => (session.slug || session.id) && session.startsAt)
    .slice(0, limit);
  if (!sessions.length) return null;

  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: `Афиша: ${venueName}`,
    numberOfItems: sessions.length,
    itemListElement: sessions.map((session, index) => {
      const path = eventHref(session);
      const title = formatPublicTitle(session.title || 'Событие');
      const eventBlock: Record<string, unknown> = {
        '@type': 'Event',
        name: title,
        url: toAbsoluteUrl(path),
        eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
        eventStatus: 'https://schema.org/EventScheduled',
        location: {
          '@type': 'Place',
          name: venueName,
          url: venueUrl,
        },
      };
      if (session.startsAt) eventBlock.startDate = session.startsAt;
      if (session.imageUrl) eventBlock.image = [toAbsoluteUrl(session.imageUrl)];
      if (typeof session.priceFrom === 'number' && Number.isFinite(session.priceFrom)) {
        eventBlock.offers = {
          '@type': 'Offer',
          url: toAbsoluteUrl(path),
          price: String(Math.round(session.priceFrom)),
          priceCurrency: 'RUB',
          availability: 'https://schema.org/InStock',
        };
      }
      return {
        '@type': 'ListItem',
        position: index + 1,
        item: eventBlock,
      };
    }),
  };
}

/** SSR blocks для venue/location: Place (+ EventVenue|TouristAttraction), FAQ, Events, Breadcrumbs. */
export function buildVenuePageJsonLd(payload: PublicVenuePageDto): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [
    buildVenuePlaceJsonLd(payload),
    buildBreadcrumbListJsonLd(buildVenueBreadcrumbs(payload)),
  ];
  // PDP layouts show only curated questions; do not mark up generic FAQ absent from HTML.
  const faq = buildFaqPageJsonLd(resolveVenueCuratedFaqItems(payload.venue.slug));
  if (faq) blocks.push(faq);
  const events = buildVenueEventListJsonLd(payload);
  if (events) blocks.push(events);
  return blocks;
}
