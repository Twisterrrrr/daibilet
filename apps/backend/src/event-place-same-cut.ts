import type { PublicEventPageDto, PublicSessionDto, PublicVenueDto } from './types/public.js';
import { PublicCatalogUnavailableError } from './public-catalog-unavailable.js';
import type { PublicEventSchedulePage } from './public-event-pagination.js';

type Projection = { readonly cities: Readonly<Record<string, { cards: ReadonlyArray<{ row: PublicVenueDto }> }>> };
export type EventPlacesPin = {
  projection: Projection | null;
  coversCity: (city?: string | null) => boolean;
  sessions: ReadonlyArray<PublicSessionDto>;
  isCurrent: () => boolean;
};
type Index = { places: Map<string, PublicVenueDto>; events: Map<string, string | null>; kinds: Map<string, string | null>; eventsByPlace: Map<string, readonly string[]> };
const indexes = new WeakMap<Projection, Index>();

/** Build exact bidirectional relationships once for the admitted immutable generation. */
export function prepareEventPlaceSameCut(projection: Projection, sessions: ReadonlyArray<PublicSessionDto>): Index {
  let index = indexes.get(projection);
  if (index) return index;
  const places = new Map<string, PublicVenueDto>();
  const events = new Map<string, string | null>();
  const kinds = new Map<string, string | null>();
  for (const slice of Object.values(projection.cities)) {
    for (const { row } of slice.cards) {
      if (places.has(row.id)) throw new PublicCatalogUnavailableError();
      places.set(row.id, row);
    }
  }
  for (const row of sessions) {
    if (!row.venueId || !places.has(row.venueId)) continue;
    const id = row.venueId;
    // Only exact event IDs. Do not guess identity by title or fuzzy slug.
    events.set(row.id, events.has(row.id) && events.get(row.id) !== id ? null : id);
    if (row.venueKind) kinds.set(id, kinds.has(id) && kinds.get(id) !== row.venueKind ? null : row.venueKind);
  }
  const eventsByPlace = new Map<string, string[]>();
  for (const [eventId, placeId] of events) {
    if (!placeId) continue;
    const ids = eventsByPlace.get(placeId) ?? [];
    ids.push(eventId);
    eventsByPlace.set(placeId, ids);
  }
  index = { places, events, kinds, eventsByPlace };
  indexes.set(projection, index);
  return index;
}
function indexFor(pin: EventPlacesPin): Index {
  if (!pin.projection) throw new PublicCatalogUnavailableError();
  return prepareEventPlaceSameCut(pin.projection, pin.sessions);
}
/** Reverse exact-ID lookup. This is membership, not the current purchasable event count. */
export function readEventIdsForPlaceSameCut(pin: EventPlacesPin, placeId: string): readonly string[] {
  if (!pin.isCurrent()) throw new PublicCatalogUnavailableError();
  const ids = indexFor(pin).eventsByPlace.get(placeId) ?? [];
  if (!pin.isCurrent()) throw new PublicCatalogUnavailableError();
  return [...ids];
}

function tidy(value: string | null | undefined) {
  return value?.trim() || null;
}
function finite(value: number | null | undefined) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Only shared descriptive fields for places with proven snapshot identity.
 * Keep session, offer, price, publication and widget authority with the original builder.
 * Never mutate a cached raw DTO; every response uses its own pinned generation.
 */
export function projectEventPlaceSameCut(
  payload: PublicEventPageDto | null, pin: EventPlacesPin | null,
  sessionPlaceIds?: ReadonlyMap<string, string | null>,
): PublicEventPageDto | null {
  if (!pin || !payload) return payload;
  const scoped = [
    payload.event.citySlug, payload.event.sourceCitySlug, payload.event.city,
    ...payload.related.flatMap(row => [row.citySlug, row.sourceCitySlug, row.city]),
    ...(payload.peerEvents || []).flatMap(peer => [peer.citySlug, peer.city]),
  ].some(pin.coversCity);
  if (!pin.isCurrent()) {
    if (scoped) throw new PublicCatalogUnavailableError();
    return payload;
  }
  const { places, events, kinds } = indexFor(pin);
  const byEvent = (eventId: string) => {
    const id = events.get(eventId);
    if (id === null) throw new PublicCatalogUnavailableError();
    return id ? places.get(id) : undefined;
  };
  const event = payload.event;
  const place = event.venueId ? places.get(event.venueId) : undefined;
  const nativePlace = byEvent(event.id);
  // A change in physical identity is outside the descriptive projection contract.
  if (nativePlace && nativePlace.id !== event.venueId) throw new PublicCatalogUnavailableError();
  const nextEvent = place ? {
    ...event,
    venue: place.name,
    venueSlug: place.slug || null,
    venueAddress: tidy(place.address),
    venueKind: kinds.get(place.id) || event.venueKind,
    venueLatitude: finite(place.latitude),
    venueLongitude: finite(place.longitude),
    venueMetroStation: tidy(place.metroStation),
    venueWayToFind: tidy(place.wayToFind),
    venueParkingInfo: tidy(place.parkingInfo),
    // Current publication denial remains authoritative.
    venuePageIndexable: Boolean(event.venuePageIndexable && place.isIndexable && place.pageStatus?.toLowerCase() === 'published'),
  } : event;
  const sessions = payload.sessions.map(session => {
    const nativeCard = byEvent(session.eventId);
    const liveId = sessionPlaceIds?.get(session.eventId);
    if (nativeCard && liveId !== undefined && nativeCard.id !== liveId) throw new PublicCatalogUnavailableError();
    const card = nativeCard || (liveId ? places.get(liveId) : undefined) ||
      (session.eventId === event.id ? place : undefined);
    return card ? { ...session, venueTitle: card.name, venueAddress: tidy(card.address) } : session;
  });
  const related = payload.related.map(row => {
    const card = row.venueId ? places.get(row.venueId) : undefined;
    const expected = byEvent(row.id);
    if (expected && expected.id !== row.venueId) throw new PublicCatalogUnavailableError();
    return card ? { ...row, venue: card.name, venueSlug: card.slug || null,
      venueAddress: tidy(card.address), venueMetroStation: tidy(card.metroStation),
      venueKind: kinds.get(card.id) || row.venueKind } : row;
  });
  const peers = payload.peerEvents?.map(peer => {
    const card = byEvent(peer.id);
    return card ? { ...peer, venue: card.name, venueSlug: card.slug || '' } : peer;
  });
  if (!pin.isCurrent() && (scoped || place || nativePlace)) throw new PublicCatalogUnavailableError();
  return { ...payload, event: nextEvent, sessions, related, ...(peers ? { peerEvents: peers } : {}) };
}

export function projectSchedulePlaces(payload: PublicEventSchedulePage, pin: EventPlacesPin | null): PublicEventSchedulePage {
  if (!pin) return payload;
  if (!pin.isCurrent()) throw new PublicCatalogUnavailableError();
  const { places, events } = indexFor(pin);
  return { ...payload, sessions: payload.sessions.map(session => {
    const placeId = events.get(session.eventId);
    if (placeId === null) throw new PublicCatalogUnavailableError();
    const card = placeId ? places.get(placeId) : undefined;
    return card ? { ...session, venueTitle: card.name, venueAddress: tidy(card.address) } : session;
  }) };
}
