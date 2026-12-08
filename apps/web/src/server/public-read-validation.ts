import { destinationPdpContentSchema } from '@daibilet/contracts/city-pdp';
import type {
  PublicCityPageDto, PublicDestinationDto, PublicVenuePageDto, PublicVenuesDto,
} from '@daibilet/contracts/public';

export type PublicDestinationsPayload = {
  generatedAt?: string;
  complete?: boolean;
  destinations: PublicDestinationDto[];
};

type JsonObject = Record<string, unknown>;
const object = (v: unknown): v is JsonObject =>
  v != null && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const count = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const counts = (v: unknown) => object(v) && Object.values(v).every(count);
const members = (v: unknown, check: (value: unknown) => boolean) => Array.isArray(v) && v.every(check);
const type = (v: unknown) => v === 'city' || v === 'region';
const optionalArray = (v: unknown, check: (value: unknown) => boolean) => v === undefined || members(v, check);
const venue = (v: unknown) => object(v) && text(v.id) && text(v.name) && typeof v.city === 'string' &&
  text(v.type) && count(v.events) && counts(v.categories);
const session = (v: unknown) => object(v) && text(v.id) && text(v.title) && text(v.startsAt) &&
  members(v.tags, (tag) => typeof tag === 'string');
const landing = (v: unknown) => object(v) && text(v.slug) && text(v.title);
const stats = (v: unknown) => object(v) && count(v.events) && count(v.categories);

const optionalStringFields = (v: JsonObject, ...fields: string[]) =>
  fields.every((name) => v[name] == null || typeof v[name] === 'string');

const pair = (v: unknown) => object(v) && typeof v.label === 'string' && typeof v.value === 'string';
const venueSectionItem = (v: unknown) => object(v) && typeof v.title === 'string' &&
  optionalStringFields(v, 'description', 'imageUrl', 'linkUrl', 'meta') &&
  optionalArray(v.details, pair);
const venueSection = (v: unknown) => object(v) && text(v.id) && text(v.kind) &&
  optionalStringFields(v, 'title', 'body') && optionalArray(v.items, venueSectionItem);
const venuePdp = (v: unknown) => v == null || (object(v) && text(v.variant) &&
  object(v.content) && optionalStringFields(v.content, 'summary') &&
  optionalArray(v.content.sections, venueSection) &&
  optionalArray(v.content.gallery, (item) => object(item) && text(item.url) &&
    optionalStringFields(item, 'alt', 'caption', 'credit')) &&
  optionalArray(v.content.facts, (item) => pair(item) && object(item) &&
    optionalStringFields(item, 'sourceUrl', 'verifiedAt')) &&
  optionalArray(v.content.sources, (item) => object(item) && typeof item.title === 'string' &&
    text(item.url) && optionalStringFields(item, 'checkedAt')) &&
  (v.content.conversion === undefined || (object(v.content.conversion) &&
    text(v.content.conversion.mode) && text(v.content.conversion.primaryAction) &&
    optionalStringFields(v.content.conversion, 'label', 'targetEventId', 'externalUrl'))));

const destinationPdp = (v: unknown) => v == null || (object(v) && count(v.version) &&
  typeof v.isIndexable === 'boolean' &&
  optionalStringFields(v, 'summary', 'heroImageUrl', 'seoH1', 'seoTitle', 'seoDescription', 'canonicalPath', 'publishedAt') &&
  destinationPdpContentSchema.safeParse(v.content).success);

const linkedEvent = (v: unknown) => object(v) && text(v.id) && text(v.slug) && text(v.title) &&
  optionalStringFields(v, 'imageUrl', 'venue', 'venueId', 'venueSlug', 'venueKind', 'routeLabel') &&
  (v.priceFrom == null || (typeof v.priceFrom === 'number' && Number.isFinite(v.priceFrom)));

const nullableArray = (v: unknown, check: (value: unknown) => boolean) => v == null || members(v, check);
const regionCity = (v: unknown) => object(v) && text(v.slug) && text(v.name) && count(v.eventCount);
const regionInfo = (v: unknown) => v == null || (object(v) && optionalStringFields(v, 'brief') &&
  nullableArray(v.faq, (item) => object(item) && typeof item.q === 'string' && typeof item.a === 'string') &&
  nullableArray(v.topPlaces, (item) => object(item) && text(item.name) && typeof item.desc === 'string' &&
    optionalStringFields(item, 'imageUrl') && nullableArray(item.cityNames, text)));
