import type {
  ApiEnvelope,
  DateTimeSlot,
  DestinationType,
  FacetCount,
  PurchaseFields,
  PurchaseProvider,
  Readiness,
  SeoFields,
  TimeBucket,
} from './common.js';
import type { LandingContentBlockDto } from './landing.js';
import type { PublishedDestinationPdpDto } from './city-pdp.js';

export type CatalogListKey = 'family_kids' | 'family_all' | 'free' | 'weekend';
export interface CatalogTaxonomyLabel { slug: string; title: string }
export interface CatalogListLabel { key: CatalogListKey; title: string }

export interface PublicStatsCounts {
  events: number;
  destinations: number;
  cities?: number;
  venues: number;
  landings: number;
}

export interface PublicStatsDto extends ApiEnvelope {
  stats: PublicStatsCounts;
}

/** Mini-tags on `/cities` cards (CHPU landings or top event categories). */
export interface PublicDestinationHubTag {
  slug?: string | null;
  label: string;
  events: number;
  kind: 'landing' | 'category';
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
  /** 2-3 popular directions for city micro-hub cards. */
  hubTags?: PublicDestinationHubTag[];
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
  /** Stable editorial EventPage URL when the entire catalog group maps unambiguously. */
  eventPageSlug?: string | null;
  /** Stable EventPage slug only when published and explicitly indexable. */
  eventPagePublishedSlug?: string | null;
  eventPageIndexableSlug?: string | null;
  sourceSlug?: string | null;
  groupKey?: string | null;
  groupEventIds?: string[];
  groupedEventsCount?: number;
  sessionCount?: number;
  /** Cities count for cross-city merged events (excluding current city). */
  peerCityCount?: number;
  upcomingSlots?: Array<DateTimeSlot & Pick<PurchaseFields, 'purchaseUrl'> & { vacant?: number | null }>;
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
  /** Street address of venue / meeting point for card pin. */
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

/** Lean list card for catalog API responses (no widget URLs / full slot hydrate). */
export interface PublicCatalogListItemDto extends PurchaseFields {
  id: string;
  seoImportPending?: true;
  /** Explicit venue clock when authoritative physical seasonal dates were selected. */
  timeZone?: string | null;
  slug?: string | null;
  /** Stable editorial EventPage URL when the entire catalog group maps unambiguously. */
  eventPageSlug?: string | null;
  /** Stable EventPage slug only when published and explicitly indexable. */
  eventPagePublishedSlug?: string | null;
  eventPageIndexableSlug?: string | null;
  groupKey?: string | null;
  /** Bounded display IDs only; backend retains the complete group identity. */
  groupEventIds?: string[];
  groupedEventsCount?: number;
  sessionCount?: number;
  /** Cities count for cross-city merged events (excluding current city). */
  peerCityCount?: number;
  upcomingSlots?: Array<
    Pick<DateTimeSlot, 'id' | 'eventId' | 'startsAt' | 'dateLabel' | 'timeLabel'> &
      Partial<Pick<PurchaseFields, 'purchaseUrl'>> & { vacant?: number | null }
  >;
  title: string;
  citySlug?: string | null;
  city: string;
  destination: string;
  destinationType: DestinationType;
  venueSlug?: string | null;
  venue: string;
  venueMetroStation?: string | null;
  /** Street address for card pin (not venue marketing name). */
  venueAddress?: string | null;
  venueKind: string;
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
  /** Plain-text excerpt for list cards (not full HTML body). */
  description?: string | null;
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
  /**
   * Snapshot generation id of the catalog cut this page was built from.
   * Stable across pages of one snapshot and changes on rebuild/adopt; lets a
   * consumer assemble a multi-page snapshot without mixing generations.
   */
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
  /** CHPU города для крошек / ссылок. */
  citySlug?: string | null;
  /** Область / край / республика из City.region (для мелких городов в крошках). */
  regionSlug?: string | null;
  regionTitle?: string | null;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  metroStation?: string | null;
  nextEvent?: { title: string; dateLabel: string } | null;
  wayToFind?: string | null;
  phone?: string | null;
  parkingInfo?: string | null;
  /** Короткий hook-текст для карточек локаций. */
  hookFact?: string | null;
  type: string;
  placeType?: string | null;
  placeSubtype?: string | null;
  pageTemplate?: 'default' | 'pier_departures';
  placeRoles?: string[];
  isMainPlace?: boolean;
  hubTags?: string[];
  pageStatus?: string | null;
  /** Result of the detail availability gate for sitemap-sized venue snapshots. */
  detailAvailable?: boolean;
  description?: string | null;
  shortDescription?: string | null;
  heroImageUrl?: string | null;
  
