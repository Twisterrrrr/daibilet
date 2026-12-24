/**
 * DAIBILET Lite (Events read path): precomputed facet index and compiled query.
 *
 * The generation carries, inside the existing documents, the numeric keys the
 * catalog pipeline filters and counts by:
 *
 *   - `destId`      index of `destination || city` (cities facet key)
 *   - `catId`       index of `catalogSubcategory.title` (categories facet key)
 *   - `subIds`      `pickCatalogSubcategories(session, 8)` minus `catalogSubcategory.title`
 *   - `listIds`     `catalogLists` pairs
 *   - `landingRawIds` / `landingLcIds`  landing slugs (raw for `landing`, lowercased for `excludeLanding`)
 *   - `catTokens`   category membership tokens (`category`, `pickCatalogSubcategories(session)`,
 *                   `catalogSubcategory.slug/title`, `catalogCategory.slug/title`)
 *   - `tagTokens`   `tags` + `catalogLists` keys/titles
 *   - `slotDays` / `slotWeekends` / `hasValidCandidate` / `openDate` / `evening` / `startHour` / `ageN` / `tzId`
 *
 * Everything is derived from the same `PublicSessionDto` fields the R2 predicate
 * reads, once at projection time, so a request evaluates integer comparisons
 * instead of running `Intl` date math, `pickCatalogSubcategories` and
 * `process.env` lookups per row.
 */
import { pickCatalogSubcategories } from './public-catalog.mapper.js';
import { parseSessionStartsAt, timeBucket } from './public-datetime.js';
import { getLocalDateParts, isLocalWeekend, localHourFromInstant, resolveCityTimeZone } from './city-timezone.js';
import { findLandingRule } from './landing-rules.js';
import { isHpComboListingExcluded } from './public-catalog-exclusions.js';
import { LiteEventsGenerationError } from './lite-events-generation.js';
import type { PublicSessionDto } from './types/public.js';
import type { PublicCatalogQuery } from './types/schemas.js';
import { inspectLiteEventsDict, type LiteEventRow, type LiteFilterFields, type LiteEventsDict } from './lite-events-types.js';

export type { LiteEventsDict };

type Accumulator = {
  destinations: Map<string, number>;
  categories: Map<string, number>;
  subcategories: Map<string, number>;
  lists: Map<string, number>;
  landingRaw: Map<string, number>;
  landingLc: Map<string, number>;
  tokens: Map<string, number>;
  timeZones: Map<string, number>;
};

/** Build the empty dictionary before the row pass. */
export function createLiteEventsDict(): Accumulator {
  return {
    destinations: new Map(),
    categories: new Map(),
    subcategories: new Map(),
    lists: new Map(),
    landingRaw: new Map(),
    landingLc: new Map(),
    tokens: new Map(),
    timeZones: new Map(),
  };
}

function intern(map: Map<string, number>, value: string): number {
  const existing = map.get(value);
  if (existing !== undefined) return existing;
  const id = map.size;
  map.set(value, id);
  return id;
}

export function liteEventCategoryTokens(session: PublicSessionDto): string[] {
  const tokens: string[] = [];
  if (session.category) tokens.push(session.category);
  for (const label of pickCatalogSubcategories(session)) tokens.push(label);
  if (session.catalogSubcategory?.slug) tokens.push(session.catalogSubcategory.slug);
  if (session.catalogSubcategory?.title) tokens.push(session.catalogSubcategory.title);
  if (session.catalogCategory?.slug) tokens.push(session.catalogCategory.slug);
  if (session.catalogCategory?.title) tokens.push(session.catalogCategory.title);
  return tokens;
}

export function liteEventTagTokens(session: PublicSessionDto): string[] {
  const tokens: string[] = [...(session.tags || [])];
  for (const entry of session.catalogLists || []) {
    if (entry?.key) tokens.push(entry.key);
    if (entry?.title) tokens.push(entry.title);
  }
  return tokens;
}

/** Per-row keys stored in the compact row (generation schema v6). */
export type LiteIndexFields = Pick<
  LiteFilterFields,
  | 'destId'
  | 'catId'
  | 'subIds'
  | 'listIds'
  | 'landingRawIds'
  | 'landingLcIds'
  | 'catTokens'
  | 'tagTokens'
  | 'ageN'
  | 'tzId'
  | 'filterStartsAt'
  | 'slotDays'
  | 'slotWeekends'
  | 'hasValidCandidate'
  | 'evening'
  | 'startHour'
  | 'openDate'
  | 'hpCombo'
>;

function humanizeLandingSlug(slug: string): string {
  return slug
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}


function localDayIndex(ms: number, timeZone: string): number {
  // Same local calendar day the R2 preset check compares: `diffLocalDays(a, b, tz)`
  // is the difference of these day numbers.
  const parts = getLocalDateParts(ms, timeZone);
  if (parts === null) return Number.NaN;
  return Date.UTC(parts.year, parts.month - 1, parts.day) / 86400000;
}

/** Local calendar day number of `now` in every timezone of the generation. */
export function liteTodayDays(dict: LiteEventsDict, now: number): number[] {
  return dict.timeZones.map((timeZone) => localDayIndex(now, timeZone));
}

/**
 * Local hour of the snapshot start instant in the row timezone, `-1` when the
 * instant is absent, unparseable or the zone yields no integer hour. Used both
 * by the producer and by the reader (which recomputes it from `filterStartsAt`).
 */
