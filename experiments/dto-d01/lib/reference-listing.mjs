/**
 * Reference listing pipeline — a faithful port of the listing read path at
 * control base abe0eed6, used as the parity oracle for D01.5.
 *
 * Ported from:
 *   apps/backend/src/public-catalog.dto.ts:1570-1637  matchesCatalogQuery
 *   apps/backend/src/public-catalog.dto.ts:1639-1681  buildConditionalCatalogFacets
 *   apps/backend/src/public-catalog.dto.ts:1724-1806  sortCatalogSessions/compareCatalogOrder
 *   apps/backend/src/public-catalog-list-item.ts:8-71 toPublicCatalogListItem
 *   apps/backend/src/public-catalog-date-filter.ts    preset/day-range date matching
 *
 * This file is deliberately NOT the production code: it exists so the
 * experiment can prove that a projected row produces the same listing output
 * (order, totals, facets, card JSON) as the full row. Any divergence is a
 * regression in the projection, not in production.
 */
import { toTeaser } from './projections.mjs';

const MIN_DISPLAY_PRICE_RUB = 100;

function isOpenDate(row) {
  return (
    String(row.kind || '').toUpperCase() === 'OPEN_DATE' ||
    String(row.sourceStatus || '').toLowerCase() === 'open_date'
  );
}

function parseAgeLimit(value) {
  if (!value) return null;
  const match = String(value).match(/\d+/);
  if (!match) return null;
  const age = Number(match[0]);
  return Number.isFinite(age) ? age : null;
}

const FORMATTERS = new Map();

function localDateParts(ms, timeZone) {
  let formatter = FORMATTERS.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
    });
    FORMATTERS.set(timeZone, formatter);
  }
  const parts = formatter.formatToParts(new Date(ms));
  const get = (type) => parts.find((part) => part.type === type)?.value;
  return { year: get('year'), month: get('month'), day: get('day'), weekday: get('weekday') };
}

function sessionStartCandidates(row) {
  const out = new Set();
  if (row.startsAt) out.add(row.startsAt);
  for (const slot of row.upcomingSlots || []) {
    if (slot.startsAt) out.add(slot.startsAt);
  }
  return [...out];
}

function matchesPreset(row, dateFilter, nowMs) {
  if (dateFilter === 'all') return true;
  if (isOpenDate(row)) return dateFilter === 'today' || dateFilter === 'tomorrow' || dateFilter === 'weekend';
  return sessionStartCandidates(row).some((startsAt) => {
    const ms = new Date(startsAt).getTime();
    if (!Number.isFinite(ms)) return false;
    const timeZone = row.timeZone || 'Europe/Moscow';
    const today = localDateParts(nowMs, timeZone);
    const day = localDateParts(ms, timeZone);
    const todayKey = Date.UTC(Number(today.year), Number(today.month) - 1, Number(today.day));
    const dayKey = Date.UTC(Number(day.year), Number(day.month) - 1, Number(day.day));
    const diffDays = Math.round((dayKey - todayKey) / 86400000);
    if (dateFilter === 'today') return diffDays === 0;
    if (dateFilter === 'tomorrow') return diffDays === 1;
    if (dateFilter === 'weekend') return day.weekday === 'Sat' || day.weekday === 'Sun';
    if (dateFilter === 'evening') return row.timeBucket === 'evening' || row.timeBucket === 'night';
    return true;
  });
}

function matchesDayRange(row, from, to) {
  if (!from && !to) return true;
  if (isOpenDate(row)) return false;
  return sessionStartCandidates(row).some((startsAt) => {
    const ms = new Date(startsAt).getTime();
    if (!Number.isFinite(ms)) return false;
    const timeZone = row.timeZone || 'Europe/Moscow';
    const day = localDateParts(ms, timeZone);
    const key = `${day.year}-${day.month}-${day.day}`;
    if (from && key < from) return false;
    if (to && key > to) return false;
    return true;
  });
}

function matchesCity(row, city) {
  if (row.city === city || row.destination === city) return true;
  const requested = String(city || '').trim().toLowerCase();
  if (!requested) return true;
  const citySlug = String(row.citySlug || '').trim().toLowerCase();
  const sourceCitySlug = String(row.sourceCitySlug || '').trim().toLowerCase();
  return (
    (Boolean(citySlug) && citySlug === requested) ||
    (Boolean(sourceCitySlug) && sourceCitySlug === requested)
  );
}