  /**
   * Distinct logical events that still have an upcoming session.
   * events is an ALL-TIME count. Only this one may drive indexability:
   * a venue whose last event happened months ago must not stay indexable.
   */
  futureSessionCount?: number;
  events: number;
  /** Явные STOP-связи EventVenueRouteItem на эту площадку. */
  stopEventCount?: number;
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
  /** Editorial snapshot exposed only after an explicit city/region PDP publish. */
  pdp?: PublishedDestinationPdpDto | null;
}

/** Адм. центр субъекта для region hub (мост в city hub). */
export interface PublicRegionCenterCityDto {
  slug: string;
  name: string;
  eventCount: number;
}

/** Город внутри субъекта (reverse cityToRegion + сессии региона). */
export interface PublicRegionChildCityDto {
  slug: string;
  name: string;
  eventCount: number;
}

/** Редакционный / AI слой region hub (тир A). */
export interface PublicRegionInfoDto {
  brief?: string | null;
  topPlaces?: Array<{
    name: string;
    desc: string;
    /** Города каталога для фильтра афиши (сквозная связь Place → sessions). */
    cityNames?: string[] | null;
    /** Опциональная редакционная обложка; иначе web берёт city/session cover. */
    imageUrl?: string | null;
  }> | null;
  faq?: Array<{ q: string; a: string }> | null;
}

/** Событие региона на стрипе city hub адмцентра. */
export interface PublicRegionNearbyEventDto {
  id: string;
  slug: string;
  title: string;
  startsAt?: string | null;
  dateLabel?: string | null;
  city: string;
  venue?: string | null;
  priceFrom?: number | null;
  url: string;
}

/** Блок «Рядом с городом: события {region genitive}» на хабе адмцентра. */
export interface PublicRegionNearbyDto {
  regionSlug: string;
  regionName: string;
  title: string;
  subtitle: string;
  /** Live tier субъекта на момент сборки (стрип только при C). */
  tier: 'A' | 'B' | 'C';
  events: PublicRegionNearbyEventDto[];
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
  /** True only when the linked venue has a published, indexable public PDP. */
  venuePageIndexable?: boolean;
  destination?: string | null;
  destinationType?: DestinationType | string | null;
  /** IANA TZ of event city/region — display labels match widget local time. */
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
  /** Остановки маршрута (EventVenueRouteItem STOP); Event.venueId = только старт. */
  venueStops?: PublicEventVenueStopDto[];
}

/** Slim-карточка события на странице локации (STOP / Рядом). */
export interface PublicVenueLinkedEventDto {
  id: string;
  slug: string;
  title: string;
  imageUrl?: string | null;
  priceFrom?: number | null;
  venue?: string | null;
  venueId?: string | null;
  venueSlug?: string | null;
  venueKind?: string | null;
  /** Подпись остановки из EventVenueRouteItem.label. */
  routeLabel?: string | null;
}

export interface PublicEventVenueStopDto {
  venueId: string;
  slug: string;
  title: string;
  kind: string;
  label?: string | null;
  /** Канонический path `/venues/…` или `/locations/…`. */
  href?: string | null;
}

export interface PublicPurchaseOptionDto extends PurchaseFields {
  id: string;
  slug: string;
  title: string;
  description?: string | null;
  priceFrom?: number | null;
  externalId?: string | null;
  purchaseProvider?: PurchaseProvider | null;
}

export interface PublicEventPageDto extends ApiEnvelope {
  event: PublicEventDto;
  /** Admission state of the original requested physical Event, not its displayed peer. */
  seoImportPending?: true;
  rating?: { value: number; count: number } | null;
  reviews?: Array<{ id: string; authorName: string; rating: number; text: string; createdAt: string; authorRole?: string | null }>;
  program?: Array<{ timeLabel: string; title: string; description?: string }>;
  faq?: Array<{ q: string; a: string }>;
  /** Current schedule state; populated for both stable EventPages and legacy event URL fallbacks. */
  availability?: 'AVAILABLE' | 'ENDED' | 'NO_UPCOMING' | null;
  pdp?: PublicPdpDocumentDto | null;
  /** Published editorial identity linked to Event; legacy Event URLs canonicalize to this stable slug. */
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
  /** Stable EventPage route identity. Draft shells serve source Event data but stay noindex until editorially approved. */
  /** Published association inferred for SEO without replacing the source purchase context. */
  publishedEventPageAliasSlug?: string | null;
  eventPageRoute?: {
    slug: string;
    status: string;
    published: boolean;
    isIndexable: boolean;
    /** Request used a historical path that now serves this page as canonical content. */
    historicalAlias?: boolean;
    heroImageUrl?: string | null;
    availability?: 'AVAILABLE' | 'ENDED' | 'NO_UPCOMING' | null;
  } | null;
  /** Context of the requested slot URL, used for a past-date notice when sibling sessions remain. */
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
  /** Same show in other cities (cross-city merge via mergeGroupKey or metaExternalId). */
  peerEvents?: Array<{
    id: string;
    slug: string;
    /** Stable path of the published, indexable EventPage for this city. */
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
  /** Только при `city.type === 'region'`. */
  centerCity?: PublicRegionCenterCityDto | null;
  childCities?: PublicRegionChildCityDto[];
  regionInfo?: PublicRegionInfoDto | null;
  /**
   * Live tier по сумме child-events (A≥10, B≥3, C<3).
   * Задаётся на region page; на city page - внутри `regionNearby.tier` если стрип есть.
   */
  regionTier?: 'A' | 'B' | 'C' | null;
  /** Tier A без topPlaces → сигнал для AI/редактора. */
  regionInfoNeedsGeneration?: boolean;
  /** На city hub адмцентра: загородные события субъекта (strip) - только live Tier C. */
  regionNearby?: PublicRegionNearbyDto | null;
}

export interface PublicVenuePageDto extends ApiEnvelope {
  venue: PublicVenueDto;
  /** Published editorial page content. Prices and availability remain in offers/sessions. */
  pdp?: PublicPdpDocumentDto | null;
  sessions: PublicSessionDto[];
  relatedVenues: PublicVenueDto[];
  /** Экскурсии с явной STOP-связью на эту локацию. */
  stopEvents?: PublicVenueLinkedEventDto[];
  /** Geo-fallback (~300м), только если stopEvents пуст. Подпись UI: «Рядом». */
  nearbyEvents?: PublicVenueLinkedEventDto[];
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
      id: string;
      kind: string;
      title?: string;
      body?: string;
      items?: Array<{
        title: string;
        description?: string;
        imageUrl?: string;
        linkUrl?: string;
        meta?: string;
        timeLabel?: string;
        details?: Array<{ label: string; value: string }>;
      }>;
    }>;
    sources?: Array<{ title: string; url: string; checkedAt?: string }>;
    conversion?: {
      mode: string;
      primaryAction: string;
      label?: string;
      targetEventId?: string;
      externalUrl?: string;
    };
  };
}

