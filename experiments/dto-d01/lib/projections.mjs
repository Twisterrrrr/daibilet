/**
 * D01 projections.
 *
 * Pure functions over one catalog row (a `PublicSessionDto` as stored in the
 * disk v3 snapshot). No imports from apps/: the field lists below are derived
 * from the read paths at control base abe0eed6 and every entry names the code
 * that needs it, so the dependency map is reviewable in one place.
 *
 * Code references (control base abe0eed6):
 *   apps/backend/src/public-catalog.dto.ts:518-545    resolveCatalogSelection
 *   apps/backend/src/public-catalog.dto.ts:1570-1637  matchesCatalogQuery
 *   apps/backend/src/public-catalog.dto.ts:1639-1681  buildConditionalCatalogFacets
 *   apps/backend/src/public-catalog.dto.ts:1724-1806  sortCatalogSessions + compare*
 *   apps/backend/src/public-catalog.dto.ts:1883-1990  hydrateCatalogUpcomingSlots
 *   apps/backend/src/public-catalog-list-item.ts:8-71 toPublicCatalogListItem
 *   apps/backend/src/public-catalog-date-filter.ts    sessionMatchesCatalogPresetDate/DayRange
 *   apps/backend/src/public-catalog-exclusions.ts:9-38 museum admission / HP combo gates
 */

/** Fields the listing read path reads, with the consumer that reads them. */
export const LISTING_REQUIRED = Object.freeze({
  // identity + grouping
  id: 'matchesCatalogQuery ids, hydrateCatalogUpcomingSlots targetIds',
  title: 'matchesCatalogQuery q, compareSessionTime tiebreak, list item',
  slug: 'toPublicCatalogListItem (card link)',
  eventPageSlug: 'card canonical link',
  eventPagePublishedSlug: 'card canonical link',
  eventPageIndexableSlug: 'card indexable link',
  groupKey: 'matchesCatalogQuery ids, rebuild grouping key',
  groupEventIds: 'hydrateCatalogUpcomingSlots eventIds + list item (capped 12)',
  groupedEventsCount: 'list item',
  sessionCount: 'catalogPopularScore, list item',
  peerCityCount: 'list item',
  // geo + taxonomy filters and facets
  city: 'matchesCatalogCity, matchesCatalogQuery q, facets.cities, list item',
  citySlug: 'matchesCatalogCity',
  sourceCitySlug: 'matchesCatalogCity',
  destination: 'matchesCatalogQuery destination, facets.cities, sort tiebreak',
  destinationType: 'list item',
  venue: 'matchesCatalogQuery q, list item',
  venueSlug: 'list item',
  venueMetroStation: 'list item',
  venueAddress: 'list item',
  venueKind: 'list item',
  category: 'matchesCatalogQuery category/q, list item',
  catalogCategory: 'matchesCatalogQuery category, list item',
  catalogSubcategory: 'matchesCatalogQuery category, facets.categories, list item',
  catalogLists: 'matchesCatalogQuery tag, facets.catalogLists, list item',
  subcategories: 'matchesCatalogQuery category/q, facets.subcategories, list item',
  tags: 'matchesCatalogQuery tag/q, list item',
  tagLabels: 'list item',
  landingSlugs: 'matchesCatalogQuery landing/excludeLanding, facets.landings, catalogPopularScore',
  manualLandingStatus: 'catalogPopularScore PINNED boost',
  // schedule + price + availability
  kind: 'isOpenDateCatalogSession, list item',
  sourceStatus: 'isOpenDateCatalogSession, list item',
  ageLimit: 'matchesCatalogAgeLimit, list item',
  startsAt: 'compareSessionTime, isDepartingSoonSession, date presets, list item',
  dateLabel: 'list item',
  timeLabel: 'list item',
  timeBucket: 'matchesCatalogPresetDate(evening), list item',
  timeZone: 'matchesCatalogPresetDate/DayRange, hydrateCatalogUpcomingSlots',
  upcomingSlots: 'date presets/day range + card chip slots (4) + hydrate shortfall check',
  priceFrom: 'matchesCatalogPrice, comparePrice, buildCatalogPriceSteps, list item',
  priceTo: 'list item',
  vacant: 'list item + CTA availability',
  imageUrl: 'sessionHasCoverImage, list item',
  rating: 'list item',
  // purchase + CTA
  purchaseReady: 'list item + CTA gate',
  purchaseMode: 'list item',
  purchaseProvider: 'hydrateCatalogUpcomingSlots targeting, list item',
  purchaseUrl: 'toPublicCatalogListItem CTA',
  widgetUrl: 'toPublicCatalogListItem CTA',
  deeplinkUrl: 'list item',
  seoImportPending: 'list item (physical fallback noindex)',
  description: 'toPublicCatalogListItem teaser only (clipped to 3 sentences)',
});