function subcategoryLabels(row, limit = 8) {
  const values = (row.subcategories || []).filter(Boolean);
  return values.slice(0, limit);
}

function matchesPrice(row, minPrice, maxPrice) {
  const price = row.priceFrom;
  if (minPrice === 0 && maxPrice === 0) return !Number.isFinite(price) || Number(price) <= 0;
  if (minPrice != null && minPrice > 0 && (!Number.isFinite(price) || Number(price) < minPrice)) return false;
  if (maxPrice != null && maxPrice > 0 && (!Number.isFinite(price) || Number(price) > maxPrice)) return false;
  return true;
}

export function matchesCatalogQuery(row, query, ignore = {}, nowMs = Date.now()) {
  if (query.ids?.length) {
    const keys = new Set(query.ids);
    if (!keys.has(row.id) && !(row.groupKey && keys.has(row.groupKey))) return false;
  }
  const destination = query.destination;
  if (destination && destination !== 'all' && row.destination !== destination) return false;
  if (!ignore.city && query.city && query.city !== 'all' && !matchesCity(row, query.city)) return false;
  if (
    !ignore.category &&
    query.category &&
    query.category !== 'all' &&
    row.category !== query.category &&
    !subcategoryLabels(row).includes(query.category) &&
    row.catalogSubcategory?.slug !== query.category &&
    row.catalogSubcategory?.title !== query.category &&
    row.catalogCategory?.slug !== query.category &&
    row.catalogCategory?.title !== query.category
  ) {
    return false;
  }
  if (
    query.tag &&
    query.tag !== 'all' &&
    !(row.tags || []).includes(query.tag) &&
    !(row.catalogLists || []).some((entry) => entry.key === query.tag || entry.title === query.tag)
  ) {
    return false;
  }
  if (!ignore.landing && query.landing && query.landing !== 'all' && !(row.landingSlugs || []).includes(query.landing)) {
    return false;
  }
  if (!ignore.excludeLanding && query.excludeLanding?.length) {
    const excluded = new Set(
      query.excludeLanding.map((slug) => String(slug || '').trim().toLowerCase()).filter(Boolean),
    );
    const sessionLandings = (row.landingSlugs || []).map((slug) => String(slug || '').trim().toLowerCase());
    if (sessionLandings.some((slug) => excluded.has(slug))) return false;
  }
  if (!ignore.date && query.date && query.date !== 'all' && !matchesPreset(row, query.date, nowMs)) return false;
  const maxPrice = query.maxPrice ?? query.priceMax;
  if (!ignore.price && !matchesPrice(row, query.minPrice, maxPrice)) return false;
  if (!ignore.age && query.ageMax != null && query.ageMax >= 0) {
    const limit = parseAgeLimit(row.ageLimit);
    if (limit != null && limit > query.ageMax) return false;
  }
  if (!ignore.date && !matchesDayRange(row, query.from, query.to)) return false;
  if (ignore.q) return true;
  const search = query.q?.trim().toLowerCase();
  if (!search) return true;
  return [
    row.title,
    row.city,
    row.destination,
    row.venue,
    row.category,
    ...(row.subcategories || []),
    ...(row.tags || []),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .includes(search);
}

function countValues(values) {
  const counts = new Map();
  for (const value of values) {
    if (!value) continue;
    counts.set(value, (counts.get(value) || 0) + 1);
  }
  return [...counts.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0], 'ru'));
}