export interface PublicVenuesDto extends ApiEnvelope {
  total: number;
  venues: PublicVenueDto[];
  /** 1-based page index when using ?page= pagination. */
  page?: number;
  /** Opaque cursor for legacy infinite scroll; null when no more pages. */
  nextCursor?: string | null;
  hasMore?: boolean;
  limit?: number;
  /**
   * Progressive /venues: shell list omitted distinct product counts.
   * Client should call `/api/public/venues/event-counts?ids=` and patch cards.
   */
  countsPending?: boolean;
  /** Lazy map pins (`mode=pins`) - slug/name/lat/lng/kind only. */
  pins?: PublicVenueMapPinDto[];
  stats?: {
    /** Filtered catalog size (includes 0-event content places). */
    venues: number;
    /** Venues in filtered universe with at least one distinct product (event≠slots). */
    venuesWithEvents?: number;
    /** Distinct-product event total for the filtered universe (not page slice). */
    events?: number;
    cities: Record<string, number>;
    types: Record<string, number>;
    /** Counts by editorial place subtype, for subtype-specific catalog facets. */
    subtypes?: Record<string, number>;
    /** Exact counts for registered union facets such as clubs/bar-restaurants. */
    catalogCategories?: Record<string, number>;
    scales?: Record<string, number>;
    logistics?: Record<string, number>;
  };
}

/** Lean pin for `/locations` map - fetched only when map is visible. */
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
    priceTo?: number | null;
  };
}

export interface PublicHomeDto extends ApiEnvelope {
  stats: PublicStatsCounts;
  destinations: PublicDestinationDto[];
  sessions: PublicSessionDto[];
  venues: PublicVenueDto[];
  landings: PublicLandingDto[];
}

export interface PublicHomePreviewDto extends ApiEnvelope {
  sessions: PublicSessionDto[];
  landings: PublicLandingDto[];
}