/** Snapshot fields the listing path never reads (verified against the code above). */
export const LISTING_UNUSED = Object.freeze({
  sourceSlug: 'provider-side slug; consumed by rebuild/import, not by listing',
  offerTitle: 'tariff title; card uses priceFrom/vacant, PDP reads it from DB',
  offerSourceCode: 'rebuild/import provenance only',
  cityId: 'internal id; listing filters on citySlug/name',
  venueId: 'internal id; listing links by venueSlug (Places slice keeps it)',
  purchaseUrlSource: 'provenance of purchaseUrl, never rendered',
});

/** Per-slot fields the list item keeps; everything else on a slot is dropped. */
export const LISTING_SLOT_FIELDS = Object.freeze([
  'id',
  'eventId',
  'startsAt',
  'dateLabel',
  'timeLabel',
  'vacant',
]);

/**
 * Output bounds. These apply to the PUBLISHED CARD only — they must never be
 * applied to the stored row, because the filter, search, facet and hydration
 * paths read the whole value.
 *
 * Counterexamples confirmed by the owner on b5215af72:
 *   - fifth tag: filter by tags[4] matched 1 row on the full snapshot and 0 on
 *     the projection (matchesCatalogQuery uses session.tags.includes);
 *   - fifth subcategory: same for subcategories[4]
 *     (pickCatalogSubcategories returns up to 8 labels);
 *   - search by the fifth subcategory: same, q searches every subcategory;
 *   - groupEventIds: the heavy card keeps 2465 ids for slot hydration
 *     (public-catalog.dto.ts:1883-1990), so a 12-id cap on the stored row
 *     starves hydration even though the card itself only shows 12.
 */
export const CARD_OUTPUT_LIMITS = Object.freeze({
  groupEventIds: 12,
  tags: 4,
  subcategories: 4,
  upcomingSlots: 4,
  descriptionSentences: 3,
});

/** @deprecated kept for older scripts; card bounds never shrink stored rows. */
export const LISTING_LIMITS = CARD_OUTPUT_LIMITS;

/** Schedule slice: physical slots/offers. Editorial text and taxonomy are not read. */
export const SCHEDULE_REQUIRED = Object.freeze({
  id: 'group anchor id',
  groupKey: 'group identity',
  groupEventIds: 'physical Event ids queried for EventSession/EventOffer rows',
  sessionCount: 'calendar header count',
  title: 'calendar header',
  city: 'calendar header',
  citySlug: 'calendar route',
  timeZone: 'slot local time rendering',
  kind: 'OPEN_DATE has no physical slots',
  sourceStatus: 'sale status gate',
  purchaseProvider: 'TC/TEP widget selection',
  purchaseUrl: 'widget CTA',
  widgetUrl: 'widget CTA',
  deeplinkUrl: 'widget fallback CTA',
  purchaseReady: 'CTA gate',
  purchaseMode: 'CTA gate',
  priceFrom: 'calendar price floor',
  priceTo: 'calendar price ceiling',
  vacant: 'calendar availability',
  slug: 'fallback link',
  eventPageSlug: 'canonical link',
  eventPagePublishedSlug: 'canonical link',
  eventPageIndexableSlug: 'indexable link',
  venueSlug: 'place link',
  venue: 'calendar header',
});