export function filterStartHour(instantMs: number, timeZone: string): number {
  if (!Number.isFinite(instantMs)) return -1;
  const hour = localHourFromInstant(new Date(instantMs), timeZone);
  return Number.isInteger(hour) && hour >= 0 && hour <= 24 ? hour : -1;
}

export function liteEventIndexFields(
  session: PublicSessionDto,
  filterSource: PublicSessionDto,
  accumulator: Accumulator,
): LiteIndexFields {
  const destinationKey = session.destination || session.city || '';
  const destId = destinationKey ? intern(accumulator.destinations, destinationKey) : -1;
  const categoryTitle = session.catalogSubcategory?.title || '';
  const catId = categoryTitle ? intern(accumulator.categories, categoryTitle) : -1;
  const subIds = pickCatalogSubcategories(session, 8)
    .filter((label) => label !== categoryTitle)
    .map((label) => intern(accumulator.subcategories, label));
  const listIds = (session.catalogLists || []).map((entry) =>
    intern(accumulator.lists, `${entry.key}\u0000${entry.title}`),
  );
  const landingRawIds: number[] = [];
  const landingLcIds: number[] = [];
  for (const raw of session.landingSlugs || []) {
    const slug = String(raw ?? '');
    if (slug) landingRawIds.push(intern(accumulator.landingRaw, slug));
    const lower = slug.trim().toLowerCase();
    if (lower) landingLcIds.push(intern(accumulator.landingLc, lower));
  }
  const catTokens = liteEventCategoryTokens(session).map((token) => intern(accumulator.tokens, token));
  const tagTokens = liteEventTagTokens(session).map((token) => intern(accumulator.tokens, token));

  const ageMatch = String(session.ageLimit ?? '').match(/\d+/);
  const ageN = ageMatch ? Number(ageMatch[0]) : -1;

  const effectiveTimeZone = String(filterSource.timeZone || 'Europe/Moscow');
  const tzId = intern(accumulator.timeZones, effectiveTimeZone);

  // The snapshot row's own primary start: R2's `evening` preset reads
  // `session.timeBucket`, which the snapshot mapper derives from exactly this
  // instant (`timeBucket(startsAt, timeZone)`). The hydrated card may carry a
  // different primary slot, so the instant itself is stored and both derived
  // fields (`startHour`, `evening`) are recomputed from it on load.
  const filterStartsAt = filterSource.startsAt ?? '';
  const filterStartMs = filterStartsAt ? parseSessionStartsAt(filterStartsAt).getTime() : Number.NaN;
  const startHour = filterStartHour(filterStartMs, effectiveTimeZone);

  const candidates = new Set<string>();
  if (filterSource.startsAt) candidates.add(filterSource.startsAt);
  for (const slot of filterSource.upcomingSlots || []) {
    if (slot?.startsAt) candidates.add(slot.startsAt);
  }
  const slotDays: number[] = [];
  const slotWeekends: number[] = [];
  for (const candidate of candidates) {
    const parsed = parseSessionStartsAt(candidate);
    const ms = parsed.getTime();
    if (!Number.isFinite(ms)) continue;
    slotDays.push(localDayIndex(ms, effectiveTimeZone));
    slotWeekends.push(isLocalWeekend(parsed, effectiveTimeZone) ? 1 : 0);
  }

  return {
    destId,
    catId,
    subIds,
    listIds,
    landingRawIds,
    landingLcIds,
    catTokens,
    tagTokens,
    ageN,
    tzId,
    filterStartsAt,
    slotDays,
    slotWeekends,
    hasValidCandidate: slotDays.length > 0,
    evening: filterSource.timeBucket === 'evening' || filterSource.timeBucket === 'night',
    startHour,
    openDate:
      String(filterSource.kind || '').toUpperCase() === 'OPEN_DATE' ||
      String(filterSource.sourceStatus || '').toLowerCase() === 'open_date',
    hpCombo: isHpComboListingExcluded(session),
  };
}

export function finalizeLiteEventsDict(accumulator: Accumulator): LiteEventsDict {
  const byId = (map: Map<string, number>, count: number): string[] => {
    const out = new Array<string>(count);
    for (const [value, id] of map) out[id] = value;
    return out;
  };
  const destinations = byId(accumulator.destinations, accumulator.destinations.size);
  const categories = byId(accumulator.categories, accumulator.categories.size);
  const subcategories = byId(accumulator.subcategories, accumulator.subcategories.size);
  const landingIdCount = accumulator.landingRaw.size;
  const landingSlugs = byId(accumulator.landingRaw, landingIdCount);
  const listEntries = new Array<{ key: string; title: string }>(accumulator.lists.size);
  for (const [encoded, id] of accumulator.lists) {
    const [key, title] = encoded.split('\u0000');
    listEntries[id] = { key: key ?? '', title: title ?? '' };
  }
  return {
    destinations,
    categories,
    subcategories,
    lists: listEntries,
    landingRaw: Object.fromEntries(accumulator.landingRaw),
    landingLc: Object.fromEntries(accumulator.landingLc),
    landingSlugs,
    landingTitles: landingSlugs.map((slug) => findLandingRule(slug)?.title || humanizeLandingSlug(slug)),
    tokens: Object.fromEntries(accumulator.tokens),
    timeZones: byId(accumulator.timeZones, accumulator.timeZones.size),
  };
}