export function buildConditionalCatalogFacets(rows, query, nowMs = Date.now()) {
  const forCities = rows.filter((row) => matchesCatalogQuery(row, query, { city: true }, nowMs));
  const forCategories = rows.filter((row) => matchesCatalogQuery(row, query, { category: true }, nowMs));
  const forLandings = rows.filter((row) =>
    matchesCatalogQuery(row, query, { landing: true, excludeLanding: true }, nowMs),
  );
  const forPrice = rows.filter((row) => matchesCatalogQuery(row, query, { price: true }, nowMs));
  const forSubcategories = forCategories;

  return {
    cities: countValues(forCities.map((row) => row.destination || row.city))
      .filter(([name, events]) => name !== 'Не указан' && events >= 1)
      .map(([name, events]) => ({ name, events })),
    categories: countValues(
      forCategories.map((row) => row.catalogSubcategory?.title || '').filter(Boolean),
    )
      .filter(([, events]) => events >= 1)
      .map(([name, events]) => ({ name, events })),
    subcategories: countValues(
      forSubcategories.flatMap((row) =>
        subcategoryLabels(row, 8).filter((label) => label !== row.catalogSubcategory?.title),
      ),
    )
      .filter(([name, events]) => name.length <= 32 && events >= 1)
      .slice(0, 24)
      .map(([name, events]) => ({ name, events })),
    catalogLists: countValues(
      forCategories.flatMap((row) => (row.catalogLists || []).map((entry) => `${entry.key}\u0000${entry.title}`)),
    ).map(([encoded, events]) => {
      const [key, title] = encoded.split('\u0000');
      return { key, title: title || String(key || ''), events };
    }),
    landings: countValues(forLandings.flatMap((row) => row.landingSlugs || []))
      .filter(([, events]) => events >= 1)
      .map(([slug, events]) => ({ slug, events })),
    priceSteps: buildPriceSteps(forPrice),
  };
}

function buildPriceSteps(rows) {
  const prices = rows
    .map((row) => row.priceFrom)
    .filter((price) => Number.isFinite(price) && Number(price) >= MIN_DISPLAY_PRICE_RUB)
    .sort((left, right) => left - right);
  const maxPrice = prices.at(-1);
  const candidates = [500, 1000, 1500, 2000, 3000, 5000].filter((price) => maxPrice != null && price <= maxPrice);
  return candidates.length ? candidates : [1000, 2000, 3000];
}

function comparePrice(left, right) {
  const leftPrice = Number.isFinite(left.priceFrom) ? Number(left.priceFrom) : Number.POSITIVE_INFINITY;
  const rightPrice = Number.isFinite(right.priceFrom) ? Number(right.priceFrom) : Number.POSITIVE_INFINITY;
  return leftPrice - rightPrice;
}

function catalogPopularScore(row) {
  let score = (row.sessionCount || 1) * 1000;
  if (String(row.manualLandingStatus || '').toUpperCase() === 'PINNED') score += 1_000_000;
  score += (row.landingSlugs?.length || 0) * 500;
  return score;
}

function compareSessionTime(left, right) {
  const leftOpen = isOpenDate(left) && !left.startsAt;
  const rightOpen = isOpenDate(right) && !right.startsAt;
  const leftTime = leftOpen
    ? Number.MAX_SAFE_INTEGER - 1
    : left.startsAt
      ? new Date(left.startsAt).getTime()
      : Number.POSITIVE_INFINITY;
  const rightTime = rightOpen
    ? Number.MAX_SAFE_INTEGER - 1
    : right.startsAt
      ? new Date(right.startsAt).getTime()
      : Number.POSITIVE_INFINITY;
  return leftTime - rightTime || String(left.title).localeCompare(String(right.title), 'ru');
}

export function compareCatalogOrder(left, right, sort, nowMs = Date.now()) {
  if (sort === 'price' || sort === 'price_asc') return comparePrice(left, right) || compareSessionTime(left, right);
  if (sort === 'price_desc') return comparePrice(right, left) || compareSessionTime(left, right);
  if (sort === 'popular') return catalogPopularScore(right) - catalogPopularScore(left) || compareSessionTime(left, right);
  if (sort === 'departing_soon') {
    const leftSoon = isDepartingSoon(left, nowMs) ? 0 : 1;
    const rightSoon = isDepartingSoon(right, nowMs) ? 0 : 1;
    return leftSoon - rightSoon || compareSessionTime(left, right);
  }
  return compareSessionTime(left, right);
}

function isDepartingSoon(row, nowMs) {
  if (!row.startsAt) return false;
  const startsAt = new Date(row.startsAt).getTime();
  if (!Number.isFinite(startsAt)) return false;
  const diffMs = startsAt - nowMs;
  return diffMs > 0 && diffMs <= 120 * 60 * 1000;
}

/**
 * `toPublicCatalogListItem` port. Field-for-field the same object the API
 * returns for one catalog row.
 */