/** Detail slice: what an EventPage PDP needs from the catalog row. */
export const DETAIL_REQUIRED = Object.freeze({
  ...LISTING_REQUIRED,
  // Detail keeps the editorial body and the fields the listing deliberately drops.
  description: 'full editorial body (PDP lead + program)',
  sourceSlug: 'PDP provenance link',
  offerTitle: 'PDP tariff block',
  venueId: 'Places link',
  cityId: 'city hub link',
  purchaseUrlSource: 'CTA provenance shown in the purchase block',
  offerSourceCode: 'tariff provenance',
});

function pick(row, keys) {
  const out = {};
  for (const key of keys) {
    if (row[key] !== undefined) out[key] = row[key];
  }
  return out;
}

function projectSlot(slot) {
  const out = {};
  for (const key of LISTING_SLOT_FIELDS) {
    if (slot[key] !== undefined) out[key] = slot[key];
  }
  return out;
}

/**
 * Port of `toListDescriptionPlain` + `clipToSentences`
 * (apps/backend/src/public-catalog-list-item.ts:129-182, control base abe0eed6).
 * Kept byte-for-byte identical so listing parity holds on the description field.
 */
const LIST_DESCRIPTION_MAX_CHARS = 320;

function clipToSentences(text, maxSentences, maxChars = LIST_DESCRIPTION_MAX_CHARS) {
  if (maxSentences < 1) return text;
  const ends = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch !== '.' && ch !== '!' && ch !== '?' && ch !== '…') continue;
    const before = text.slice(Math.max(0, i - 4), i);
    if (ch === '.' && /(?:^|[\s(,])[а-яёa-z]{1,3}$/iu.test(before)) continue;
    const rest = text.slice(i + 1);
    if (!rest.trim()) {
      ends.push(i + 1);
      continue;
    }
    if (/^\s+\S/.test(rest)) ends.push(i + 1);
  }
  if (ends.length >= maxSentences) {
    return text.slice(0, ends[maxSentences - 1]).trim();
  }
  if (text.length <= maxChars) return text;
  const withinBudget = ends.filter((end) => end <= maxChars);
  if (withinBudget.length > 0) {
    return text.slice(0, withinBudget[withinBudget.length - 1]).trim();
  }
  let cut = text.slice(0, maxChars);
  const space = cut.lastIndexOf(' ');
  if (space > Math.floor(maxChars * 0.55)) cut = cut.slice(0, space);
  return `${cut.trim().replace(/[,:;·•\-–—]+$/u, '')}…`;
}

export function toTeaser(value) {
  if (!value) return undefined;
  const plain = String(value)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return undefined;
  return clipToSentences(plain, LISTING_LIMITS.descriptionSentences);
}


/**
 * Listing projection: a row complete for every listing query, filter, facet,
 * sort, hydration key and card field, with nothing else.
 *
 * options.keepFullGroupIds keeps unbounded groupEventIds (hydration unchanged).
 * options.keepAllPreviewSlots keeps every preview slot (date presets read them).
 */
export function toListingRow(row, options = {}) {
  const keepAllPreviewSlots = options.keepAllPreviewSlots !== false;
  const keys = Object.keys(LISTING_REQUIRED).filter((key) => key !== 'description');
  const out = pick(row, keys);
  // Full filter index: tags, subcategories and group membership are stored in
  // full. Bounds live in the card mapper (toPublicCatalogListItem), never here.
  if (row.groupEventIds?.length) out.groupEventIds = row.groupEventIds;
  if (row.tags?.length) out.tags = row.tags;
  if (row.subcategories?.length) out.subcategories = row.subcategories;
  // Variant: membership lives only in the separate membership document.
  if (options.dropMembership === true) delete out.groupEventIds;
  if (row.upcomingSlots?.length) {
    const slots = keepAllPreviewSlots
      ? row.upcomingSlots.map(projectSlot)
      : row.upcomingSlots.slice(0, CARD_OUTPUT_LIMITS.upcomingSlots).map(projectSlot);
    if (slots.length) out.upcomingSlots = slots;
  }
  const teaser = toTeaser(row.description);
  if (teaser) out.description = teaser;
  return out;
}