interface DictBounds {
  maxLandingLc: number;
  maxToken: number;
}

const dictBoundsCache = new WeakMap<object, DictBounds>();
const validatedRows = new WeakMap<object, WeakSet<object>>();

function dictError(detail: string): LiteEventsGenerationError {
  return new LiteEventsGenerationError('document_corrupt', `generation dictionary: ${detail}`);
}

/**
 * Strict dictionary validation. A dictionary that is truncated, has a gap in an
 * id space or disagrees with its own arrays would make the reader hide cards or
 * return empty facets; it must fail closed (`document_corrupt` -> R2) instead.
 * The structural pass lives in lite-events-types so the store can run it without
 * importing this module.
 */
export function validateLiteEventsDict(dict: LiteEventsDict): DictBounds {
  if (!dict || typeof dict !== 'object') throw dictError('dictionary is missing');
  const cached = dictBoundsCache.get(dict);
  if (cached) return cached;
  const inspection = inspectLiteEventsDict(dict);
  if (!inspection.ok) throw dictError(inspection.reason);
  const bounds: DictBounds = { maxLandingLc: inspection.maxLandingLc, maxToken: inspection.maxToken };
  dictBoundsCache.set(dict, bounds);
  return bounds;
}


function assertIdList(value: unknown, max: number, label: string, rowId: string): void {
  if (!Array.isArray(value)) throw dictError(`row ${rowId} ${label} must be an array`);
  for (const id of value) {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0 || id > max) {
      throw dictError(`row ${rowId} ${label} refers to id ${String(id)} outside 0..${max}`);
    }
  }
}

const MAX_FACET_CATEGORY_TOKENS = 4;

const TIME_BUCKETS = new Set(['morning', 'day', 'evening', 'night']);
const isEveningBucket = (bucket: string): boolean => bucket === 'evening' || bucket === 'night';
/**
 * Evening-ness straight from the local hour. `timeBucket` (public-datetime)
 * returns evening for 17..22 and night for 23..5, so the two buckets that the
 * `evening` preset matches are `hour >= 17` and `hour < 6`. Keeping the second
 * arithmetic copy of the same calendar fact is what lets the row verify its own
 * flag without re-rendering the bucket.
 */
const isEveningHour = (hour: number): boolean => hour >= 17 || hour < 6;

/**
 * Day number -> weekend flag. Day numbers are local calendar days counted from
 * 1970-01-01 (a Thursday), so the weekday is pure arithmetic - the same
 * calendar fact `isLocalWeekend` derives from the instant.
 */
function weekendOfDayNumber(day: number): number {
  const weekday = (((day + 4) % 7) + 7) % 7;
  return weekday === 0 || weekday === 6 ? 1 : 0;
}

/** Bucket of a rendered `HH:MM` label (R2 formats the waking hours the same way). */
function bucketOfTimeLabel(label: string): string | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(label);
  if (!match) return null;
  const hour = Number(match[1]);
  if (hour >= 6 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 17) return 'day';
  if (hour >= 17 && hour < 23) return 'evening';
  return 'night';
}


/** Token ids of the labels the row itself names (category + subcategories). */
function labelTokenIds(dict: LiteEventsDict, catLabel: string, subLabels: string[]): Set<number> {
  const allowed = new Set<number>();
  for (const label of [catLabel, ...subLabels]) {
    if (!label || !hasOwn(dict.tokens, label)) continue;
    allowed.add(dict.tokens[label]!);
  }
  return allowed;
}

function rowError(rowId: string, detail: string): LiteEventsGenerationError {
  return new LiteEventsGenerationError('document_corrupt', `row ${rowId}: ${detail}`);
}

/**
 * The row's numeric keys must also agree with the values the row already
 * carries: a token id list must contain the tokens of the row's own labels, and
 * every label a dictionary id resolves to must be the label the row means. This
 * is what separates "the index is intact" from "the index is in range".
 */
function requireToken(
  dict: LiteEventsDict,
  rowId: string,
  field: 'catTokens' | 'tagTokens',
  value: string,
  ids: number[],
): void {
  if (!value) return;
  if (!hasOwn(dict.tokens, value)) {
    throw rowError(rowId, `${field} needs the token "${value}", which the dictionary does not carry`);
  }
  if (!ids.includes(dict.tokens[value]!)) {
    throw rowError(rowId, `${field} does not contain the token for "${value}"`);
  }
}