export function toListCard(row) {
  const item = {
    id: row.id,
    title: row.title,
    city: row.city,
    destination: row.destination,
    destinationType: row.destinationType,
    venue: row.venue,
    venueKind: row.venueKind,
    category: row.category,
    tags: (row.tags || []).slice(0, 4),
    startsAt: row.startsAt,
    dateLabel: row.dateLabel,
    timeLabel: row.timeLabel,
    timeBucket: row.timeBucket,
    upcomingSlots: (row.upcomingSlots || []).slice(0, 4).map((slot) => ({
      ...(slot.id ? { id: slot.id } : {}),
      ...(slot.eventId ? { eventId: slot.eventId } : {}),
      startsAt: slot.startsAt,
      dateLabel: slot.dateLabel,
      timeLabel: slot.timeLabel,
      ...(slot.vacant != null ? { vacant: slot.vacant } : {}),
    })),
  };

  if (row.seoImportPending === true) item.seoImportPending = true;
  if (row.slug != null) item.slug = row.slug;
  if (row.eventPageSlug != null) item.eventPageSlug = row.eventPageSlug;
  if (row.eventPagePublishedSlug != null) item.eventPagePublishedSlug = row.eventPagePublishedSlug;
  if (row.eventPageIndexableSlug != null) item.eventPageIndexableSlug = row.eventPageIndexableSlug;
  if (row.groupKey != null) item.groupKey = row.groupKey;
  if (row.groupEventIds?.length) item.groupEventIds = row.groupEventIds.slice(0, 12);
  if (row.groupedEventsCount != null) item.groupedEventsCount = row.groupedEventsCount;
  if (row.sessionCount != null) item.sessionCount = row.sessionCount;
  if (row.peerCityCount != null) item.peerCityCount = row.peerCityCount;
  if (row.citySlug != null) item.citySlug = row.citySlug;
  if (row.venueSlug != null) item.venueSlug = row.venueSlug;
  if (row.venueMetroStation != null) item.venueMetroStation = row.venueMetroStation;
  if (row.venueAddress != null) item.venueAddress = row.venueAddress;
  if (row.subcategories?.length) item.subcategories = row.subcategories.slice(0, 4);
  if (row.catalogCategory !== undefined) item.catalogCategory = row.catalogCategory;
  if (row.catalogSubcategory !== undefined) item.catalogSubcategory = row.catalogSubcategory;
  if (row.catalogLists?.length) item.catalogLists = row.catalogLists;
  if (row.tagLabels?.length) item.tagLabels = row.tagLabels;
  if (row.kind != null) item.kind = row.kind;
  if (row.sourceStatus != null) item.sourceStatus = row.sourceStatus;
  if (row.ageLimit != null) item.ageLimit = row.ageLimit;
  if (row.priceFrom != null) item.priceFrom = row.priceFrom;
  if (row.priceTo != null) item.priceTo = row.priceTo;
  if (row.vacant != null) item.vacant = row.vacant;
  if (row.imageUrl != null) item.imageUrl = row.imageUrl;
  if (row.rating != null) item.rating = row.rating;
  if (row.purchaseReady != null) item.purchaseReady = row.purchaseReady;
  if (row.purchaseMode != null) item.purchaseMode = row.purchaseMode;
  if (row.purchaseProvider != null) item.purchaseProvider = row.purchaseProvider;
  if (row.purchaseUrl != null) item.purchaseUrl = row.purchaseUrl;
  if (row.widgetUrl != null) item.widgetUrl = row.widgetUrl;
  if (row.deeplinkUrl != null) item.deeplinkUrl = row.deeplinkUrl;

  const description = toTeaser(row.description);
  if (description) item.description = description;
  return item;
}

/**
 * Full listing pipeline for one query: filter -> sort -> page -> card -> facets.
 * Mirrors buildPublicCatalogDto (public-catalog.dto.ts:566-606).
 */
export function runListingPipeline(rows, query = {}, options = {}) {
  const limit = options.limit ?? 24;
  const offset = options.offset ?? 0;
  const sort = query.sort || 'time';
  const nowMs = options.nowMs ?? Date.now();
  const sourceRows = rows.filter((row) => (options.includeNoCover ? true : Boolean(row.imageUrl)));
  const filtered = sourceRows.filter((row) => matchesCatalogQuery(row, query, {}, nowMs));
  const sorted = [...filtered].sort((left, right) => compareCatalogOrder(left, right, sort, nowMs));
  const page = sorted.slice(offset, offset + limit);
  return {
    total: sorted.length,
    items: page.map(toListCard),
    facets: buildConditionalCatalogFacets(sourceRows, query, nowMs),
    order: page.map((row) => row.id),
  };
}
