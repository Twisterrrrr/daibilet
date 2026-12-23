import type {
  ApiEnvelope,
  DateTimeSlot,
  DestinationType,
  FacetCount,
  PurchaseFields,
  Readiness,
  SeoFields,
  TimeBucket,
} from './common.js';
import type { LandingContentBlockDto } from './landing.js';
import type { PublishedDestinationPdpDto } from '@daibilet/contracts/city-pdp';

export type CatalogListKey = 'family_kids' | 'family_all' | 'free' | 'weekend';
export interface CatalogTaxonomyLabel { slug: string; title: string }
export interface CatalogListLabel { key: CatalogListKey; title: string }

export interface PublicStatsDto extends ApiEnvelope {
  events: number;
  cities: number;
  venues: number;
  landings?: number;
}

export interface PublicDestinationDto {
  id?: string;
  slug?: string;
  sourceSlug?: string;
  name: string;
  type: DestinationType;
  events: number;
  venues: number;
  categories: FacetCount[];
}

export interface PublicLandingDto extends SeoFields {
  slug: string;
  type?: 'CITY' | 'MULTI_CITY' | string;
  title: string;
  subtitle: string;
  chips: string[];
  events: number;
  venues: number;
  priceFrom?: number | null;
  imageUrl?: string | null;
  heroTitle?: string | null;
  heroSubtitle?: string | null;
  heroBadge?: string | null;
  heroImageUrl?: string | null;
  strength: 'ready' | 'seed' | 'empty';
}

export interface PublicSessionDto extends PurchaseFields {
  id: string;
  /** Applies to the physical fallback of this card, never to a stable EventPage. */
  seoImportPending?: true;
  slug?: string | null;
  eventPageSlug?: string | null;
  eventPagePublishedSlug?: string | null;
  eventPageIndexableSlug?: string | null;
  sourceSlug?: string | null;
  groupKey?: string | null;
  groupEventIds?: string[];
  groupedEventsCount?: number;
  sessionCount?: number;
  /** Cities count for cross-city merged events (excluding current city). */
  peerCityCount?: number;
  upcomingSlots?: Array<DateTimeSlot & Pick<PurchaseFields, 'purchaseUrl'>>;
  landingSlugs?: string[];
  title: string;
  cityId?: string | null;
  citySlug?: string | null;
  sourceCitySlug?: string | null;
  city: string;
  destination: string;
  destinationType: DestinationType;
  venueId?: string | null;
  venueSlug?: string | null;
  venue: string;
  venueMetroStation?: string | null;
  venueAddress?: string | null;
  venueKind: string;
  offerTitle?: string | null;
  offerSourceCode?: string | null;
  category: string;
  catalogCategory?: CatalogTaxonomyLabel | null;
  catalogSubcategory?: CatalogTaxonomyLabel | null;
  catalogLists?: CatalogListLabel[];
  tagLabels?: string[];
  subcategories?: string[];
  tags: string[];
  kind?: string | null;
  sourceStatus?: string | null;
  ageLimit?: string | null;
  description?: string | null;
  startsAt: string;
  dateLabel: string;
  timeLabel: string;
  timeBucket: TimeBucket;
  timeZone?: string | null;
  priceFrom?: number | null;
  priceTo?: number | null;
  vacant?: number | null;
  imageUrl?: string | null;
  rating?: { value: number; count: number } | null;
  manualLandingStatus?: string | null;
}

export interface PublicCatalogListItemDto extends PurchaseFields {
  id: string;
  slug?: string | null;
  eventPageSlug?: string | null;
  groupKey?: string | null;
  groupEventIds?: string[];
  groupedEventsCount?: number;
  sessionCount?: number;
  upcomingSlots?: Array<
    Pick<DateTimeSlot, 'id' | 'eventId' | 'startsAt' | 'dateLabel' | 'timeLabel'> &
      Pick<PurchaseFields, 'purchaseUrl'> & { vacant?: number | null }
  >;
  title: string;
  citySlug?: string | null;
  city: string;
  destination: string;
  destinationType: DestinationType;
  venueSlug?: string | null;
  venue: string;
  venueMetroStation?: string | null;
  venueKind: string;
  category: string;
  subcategories?: string[];
  tags: string[];
  kind?: string | null;
  sourceStatus?: string | null;
  ageLimit?: string | null;
  startsAt: string;
  dateLabel: string;
  timeLabel: string;
  timeBucket: TimeBucket;
  priceFrom?: number | null;
  priceTo?: number | null;
  vacant?: number | null;
  imageUrl?: string | null;
  rating?: { value: number; count: number } | null;
}