/** Semantic checks shared by city and facet rows (no list card involved). */
function validateCommonRowSemantics(row: LiteFilterFields, dict: LiteEventsDict, rowId: string): void {
  // Availability flag vs the slot days it summarises. Both are row-local, so a
  // mismatch is impossible for any published row, whatever the other document says.
  if (row.hasValidCandidate !== (row.slotDays.length > 0)) {
    throw rowError(
      rowId,
      `hasValidCandidate ${row.hasValidCandidate} contradicts ${row.slotDays.length} slot day(s)`,
    );
  }
  // Date-filter facts are recomputed from the source instant the row carries
  // (`filterStartsAt`), never from the hydrated card and never from two derived
  // fields agreeing with each other: R2 filters the snapshot row, the card is
  // built after DB hydration and may legitimately carry another primary slot.
  // The snapshot mapper derives `timeBucket` from this same instant
  // (`timeBucket(startsAt, timeZone)`); open-date rows are mapped to 'day' and
  // never match the `evening` preset, so they must not be flagged as evening.
  const timeZone = dict.timeZones[row.tzId] ?? '';
  const filterStartMs = row.filterStartsAt ? parseSessionStartsAt(row.filterStartsAt).getTime() : Number.NaN;
  const startParseable = Number.isFinite(filterStartMs);
  const expectedHour = filterStartHour(filterStartMs, timeZone);
  if (row.startHour !== expectedHour) {
    throw rowError(
      rowId,
      `startHour ${row.startHour} contradicts filterStartsAt "${row.filterStartsAt}" (expected ${expectedHour})`,
    );
  }
  const expectedEvening = row.openDate ? false : isEveningBucket(timeBucket(row.filterStartsAt, timeZone));
  if (row.evening !== expectedEvening) {
    throw rowError(
      rowId,
      `evening ${row.evening} contradicts filterStartsAt "${row.filterStartsAt}" (timeBucket ${
        row.openDate ? 'open-date' : timeBucket(row.filterStartsAt, timeZone)
      })`,
    );
  }
  if (row.evening !== isEveningHour(row.startHour) && row.startHour >= 0) {
    throw rowError(
      rowId,
      `evening ${row.evening} contradicts the filter start hour ${row.startHour}`,
    );
  }
  // The snapshot primary start is one of the date candidates, so its local day
  // must be among the days the row lists (R2 counts the same candidates).
  if (startParseable) {
    const primaryDay = localDayIndex(filterStartMs, timeZone);
    if (!row.slotDays.includes(primaryDay)) {
      throw rowError(
        rowId,
        `filterStartsAt "${row.filterStartsAt}" resolves to day ${primaryDay}, which is not in slotDays`,
      );
    }
  }
  // Weekend flags are a calendar fact of the day numbers (R2 computes them from
  // the same local date), so they can be verified without any date library.
  for (let index = 0; index < row.slotDays.length; index += 1) {
    const expected = weekendOfDayNumber(row.slotDays[index]!);
    if (row.slotWeekends[index] !== expected) {
      throw rowError(
        rowId,
        `slotWeekends[${index}] ${String(row.slotWeekends[index])} contradicts day ${row.slotDays[index]}`,
      );
    }
  }
  if (row.destination) {
    if (row.destId < 0 || dict.destinations[row.destId] !== row.destination) {
      throw rowError(rowId, `destId ${row.destId} does not resolve to destination "${row.destination}"`);
    }
  }
  const catLabel = row.catId >= 0 ? dict.categories[row.catId] ?? '' : '';
  if (row.catId >= 0 && !catLabel) throw rowError(rowId, `catId ${row.catId} has an empty category name`);
  requireToken(dict, rowId, 'catTokens', catLabel, row.catTokens);
  const subLabels = row.subIds.map((id) => dict.subcategories[id] ?? '');
  for (const label of subLabels) {
    if (!label) throw rowError(rowId, 'subIds refers to an empty subcategory');
    if (label === catLabel) throw rowError(rowId, `subIds repeats the category "${label}"`);
  }
  for (const label of subLabels.slice(0, 3)) {
    requireToken(dict, rowId, 'catTokens', label, row.catTokens);
  }
  // Upper bound: `catTokens` is built from the row's own labels plus at most four
  // taxonomy strings the card carries (category, category slug/title, subcategory
  // slug). A token outside both sets makes the row match a category it is not in.
  const allowed = labelTokenIds(dict, catLabel, subLabels);
  const extraIds = new Set<number>();
  for (const id of row.catTokens) {
    if (!allowed.has(id)) extraIds.add(id);
  }
  if (extraIds.size > MAX_FACET_CATEGORY_TOKENS) {
    throw rowError(rowId, `catTokens carries ${extraIds.size} token(s) that none of its labels resolves to`);
  }
  for (const id of row.landingRawIds) {
    const slug = dict.landingSlugs[id] ?? '';
    if (!slug) throw rowError(rowId, 'landingRawIds refers to an empty landing slug');
    const lower = slug.trim().toLowerCase();
    if (lower && hasOwn(dict.landingLc, lower) && !row.landingLcIds.includes(dict.landingLc[lower]!)) {
      throw rowError(rowId, `landingLcIds is missing the lowercased slug "${slug}"`);
    }
  }
}

/**
 * City rows: the precomputed keys must agree with the list card the row ships.
 * The card is what the response shows, so a mismatch means the index (or the
 * card) was altered after publication - fail over to R2 instead of serving it.
 */