const tier = (v: unknown) => v === 'A' || v === 'B' || v === 'C';
const regionNearby = (v: unknown) => v == null || (object(v) && text(v.regionSlug) && text(v.regionName) &&
  typeof v.title === 'string' && typeof v.subtitle === 'string' && tier(v.tier) &&
  members(v.events, (item) => object(item) && text(item.id) && text(item.slug) && text(item.title) &&
    typeof item.city === 'string' && text(item.url) && optionalStringFields(item, 'startsAt', 'dateLabel', 'venue') &&
    (item.priceFrom == null || (typeof item.priceFrom === 'number' && Number.isFinite(item.priceFrom)))));

export class InvalidPublicReadError extends Error {
  constructor(readonly reason: 'malformed_payload' | 'unexpected_empty_payload') {
    super(reason);
    this.name = 'InvalidPublicReadError';
  }
}

function malformed(): never { throw new InvalidPublicReadError('malformed_payload'); }

export function parsePublicDestinations(v: unknown): PublicDestinationsPayload {
  if (v == null) throw new InvalidPublicReadError('unexpected_empty_payload');
  if (!object(v) || !Array.isArray(v.destinations) ||
    (v.complete !== undefined && typeof v.complete !== 'boolean') ||
    !v.destinations.every((d: unknown) => object(d) && text(d.name) && type(d.type) &&
      (d.id === undefined || text(d.id)) && (d.slug === undefined || text(d.slug)) &&
      (d.sourceSlug === undefined || text(d.sourceSlug)) &&
      count(d.events) && count(d.venues) && members(d.categories,
        (c) => object(c) && text(c.name) && count(c.events)) &&
      optionalArray(d.hubTags, (tag) => object(tag) && text(tag.label) && count(tag.events) &&
        (tag.kind === 'landing' || tag.kind === 'category') &&
        (tag.slug == null || text(tag.slug))))) malformed();
  // Older API versions may signal an unavailable snapshot as HTTP 200 + [].
  // A complete empty snapshot is valid; the producer must attest completeness.
  if (v.complete === false || (!v.destinations.length && v.complete !== true)) {
    throw new InvalidPublicReadError('unexpected_empty_payload');
  }
  return v as PublicDestinationsPayload;
}

export function parsePublicCity(v: unknown): PublicCityPageDto {
  if (v == null) throw new InvalidPublicReadError('unexpected_empty_payload');
  if (!object(v) || !object(v.city) || !text(v.city.id) || !text(v.city.slug) ||
    !text(v.city.name) || !text(v.city.title) || !type(v.city.type) || !count(v.city.events) ||
    !count(v.city.venues) || !counts(v.city.categories) || !destinationPdp(v.city.pdp) ||
    !optionalStringFields(v.city, 'sourceSlug', 'heroImageUrl', 'seoTitle', 'seoDescription', 'seoH1', 'canonicalPath') ||
    (v.city.isDestination != null && typeof v.city.isDestination !== 'boolean') ||
    (v.city.isIndexable != null && typeof v.city.isIndexable !== 'boolean') ||
    (v.centerCity != null && !regionCity(v.centerCity)) || !nullableArray(v.childCities, regionCity) ||
    !regionInfo(v.regionInfo) || !regionNearby(v.regionNearby) ||
    (v.regionTier != null && !tier(v.regionTier)) ||
    (v.regionInfoNeedsGeneration != null && typeof v.regionInfoNeedsGeneration !== 'boolean') ||
    !members(v.sessions, session) || !members(v.venues, venue) || !members(v.landings, landing) ||
    !stats(v.stats) || !object(v.stats) || !count(v.stats.venues)) malformed();
  return v as unknown as PublicCityPageDto;
}

export function parsePublicVenue(v: unknown): PublicVenuePageDto {
  if (v == null) throw new InvalidPublicReadError('unexpected_empty_payload');
  if (!object(v) || !venue(v.venue) || !members(v.sessions, session) ||
    !members(v.relatedVenues, venue) || !stats(v.stats) || !venuePdp(v.pdp) ||
    !optionalArray(v.stopEvents, linkedEvent) || !optionalArray(v.nearbyEvents, linkedEvent)) malformed();
  return v as unknown as PublicVenuePageDto;
}

export function parsePublicVenues(v: unknown): PublicVenuesDto {
  if (v == null) throw new InvalidPublicReadError('unexpected_empty_payload');
  if (!object(v) || !count(v.total) || !members(v.venues, venue) ||
    (v.limit !== undefined && (!count(v.limit) || v.limit === 0)) ||
    (v.page !== undefined && (!count(v.page) || v.page === 0)) ||
    (v.stats !== undefined && (!object(v.stats) || !count(v.stats.venues))) ||
    (v.countsPending !== undefined && typeof v.countsPending !== 'boolean')) malformed();
  // Zero-result filtered/out-of-range pages are authoritative in this contract.
  return v as unknown as PublicVenuesDto;
}