export interface PublicCatalogDto extends ApiEnvelope {
  items: PublicCatalogListItemDto[];
  sessions?: PublicCatalogListItemDto[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  /** Snapshot generation id of the catalog cut this page was built from. */
  catalogRevision?: string | null;
  facets: {
    cities: FacetCount[];
    categories: FacetCount[];
    subcategories: FacetCount[];
    tags?: FacetCount[];
    catalogLists?: Array<CatalogListLabel & { events: number }>;
    landings: Array<{ slug: string; title: string; events: number }>;
    priceSteps: number[];
  };
}

export interface PublicVenueDto extends SeoFields {
  id: string;
  slug?: string | null;
  name: string;
  title?: string;
  city: string;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  metroStation?: string | null;
  nextEvent?: { title: string; dateLabel: string } | null;
  wayToFind?: string | null;
  parkingInfo?: string | null;
  type: string;
  pageStatus?: string | null;
  description?: string | null;
  shortDescription?: string | null;
  heroImageUrl?: string | null;
  hasEditorialPack?: boolean;
  mustSee?: boolean;
  events: number;
  categories: Record<string, number>;
}

export interface PublicCityDto extends SeoFields {
  id: string;
  slug: string;
  sourceSlug?: string | null;
  name: string;
  title: string;
  type: DestinationType;
  isDestination?: boolean;
  events: number;
  venues: number;
  categories: Record<string, number>;
  heroImageUrl?: string | null;
  pdp?: PublishedDestinationPdpDto | null;
}

export interface PublicEventDto extends SeoFields, PurchaseFields {
  id: string;
  slug: string;
  sourceSlug?: string | null;
  sourceCode?: string | null;
  externalId?: string | null;
  widgetProvider?: string | null;
  widgetPayload?: Record<string, unknown> | null;
  title: string;
  description?: string | null;
  imageUrl?: string | null;
  category: string;
  catalogCategory?: CatalogTaxonomyLabel | null;
  catalogSubcategory?: CatalogTaxonomyLabel | null;
  catalogLists?: CatalogListLabel[];
  tagLabels?: string[];
  tags: string[];
  subcategories?: string[];
  city: string;
  cityId?: string | null;
  citySlug?: string | null;
  sourceCitySlug?: string | null;
  venueId?: string | null;
  venueSlug?: string | null;
  venuePageIndexable?: boolean;
  destination?: string | null;
  destinationType?: DestinationType | string | null;
  /** IANA TZ of event city/region — labels formatted in this zone (widget local time). */
  timeZone?: string | null;
  venue: string;
  venueAddress?: string | null;
  venueKind: string;
  /** Slim logistics from linked Venue - event modal SSR (CV.9d), no fetch on click. */
  venueLatitude?: number | null;
  venueLongitude?: number | null;
  venueMetroStation?: string | null;
  venueWayToFind?: string | null;
  venueParkingInfo?: string | null;
  ageLimit?: string | null;
  priceFrom?: number | null;
  vacant?: number | null;
  eventType: string;
  landingSlugs: string[];
  groupKey?: string | null;
  groupEventIds?: string[];
  sessionCount?: number;
}

export interface PublicPurchaseOptionDto extends PurchaseFields {
  id: string;
  slug: string;
  title: string;
  description?: string | null;
  priceFrom?: number | null;
  externalId?: string | null;
  purchaseProvider?: import('./common.js').PurchaseProvider | null;
}

export interface PublicEventPageDto extends ApiEnvelope {
  event: PublicEventDto;
  /** Admission state of the original requested physical Event, not its displayed peer. */
  seoImportPending?: true;
  rating?: { value: number; count: number } | null;
  reviews?: Array<{ id: string; authorName: string; rating: number; text: string; createdAt: string; authorRole?: string | null }>;
  program?: Array<{ timeLabel: string; title: string; description?: string }>;
  faq?: Array<{ q: string; a: string }>;
  availability?: 'AVAILABLE' | 'ENDED' | 'NO_UPCOMING' | null;
  pdp?: PublicPdpDocumentDto | null;
  eventPage?: {
    slug: string;
    title: string;
    summary: string | null;
    heroImageUrl?: string | null;
    content: PublicPdpDocumentDto['content'];
    seoH1: string | null;
    seoTitle?: string | null;
    seoDescription?: string | null;
  } | null;
  /** Published association inferred for SEO without replacing the source purchase context. */
  publishedEventPageAliasSlug?: string | null;
  eventPageRoute?: {
    slug: string;
    status: string;
    published: boolean;
    isIndexable: boolean;
    historicalAlias?: boolean;
    heroImageUrl?: string | null;
    availability?: 'AVAILABLE' | 'ENDED' | 'NO_UPCOMING' | null;
  } | null;
  requestedSessionContext?: {
    startsAt: string;
    endsAt?: string | null;
    dateLabel: string;
    timeLabel?: string | null;
    cityName: string;
    citySlug?: string | null;
  } | null;
  sessions: Array<Omit<DateTimeSlot, 'startsAt'> & PurchaseFields & {
    id: string;
    eventId: string;
    venueTitle?: string | null;
    venueAddress?: string | null;
    startsAt: string | null;
    timeZone?: string | null;
    priceFrom?: number | null;
    vacant?: number | null;
    sourceStatus?: string | null;
  }>;
  sessionsOffset?: number;
  sessionsNextOffset?: number;
  sessionsHasMore?: boolean;
  offers: PublicOfferDto[];
  ticketPrices?: PublicTicketPriceDto[];
  purchaseOptions?: PublicPurchaseOptionDto[];
  related: PublicSessionDto[];
  landings: Array<Pick<PublicLandingDto, 'slug' | 'title' | 'subtitle' | 'chips'>>;
  peerEvents?: Array<{
    id: string;
    slug: string;
    eventPageSlug?: string | null;
    title: string;
    city: string;
    citySlug: string;
    venue: string;
    venueSlug: string;
    startsAt: string | null;
    timeZone?: string | null;
    priceFrom: number | null;
  }>;
  stats: {
    sessions: number;
    priceFrom?: number | null;
    vacant?: number | null;
  };
}

export interface PublicOfferDto extends PurchaseFields {
  id: string;
  sourceCode: string;
  title?: string | null;
  priceRub?: number | null;
  oldPriceRub?: number | null;
  active: boolean;
}

export interface PublicTicketPriceDto {
  key: string;
  title: string;
  priceRub: number;
  oldPriceRub?: number | null;
  source?: string | null;
  sourceCode?: string | null;
  sourceTicketId?: string | null;
  description?: string | null;
  purchaseUrl?: string | null;
  kind?: 'offer' | 'session' | 'fallback';
  sortOrder?: number | null;
}

export interface PublicCityPageDto extends ApiEnvelope {
  city: PublicCityDto;
  sessions: PublicSessionDto[];
  venues: PublicVenueDto[];
  landings: PublicLandingDto[];
  stats: {
    events: number;
    venues: number;
    categories: number;
    priceFrom?: number | null;
  };
  centerCity?: {
    slug: string;
    name: string;
    eventCount: number;
  } | null;
  childCities?: Array<{
    slug: string;
    name: string;
    eventCount: number;
  }>;
  regionInfo?: {
    brief?: string | null;
    topPlaces?: Array<{
      name: string;
      desc: string;
      cityNames?: string[] | null;
      imageUrl?: string | null;
    }> | null;
    faq?: Array<{ q: string; a: string }> | null;
  } | null;
  regionTier?: 'A' | 'B' | 'C' | null;
  regionInfoNeedsGeneration?: boolean;
  regionNearby?: {
    regionSlug: string;
    regionName: string;
    title: string;
    subtitle: string;
    tier: 'A' | 'B' | 'C';
    events: Array<{
      id: string;
      slug: string;
      title: string;
      startsAt?: string | null;
      dateLabel?: string | null;
      city: string;
      venue?: string | null;
      priceFrom?: number | null;
      url: string;
    }>;
  } | null;
}

export interface PublicVenuePageDto extends ApiEnvelope {
  venue: PublicVenueDto;
  sessions: PublicSessionDto[];
  relatedVenues: PublicVenueDto[];
  pdp?: PublicPdpDocumentDto | null;
  stats: {
    events: number;
    categories: number;
    priceFrom?: number | null;
  };
}

export interface PublicPdpDocumentDto {
  variant: string;
  content: {
    summary?: string;
    gallery?: Array<{ url: string; alt?: string; caption?: string; credit?: string }>;
    facts?: Array<{ label: string; value: string; sourceUrl?: string; verifiedAt?: string }>;
    sections?: Array<{
      id: string; kind: string; title?: string; body?: string;
      items?: Array<{ title: string; description?: string; imageUrl?: string; linkUrl?: string; meta?: string; timeLabel?: string; details?: Array<{ label: string; value: string }> }>;
    }>;
    sources?: Array<{ title: string; url: string; checkedAt?: string }>;
    conversion?: { mode: string; primaryAction: string; label?: string; targetEventId?: string; externalUrl?: string };
  };
}

export interface PublicVenuesDto extends ApiEnvelope {
  total: number;
  venues: PublicVenueDto[];
  /** 1-based page index when using ?page= pagination. */
  page?: number;
  nextCursor?: string | null;
  hasMore?: boolean;
  limit?: number;
  /** Progressive /venues: shell omitted distinct product counts. */
  countsPending?: boolean;
  pins?: PublicVenueMapPinDto[];
  stats?: {
    venues: number;
    cities: Record<string, number>;
    types: Record<string, number>;
    scales?: Record<string, number>;
    logistics?: Record<string, number>;
  };
}

export interface PublicVenueMapPinDto {
  id: string;
  slug?: string | null;
  name: string;
  latitude: number;
  longitude: number;
  kind: string;
}

export interface PublicLandingPageDto extends ApiEnvelope {
  landing: PublicLandingDto;
  sessions: PublicSessionDto[];
  relatedLandings: PublicLandingDto[];
  blocks?: LandingContentBlockDto[];
  stats: {
    events: number;
    sessions: number;
    cities: Record<string, number>;
    categories: Record<string, number>;
    venues: Record<string, number>;
    priceFrom?: number | null;
  };
}

export interface PublicHomeDto extends ApiEnvelope {
  stats: PublicStatsDto;
  destinations: PublicDestinationDto[];
  sessions: PublicSessionDto[];
  venues: PublicVenueDto[];
  landings: PublicLandingDto[];
}