function validateCityRowSemantics(row: LiteEventRow, dict: LiteEventsDict, rowId: string): void {
  const item = row.item;
  if (item.id !== row.id) throw rowError(rowId, `list card id "${String(item.id)}" does not match the row`);
  if (item.title !== row.title) throw rowError(rowId, 'list card title does not match the row');
  if (item.startsAt !== row.startsAt) throw rowError(rowId, 'list card startsAt does not match the row');
  if (item.destination !== row.destination) throw rowError(rowId, 'list card destination does not match the row');

  // The timezone the request buckets days and hours with must be the zone the
  // card's city belongs to (R2 resolves the same way when it renders the card).
  // Checked before the derived-hour invariants so a swapped zone is reported as a
  // timezone problem instead of as a wrong hour.
  if (item.timeZone != null && dict.timeZones[row.tzId] !== item.timeZone) {
    throw rowError(rowId, `tzId ${row.tzId} does not resolve to "${String(item.timeZone)}"`);
  }
  const cityZone = item.timeZone ?? resolveCityTimeZone(item.city, item.destination);
  if (dict.timeZones[row.tzId] !== cityZone) {
    throw rowError(
      rowId,
      `tzId ${row.tzId} resolves to "${dict.timeZones[row.tzId]}", but the card city resolves to "${cityZone}"`,
    );
  }

  const destKey = item.destination || item.city || '';
  if (destKey) {
    if (row.destId < 0 || dict.destinations[row.destId] !== destKey) {
      throw rowError(rowId, `destId ${row.destId} does not resolve to "${destKey}"`);
    }
  } else if (row.destId !== -1) {
    throw rowError(rowId, `destId ${row.destId} is set for a row with no destination`);
  }

  const catTitle = item.catalogSubcategory?.title || '';
  if (catTitle) {
    if (row.catId < 0 || dict.categories[row.catId] !== catTitle) {
      throw rowError(rowId, `catId ${row.catId} does not resolve to "${catTitle}"`);
    }
  } else if (row.catId !== -1) {
    throw rowError(rowId, `catId ${row.catId} is set for a row without a subcategory`);
  }

  const ageMatch = String(item.ageLimit ?? '').match(/\d+/);
  const ageExpected = ageMatch ? Number(ageMatch[0]) : -1;
  if (row.ageN !== ageExpected) {
    throw rowError(rowId, `ageN ${row.ageN} does not match ageLimit "${String(item.ageLimit ?? '')}"`);
  }

  const lists = item.catalogLists || [];
  if (lists.length !== row.listIds.length) {
    throw rowError(rowId, 'listIds does not match the card catalog lists');
  }
  lists.forEach((entry, index) => {
    const ref = dict.lists[row.listIds[index] ?? -1];
    if (!ref || ref.key !== entry.key || ref.title !== entry.title) {
      throw rowError(rowId, `listIds[${index}] does not resolve to "${entry.key}"/"${entry.title}"`);
    }
  });

  const slugs = (row.landingSlugs || []).map((slug) => String(slug ?? ''));
  const rawExpected = slugs.filter((slug) => slug !== '');
  if (rawExpected.length !== row.landingRawIds.length) {
    throw rowError(rowId, 'landingRawIds does not match the row landing slugs');
  }
  rawExpected.forEach((slug, index) => {
    if (dict.landingSlugs[row.landingRawIds[index] ?? -1] !== slug) {
      throw rowError(rowId, `landingRawIds[${index}] does not resolve to "${slug}"`);
    }
  });
  const lcExpected = slugs.map((slug) => slug.trim().toLowerCase()).filter(Boolean);
  if (lcExpected.length !== row.landingLcIds.length) {
    throw rowError(rowId, 'landingLcIds does not match the row landing slugs');
  }
  lcExpected.forEach((lower, index) => {
    if (dict.landingLc[lower] !== row.landingLcIds[index]) {
      throw rowError(rowId, `landingLcIds[${index}] does not resolve to "${lower}"`);
    }
  });

  for (const value of [
    item.category,
    item.catalogCategory?.slug,
    item.catalogCategory?.title,
    item.catalogSubcategory?.slug,
    item.catalogSubcategory?.title,
  ]) {
    if (value) requireToken(dict, rowId, 'catTokens', value, row.catTokens);
  }
  // Exact set: the card ships every label the category tokens were built from, so
  // a city row may not carry a category token that none of them resolves to.
  const allowed = labelTokenIds(dict, catTitle, subLabels(row.subIds, dict));
  for (const value of [
    item.category,
    item.catalogCategory?.slug,
    item.catalogCategory?.title,
    item.catalogSubcategory?.slug,
    item.catalogSubcategory?.title,
  ]) {
    if (value && hasOwn(dict.tokens, value)) allowed.add(dict.tokens[value]!);
  }
  for (const id of row.catTokens) {
    if (!allowed.has(id)) throw rowError(rowId, `catTokens carries token ${id}, which no row label resolves to`);
  }
  for (const value of [...(item.tags || []), ...lists.flatMap((entry) => [entry.key, entry.title])]) {
    if (value) requireToken(dict, rowId, 'tagTokens', value, row.tagTokens);
  }
  // Card-internal time of day: R2 renders `timeBucket` and `timeLabel` from the
  // card's own primary instant, so those two must agree with each other. The
  // card is *not* compared with `row.evening` - see the filter-start invariant in
  // `validateCommonRowSemantics`: hydration can move the primary slot.
  if (!TIME_BUCKETS.has(item.timeBucket)) {
    throw rowError(rowId, `list card timeBucket "${item.timeBucket}" is not a known bucket`);
  }
  if (!row.openDate) {
    // `timeLabel` is R2's rendering of the same instant in the same zone: when it
    // is an HH:MM clock (always, on snapshot sessions) its evening-ness must
    // match the card bucket - evening is the only bucket the query surface reads.
    const labelBucket = bucketOfTimeLabel(item.timeLabel);
    if (labelBucket !== null && isEveningBucket(labelBucket) !== isEveningBucket(item.timeBucket)) {
      throw rowError(
        rowId,
        `list card timeLabel "${item.timeLabel}" contradicts its timeBucket "${item.timeBucket}"`,
      );
    }
  }
  const expectsOpenDate =
    String(row.kind ?? '').toUpperCase() === 'OPEN_DATE' ||
    String(row.sourceStatus ?? '').toLowerCase() === 'open_date';
  if (row.openDate !== expectsOpenDate) {
    throw rowError(rowId, `openDate ${row.openDate} contradicts kind "${String(row.kind ?? '')}"`);
  }
  // The price the request filters on is the price the card shows.
  if ((row.priceFrom ?? null) !== (item.priceFrom ?? null)) {
    throw rowError(rowId, `priceFrom ${String(row.priceFrom)} does not match the card price ${String(item.priceFrom)}`);
  }
}