/**
 * Group membership as its own document. Slot hydration
 * (hydrateCatalogUpcomingSlots) needs the complete event set for a group;
 * storing it once keeps it out of every per-city listing row.
 */
export function toGroupMembership(row) {
  return {
    groupKey: row.groupKey ?? null,
    anchorId: row.id,
    eventIds: row.groupEventIds ?? [row.id],
    eventCount: row.groupedEventsCount ?? row.groupEventIds?.length ?? 1,
  };
}

export function toMembershipIndex(rows) {
  const index = {};
  for (const row of rows) {
    const membership = toGroupMembership(row);
    index[membership.groupKey ?? membership.anchorId] = membership;
  }
  return index;
}

/** Schedule projection: physical calendar slice, no editorial body, no taxonomy. */
export function toScheduleRow(row) {
  const out = pick(row, Object.keys(SCHEDULE_REQUIRED));
  if (row.groupEventIds?.length) out.groupEventIds = row.groupEventIds;
  return out;
}

/** Detail projection: editorial row, full description, full group membership. */
export function toDetailRow(row) {
  const out = pick(row, Object.keys(DETAIL_REQUIRED));
  if (row.groupEventIds?.length) out.groupEventIds = row.groupEventIds;
  if (row.tags?.length) out.tags = row.tags;
  if (row.subcategories?.length) out.subcategories = row.subcategories;
  return out;
}

/**
 * Aggregate document: the cheap inputs for facets/counts/price steps.
 *
 * SUPERSEDED on stage 2: the Lite generation already publishes a facets
 * document (index fields + dictionary) behind the CityFirst pointer, and
 * `apps/backend/src/dto-d01-lite-aggregates.test.ts` proves it answers the
 * same as the real R2 pipeline on D01 rows. Reuse that document; this builder
 * stays only as the standalone comparison baseline.
 */
export function toAggregateRow(row) {
  return {
    id: row.id,
    destination: row.destination ?? null,
    city: row.city ?? null,
    citySlug: row.citySlug ?? null,
    sourceCitySlug: row.sourceCitySlug ?? null,
    category: row.category ?? null,
    catalogCategory: row.catalogCategory ?? null,
    catalogSubcategory: row.catalogSubcategory ?? null,
    subcategories: row.subcategories ?? null,
    catalogLists: row.catalogLists ?? null,
    landingSlugs: row.landingSlugs ?? null,
    tags: row.tags ?? null,
    priceFrom: row.priceFrom ?? null,
    ageLimit: row.ageLimit ?? null,
    kind: row.kind ?? null,
    sourceStatus: row.sourceStatus ?? null,
    startsAt: row.startsAt ?? null,
    timeBucket: row.timeBucket ?? null,
    timeZone: row.timeZone ?? null,
    upcomingSlots: (row.upcomingSlots ?? []).map((slot) => ({ startsAt: slot.startsAt })),
    title: row.title ?? null,
    venue: row.venue ?? null,
  };
}

/** Serialized UTF-8 size of one value, matching the audit's field_bytes method. */
export function valueBytes(value) {
  if (value === undefined) return 0;
  if (typeof value === 'string') return Buffer.byteLength(value, 'utf8');
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

export function rowBytes(row) {
  return Buffer.byteLength(JSON.stringify(row), 'utf8');
}

export function collectionBytes(collection) {
  return Buffer.byteLength(JSON.stringify(collection), 'utf8');
}

export function fieldByteTotals(rows) {
  const totals = {};
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      totals[key] = (totals[key] ?? 0) + valueBytes(row[key]);
    }
  }
  return totals;
}

/** Remove every key the listing path never reads; returns a new array. */
export function stripUnusedForListing(rows) {
  const unused = new Set(Object.keys(LISTING_UNUSED));
  return rows.map((row) => {
    const out = { ...row };
    for (const key of unused) delete out[key];
    return out;
  });
}