function subLabels(ids: number[], dict: LiteEventsDict): string[] {
  return ids.map((id) => dict.subcategories[id] ?? '');
}

/**
 * Every numeric key of a row must stay inside the dictionary id spaces. Checked
 * once per parsed document (the rows array is cached by the store), so the cost
 * is paid on generation adoption, not per request.
 */
export function validateLiteFilterRows(
  rows: unknown,
  dict: LiteEventsDict,
  kind: 'city' | 'facets',
): void {
  if (!Array.isArray(rows)) throw dictError(`${kind} rows must be an array`);
  const bounds = validateLiteEventsDict(dict);
  let seen = validatedRows.get(rows);
  if (seen?.has(dict)) return;
  rows.forEach((raw, index) => {
    const row = raw as Partial<LiteFilterFields> | null;
    const rowId = String((row as { id?: unknown } | null)?.id ?? `${kind[0]}${index}`);
    if (!row || typeof row !== 'object') throw dictError(`${kind} row ${rowId} is not an object`);
    if (
      typeof row.destId !== 'number' || !Number.isSafeInteger(row.destId) ||
      row.destId < -1 || row.destId >= dict.destinations.length
    ) {
      throw dictError(`row ${rowId} destId ${String(row.destId)} is outside the dictionary`);
    }
    if (
      typeof row.catId !== 'number' || !Number.isSafeInteger(row.catId) ||
      row.catId < -1 || row.catId >= dict.categories.length
    ) {
      throw dictError(`row ${rowId} catId ${String(row.catId)} is outside the dictionary`);
    }
    if (
      typeof row.tzId !== 'number' || !Number.isSafeInteger(row.tzId) ||
      row.tzId < 0 || row.tzId >= dict.timeZones.length
    ) {
      throw dictError(`row ${rowId} tzId ${String(row.tzId)} is outside the dictionary`);
    }
    if (typeof row.ageN !== 'number' || !Number.isSafeInteger(row.ageN) || row.ageN < -1) {
      throw dictError(`row ${rowId} ageN ${String(row.ageN)} is invalid`);
    }
    if (typeof row.filterStartsAt !== 'string') {
      throw dictError(`row ${rowId} filterStartsAt must be a string`);
    }
    if (
      typeof row.startHour !== 'number' ||
      !Number.isSafeInteger(row.startHour) ||
      row.startHour < -1 ||
      row.startHour > 24
    ) {
      throw dictError(`row ${rowId} startHour ${String(row.startHour)} is invalid`);
    }
    if (row.priceFrom != null && (typeof row.priceFrom !== 'number' || !Number.isFinite(row.priceFrom))) {
      throw dictError(`row ${rowId} priceFrom is not a finite number`);
    }
    for (const flag of ['hasValidCandidate', 'evening', 'openDate', 'hpCombo'] as const) {
      if (typeof row[flag] !== 'boolean') throw dictError(`row ${rowId} ${flag} must be a boolean`);
    }
    assertIdList(row.subIds, dict.subcategories.length - 1, 'subIds', rowId);
    assertIdList(row.listIds, dict.lists.length - 1, 'listIds', rowId);
    assertIdList(row.landingRawIds, dict.landingSlugs.length - 1, 'landingRawIds', rowId);
    assertIdList(row.landingLcIds, bounds.maxLandingLc, 'landingLcIds', rowId);
    assertIdList(row.catTokens, bounds.maxToken, 'catTokens', rowId);
    assertIdList(row.tagTokens, bounds.maxToken, 'tagTokens', rowId);
    if (
      !Array.isArray(row.slotDays) ||
      !Array.isArray(row.slotWeekends) ||
      row.slotDays.length !== row.slotWeekends.length
    ) {
      throw dictError(`row ${rowId} slot day and weekend lists must align`);
    }
    for (const day of row.slotDays) {
      if (typeof day !== 'number' || !Number.isInteger(day)) throw dictError(`row ${rowId} has a non-integer slot day`);
    }
    for (const weekend of row.slotWeekends) {
      if (weekend !== 0 && weekend !== 1) throw dictError(`row ${rowId} has an invalid slot weekend flag`);
    }
    if (kind === 'city') {
      const city = row as Partial<LiteEventRow>;
      if (typeof city.id !== 'string' || typeof city.title !== 'string' || typeof city.startsAt !== 'string') {
        throw dictError(`city row ${rowId} is missing its identity fields`);
      }
      if (!city.item || typeof city.item !== 'object') throw dictError(`city row ${rowId} has no list card`);
      // The card-validated checks come first: a swapped timezone must be reported
      // as a timezone problem, not as a wrong hour derived from it.
      validateCityRowSemantics(city as LiteEventRow, dict, rowId);
      validateCommonRowSemantics(row as LiteFilterFields, dict, rowId);
      return;
    }
    validateCommonRowSemantics(row as LiteFilterFields, dict, rowId);
  });
  if (!seen) {
    seen = new WeakSet<object>();
    validatedRows.set(rows, seen);
  }
  seen.add(dict);
}

/**
 * Tie the facet index to the card-validated city rows: the same session yields
 * the same filter fields in both documents, so every row of the served city
 * document must exist in the facet rows. A facet row that was edited (an extra
 * token, a different price) no longer matches its city row and the generation
 * falls over to R2. Cached per (city rows, facet rows, dictionary).
 */
const crossValidated = new WeakMap<object, WeakMap<object, WeakSet<object>>>();
const facetFingerprintCountsCache = new WeakMap<object, { dict: object; counts: Map<string, number> }>();

function facetFingerprintCounts(facetRows: unknown[], dict: LiteEventsDict): Map<string, number> {
  const cached = facetFingerprintCountsCache.get(facetRows);
  if (cached && cached.dict === dict) return cached.counts;
  const counts = new Map<string, number>();
  for (const row of facetRows) {
    const fingerprint = liteEventIndexFieldsFingerprint(row as LiteFilterFields);
    counts.set(fingerprint, (counts.get(fingerprint) ?? 0) + 1);
  }
  facetFingerprintCountsCache.set(facetRows, { dict, counts });
  return counts;
}

export function validateFacetRowsAgainstCityRows(
  cityRows: unknown,
  facetRows: unknown,
  dict: LiteEventsDict,
): void {
  if (!Array.isArray(cityRows) || !Array.isArray(facetRows)) {
    throw rowError('cross', 'city and facet rows must be arrays');
  }
  let byFacets = crossValidated.get(cityRows);
  if (byFacets?.get(facetRows)?.has(dict)) return;
  const facetCounts = facetFingerprintCounts(facetRows, dict);
  const cityCounts = new Map<string, number>();
  for (const row of cityRows) {
    const fingerprint = liteEventIndexFieldsFingerprint(row as LiteFilterFields);
    cityCounts.set(fingerprint, (cityCounts.get(fingerprint) ?? 0) + 1);
  }
  for (const [fingerprint, count] of cityCounts) {
    const available = facetCounts.get(fingerprint) ?? 0;
    if (available === 0) {
      const row = cityRows.find(
        (entry) => liteEventIndexFieldsFingerprint(entry as LiteFilterFields) === fingerprint,
      ) as { id?: unknown } | undefined;
      throw rowError(String(row?.id ?? '?'), 'city row is missing from the generation facet index');
    }
    if (available < count) {
      throw rowError('cross', `facet index carries ${available} of ${count} identical city rows`);
    }
  }
  if (!byFacets) {
    byFacets = new WeakMap<object, WeakSet<object>>();
    crossValidated.set(cityRows, byFacets);
  }
  let seenDict = byFacets.get(facetRows);
  if (!seenDict) {
    seenDict = new WeakSet<object>();
    byFacets.set(facetRows, seenDict);
  }
  seenDict.add(dict);
}

export type LiteRowPredicate = (row: LiteFilterFields) => boolean;

/**
 * Stable identity of a row's filter fields (the values a request compares).
 * Used to tie facet-index rows to the card-validated city rows: the same session
 * produces the same fields in both documents.
 */
export function liteEventIndexFieldsFingerprint(row: LiteFilterFields): string {
  return JSON.stringify([
    row.destId,
    row.catId,
    row.subIds,
    row.listIds,
    row.landingRawIds,
    row.landingLcIds,
    row.catTokens,
    row.tagTokens,
    row.ageN,
    row.tzId,
    row.filterStartsAt,
    row.slotDays,
    row.slotWeekends,
    row.hasValidCandidate,
    row.evening,
    row.startHour,
    row.openDate,
    row.hpCombo,
    row.destination,
    row.priceFrom ?? null,
  ]);
}

export interface LiteQueryPredicates {
  /** Every predicate of the query (the paged list itself). */
  filter: LiteRowPredicate;
  /** Same filters with the category dimension ignored (categories/subcategories/lists facets). */
  ignoreCategory: LiteRowPredicate;
  /** Same filters with `landing`/`excludeLanding` ignored (landings facet). */
  ignoreLanding: LiteRowPredicate;
  /** Same filters with the price filter ignored (price steps). */
  ignorePrice: LiteRowPredicate;
}

function hasOwn(map: Record<string, number>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(map, key);
}

/**
 * Compile the supported Lite query surface into allocation-free row predicates.
 *
 * Mirrors `matchesCatalogQuery` for the frozen Lite surface (no ids / q / from /
 * to; the city filter is satisfied by construction because rows come from the
 * requested city document) and returns one predicate per facet dimension that
 * ignores exactly the dimension R2 ignores for that facet.
 */
export function compileLiteQuery(
  query: PublicCatalogQuery,
  dict: LiteEventsDict,
  now: number = Date.now(),
): LiteQueryPredicates {
  const todayDays = liteTodayDays(dict, now);
  const destination = query.destination && query.destination !== 'all' ? query.destination : null;

  const rawCategory = query.category && query.category !== 'all' ? query.category : null;
  let categoryCheck: LiteRowPredicate | null = null;
  if (rawCategory !== null) {
    if (hasOwn(dict.tokens, rawCategory)) {
      const id = dict.tokens[rawCategory]!;
      categoryCheck = (row) => row.catTokens.includes(id);
    } else {
      categoryCheck = () => false;
    }
  }

  const rawTag = query.tag && query.tag !== 'all' ? query.tag : null;
  let tagCheck: LiteRowPredicate | null = null;
  if (rawTag !== null) {
    if (hasOwn(dict.tokens, rawTag)) {
      const id = dict.tokens[rawTag]!;
      tagCheck = (row) => row.tagTokens.includes(id);
    } else {
      tagCheck = () => false;
    }
  }

  const rawLanding = query.landing && query.landing !== 'all' ? query.landing : null;
  let landingCheck: LiteRowPredicate | null = null;
  if (rawLanding !== null) {
    if (hasOwn(dict.landingRaw, rawLanding)) {
      const id = dict.landingRaw[rawLanding]!;
      landingCheck = (row) => row.landingRawIds.includes(id);
    } else {
      landingCheck = () => false;
    }
  }
  const excludedLandingIds: number[] = [];
  for (const raw of query.excludeLanding ?? []) {
    const key = String(raw ?? '').trim().toLowerCase();
    if (!key || !hasOwn(dict.landingLc, key)) continue;
    excludedLandingIds.push(dict.landingLc[key]!);
  }
  const excludeCheck: LiteRowPredicate | null = excludedLandingIds.length
    ? (row) => {
        for (const id of excludedLandingIds) {
          if (row.landingLcIds.includes(id)) return false;
        }
        return true;
      }
    : null;

  const dateFilter = query.date && query.date !== 'all' ? query.date : null;
  let dateCheck: LiteRowPredicate | null = null;
  if (dateFilter !== null) {
    const isWeekendPreset = dateFilter === 'weekend';
    const isToday = dateFilter === 'today';
    const isTomorrow = dateFilter === 'tomorrow';
    const isEvening = dateFilter === 'evening';
    dateCheck = (row) => {
      if (row.openDate) return isToday || isTomorrow || isWeekendPreset;
      if (isEvening) return row.hasValidCandidate && row.evening;
      if (isToday) {
        const today = todayDays[row.tzId]!;
        for (let index = 0; index < row.slotDays.length; index += 1) if (row.slotDays[index] === today) return true;
        return false;
      }
      if (isTomorrow) {
        const tomorrow = todayDays[row.tzId]! + 1;
        for (let index = 0; index < row.slotDays.length; index += 1) if (row.slotDays[index] === tomorrow) return true;
        return false;
      }
      if (isWeekendPreset) {
        for (let index = 0; index < row.slotWeekends.length; index += 1) if (row.slotWeekends[index] === 1) return true;
        return false;
      }
      // Unknown preset value: R2 matches any row with a parseable candidate.
      return row.hasValidCandidate;
    };
  }

  const minPrice = query.minPrice;
  const maxPrice = query.maxPrice ?? query.priceMax;
  const wantsFree = minPrice === 0 && maxPrice === 0;
  const minPositive = minPrice != null && minPrice > 0 ? Number(minPrice) : null;
  const maxPositive = maxPrice != null && maxPrice > 0 ? Number(maxPrice) : null;
  const priceChecks: LiteRowPredicate[] = [];
  if (wantsFree) {
    priceChecks.push((row) => row.priceFrom == null || (Number.isFinite(row.priceFrom) && row.priceFrom <= 0));
  } else {
    if (minPositive !== null) {
      priceChecks.push((row) => row.priceFrom != null && Number.isFinite(row.priceFrom) && row.priceFrom >= minPositive);
    }
    if (maxPositive !== null) {
      priceChecks.push((row) => row.priceFrom != null && Number.isFinite(row.priceFrom) && row.priceFrom <= maxPositive);
    }
  }

  const ageMax = query.ageMax != null && query.ageMax >= 0 ? Number(query.ageMax) : null;
  const ageCheck: LiteRowPredicate | null = ageMax !== null ? (row) => row.ageN < 0 || row.ageN <= ageMax : null;

  const compose = (skip: { category?: boolean; landing?: boolean; price?: boolean }): LiteRowPredicate => {
    const checks: LiteRowPredicate[] = [];
    if (destination !== null) checks.push((row) => row.destination === destination);
    if (categoryCheck && !skip.category) checks.push(categoryCheck);
    if (tagCheck) checks.push(tagCheck);
    if (!skip.landing) {
      if (landingCheck) checks.push(landingCheck);
      if (excludeCheck) checks.push(excludeCheck);
    }
    if (dateCheck) checks.push(dateCheck);
    if (!skip.price) checks.push(...priceChecks);
    if (ageCheck) checks.push(ageCheck);
    if (checks.length === 0) return () => true;
    if (checks.length === 1) return checks[0]!;
    return (row) => {
      for (let index = 0; index < checks.length; index += 1) {
        if (!checks[index]!(row)) return false;
      }
      return true;
    };
  };

  return {
    filter: compose({}),
    ignoreCategory: compose({ category: true }),
    ignoreLanding: compose({ landing: true }),
    ignorePrice: compose({ price: true }),
  };
}


