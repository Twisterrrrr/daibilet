import type { PublicEventPageDto } from '@daibilet/contracts/public';

import { formatNumber } from '@/lib/format';
import {
  cleanDisplayText,
  formatEventDescriptionHtml,
  isDescriptionSectionHeading,
  parseEventDescriptionBlocks,
  sanitizeEventHtml,
  splitDescriptionParagraphs,
} from './event-description-format';

export {
  cleanDisplayText,
  formatEventDescriptionHtml,
  isDescriptionSectionHeading,
  parseEventDescriptionBlocks,
  sanitizeEventHtml,
  splitDescriptionParagraphs,
};

type EventTicketPriceInput = Pick<PublicEventPageDto, 'event' | 'stats' | 'sessions' | 'offers' | 'ticketPrices' | 'purchaseOptions'>;
type EventTicketCategoryInput = Pick<PublicEventPageDto, 'event' | 'offers' | 'ticketPrices'>;

const MIN_DISPLAY_PRICE_RUB = 100;

/**
 * True when the event category is already visible in the breadcrumb trail
 * ("Концерты" crumb vs category "Концерты"), so the hero must not repeat it.
 * Owner 2026-10-11: hero duplicated the type right under the breadcrumbs.
 */
export function isCategoryDuplicatedInBreadcrumbs(
  category: string | null | undefined,
  crumbs: Array<{ name: string }> | null | undefined,
): boolean {
  const cat = cleanDisplayText(String(category || '')).toLocaleLowerCase('ru');
  if (!cat) return false;
  const words = cat.split(/\s+/).filter((w) => w.length >= 4);
  for (const crumb of crumbs || []) {
    const name = cleanDisplayText(String(crumb?.name || '')).toLocaleLowerCase('ru');
    if (!name) continue;
    if (name === cat) return true;
    if (name.includes(cat) || cat.includes(name)) return true;
    if (words.length && words.every((w) => name.includes(w))) return true;
  }
  return false;
}

export const FLEXIBLE_SCHEDULE_LABEL = 'Билеты с открытой датой';

export function isFlexibleScheduleSession(session: {
  startsAt?: string | null;
  dateLabel?: string | null;
  timeLabel?: string | null;
  sourceStatus?: string | null;
  kind?: string | null;
}): boolean {
  const kind = String(session.kind || '').toUpperCase();
  if (kind === 'OPEN_DATE') return true;
  const sourceStatus = String(session.sourceStatus || '').toLowerCase();
  if (sourceStatus === 'widget' || sourceStatus === 'open_date') return true;
  const label = `${session.dateLabel || ''} ${session.timeLabel || ''}`.toLowerCase();
  if (label.includes('открыт')) return true;
  if (label.includes('виджет') || label.includes('выберите время') || label.includes('при покупке')) return true;
  if (!session.startsAt) return true;
  return false;
}

export function formatVacantSeats(count: number): string {
  const mod10 = Math.abs(count) % 10;
  const mod100 = Math.abs(count) % 100;
  let word = 'мест';
  if (mod100 < 11 || mod100 > 19) {
    if (mod10 === 1) word = 'место';
    else if (mod10 >= 2 && mod10 <= 4) word = 'места';
  }
  return `${count} ${word}`;
}

export function formatAgeLimit(value?: string | null): string | null {
  const text = String(value || '').trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) return `${text}+`;
  return text;
}

export function formatPriceRub(value?: number | null): string | null {
  if (!value || value <= 0) return null;
  return `${formatNumber(Math.round(value))} ₽`;
}

export type TicketPriceRange = {
  min: number;
  max: number;
};

function knownPrice(value?: number | null): value is number {
  return typeof value === 'number' && value >= MIN_DISPLAY_PRICE_RUB;
}

function rangeFromExactPrices(values: number[]): TicketPriceRange | null {
  if (!values.length) return null;
  return { min: Math.min(...values), max: Math.max(...values) };
}

export function getTicketPriceRange(payload: EventTicketPriceInput): TicketPriceRange | null {
  const exactValues: number[] = [];

  if (Array.isArray(payload.ticketPrices) && payload.ticketPrices.length) {
    for (const item of payload.ticketPrices) {
      if (knownPrice(item.priceRub)) exactValues.push(item.priceRub);
    }
  }

  // `ticketPrices` are the canonical, exact categories on the event page.
  // They take precedence over summary `priceFrom` fields.
  const ticketPriceRange = rangeFromExactPrices(exactValues);
  if (ticketPriceRange) return ticketPriceRange;

  for (const offer of payload.offers ?? []) {
    if (offer.active !== false && knownPrice(offer.priceRub)) {
      exactValues.push(offer.priceRub);
    }
  }
  const offerPriceRange = rangeFromExactPrices(exactValues);
  if (offerPriceRange) return offerPriceRange;

  const sessionPrices: number[] = [];
  for (const session of payload.sessions ?? []) {
    if (knownPrice(session.priceFrom)) sessionPrices.push(session.priceFrom);
  }
  const sessionPriceRange = rangeFromExactPrices(sessionPrices);
  if (sessionPriceRange) return sessionPriceRange;

  const fallbackPrices: number[] = [];
  for (const option of payload.purchaseOptions ?? []) {
    if (knownPrice(option.priceFrom)) fallbackPrices.push(option.priceFrom);
  }
  if (knownPrice(payload.stats.priceFrom)) fallbackPrices.push(payload.stats.priceFrom);
  if (knownPrice(payload.event.priceFrom)) fallbackPrices.push(payload.event.priceFrom);

  return rangeFromExactPrices(fallbackPrices);
}

export function formatBuyCardPrice(range: TicketPriceRange): string {
  const min = Math.round(range.min);
  const max = Math.round(range.max);
  if (min === max) return `${formatNumber(min)} ₽`;
  return `${formatNumber(min)} - ${formatNumber(max)} ₽`;
}

/** Secondary line under the buy-card price when categories are not listed yet. */
export function formatBuyCardPriceHint(range: TicketPriceRange): string | null {
  const min = Math.round(range.min);
  const max = Math.round(range.max);
  if (min === max) return null;
  return 'Вилка по категориям билетов';
}

/** Hero CTA intentionally advertises only the minimum available price. */
export function formatHeroBuyButtonPrice(range: TicketPriceRange): string {
  return `от ${formatNumber(Math.round(range.min))} ₽`;
}

/** Highest valid oldPrice above the current min - for strikethrough when discount exists. */
export function getTicketOldPrice(payload: EventTicketPriceInput, range?: TicketPriceRange | null): number | null {
  const min = range?.min ?? getTicketPriceRange(payload)?.min;
  if (min == null) return null;
  let best: number | null = null;
  for (const item of payload.ticketPrices ?? []) {
    const old = item.oldPriceRub;
    if (typeof old === 'number' && old > min && old >= MIN_DISPLAY_PRICE_RUB) {
      best = best == null ? old : Math.max(best, old);
    }
  }
  return best;
}

export function isOpenDateEvent(payload: PublicEventPageDto): boolean {
  const eventType = String(payload.event.eventType || '').toLowerCase();
  if (eventType === 'open_date') return true;
  const sessions = payload.sessions ?? [];
  if (!sessions.length) return false;
  return sessions.every((session) => isFlexibleScheduleSession(session));
}

export type TicketCategoryRow = {
  key: string;
  name: string;
  description: string | null;
  minPrice: number;
  maxPrice: number;
};

type RawTicketPrice = {
  title: string;
  description: string | null;
  priceRub: number;
  sortOrder: number | null;
};

function isWeekdaySchedulePart(value: string): boolean {
  const text = value.trim();
  if (!text) return false;
  if (/^(?:ПН|ВТ|СР|ЧТ|ПТ|СБ|ВС)$/iu.test(text)) return true;
  if (/^(?:ПН|ВТ|СР|ЧТ|ПТ|СБ|ВС)(?:\s*[,—–\-]\s*(?:ПН|ВТ|СР|ЧТ|ПТ|СБ|ВС))+$/iu.test(text)) return true;
  if (/^ПТ\s*,?\s*СБ\s*[—–\-]\s*ВС$/iu.test(text)) return true;
  return false;
}

function splitTitlePartsWithoutWeekdays(title: string): string[] {
  const parts = title.split(',').map((part) => part.trim()).filter(Boolean);

  while (parts.length > 1) {
    const last = parts[parts.length - 1];
    if (isWeekdaySchedulePart(last)) {
      parts.pop();
      continue;
    }
    break;
  }

  return parts;
}

function isGenericTicketDescription(value?: string | null): boolean {
  const text = cleanDisplayText(value).toLowerCase();
  if (!text) return true;
  if (text.includes('покупка открывается в виджете')) return true;
  if (text.includes('уточняется в виджете')) return true;
  if (text.includes('минимальная доступная цена')) return true;
  return false;
}

function isTransportBoilerplate(value?: string | null): boolean {
  const text = cleanDisplayText(value);
  if (!text) return false;
  return /перевозка\s+пас[-.\s]?в/i.test(text) && /\bТС\s*\d+/i.test(text);
}

/** Убирает юридический хвост TC и расписание по дням недели, оставляет только имя категории. */
/** Leading boilerplate in provider offer titles that is obvious from context. */
const TICKET_LABEL_PREFIXES: RegExp[] = [
  /^стоимостьь\s+одного\s+билета\s*/iu,
  /^стоимость\s+одного\s+билета\s*/iu,
  /^стоимостьь\s+билета\s*/iu,
  /^стоимость\s+билета\s*/iu,
  /^цена\s+одного\s+билета\s*/iu,
  /^цена\s+билета\s*/iu,
  /^стоимостьь\s*/iu,
];

/** Capitalize the first Cyrillic/Latin letter of a label. */
function capitalizeFirstLetter(value: string): string {
  const text = String(value || '').trim();
  if (!text) return text;
  return text.charAt(0).toLocaleUpperCase('ru') + text.slice(1);
}

export function normalizeTicketCategoryLabel(raw?: string | null): string {
  let text = cleanDisplayText(raw);
  if (!text) return 'Билет';

  // "Стоимостьь" and friends are provider typos.
  text = text.replace(/стоимостьь/giu, 'Стоимость');

  for (const prefix of TICKET_LABEL_PREFIXES) {
    const stripped = text.replace(prefix, '');
    if (stripped !== text && stripped.trim()) {
      text = stripped.trim();
      break;
    }
  }

  const dashSplit = text.split(/\s[-–—]\s/);
  if (dashSplit.length > 1) {
    const head = dashSplit[0]?.trim() || '';
    const tail = dashSplit.slice(1).join(' - ').trim();
    if (head && (!tail || isTransportBoilerplate(tail))) return capitalizeFirstLetter(head);
  }

  text = text
    .replace(/\s*[-–—]?\s*перевозка\s+пас[-.\s]?в\s+.+?\s+ТС\s*\d+\s*$/iu, '')
    .trim();

  const parts = splitTitlePartsWithoutWeekdays(text);
  if (parts[0]?.trim()) return capitalizeFirstLetter(parts[0].trim());

  return capitalizeFirstLetter(text) || 'Билет';
}

function isRedundantCategoryDescription(name: string, description: string | null): boolean {
  if (!description) return true;
  const nameNorm = name.toLowerCase().trim();
  const descNorm = description.toLowerCase().trim();
  if (!descNorm || descNorm === nameNorm) return true;
  if (descNorm.startsWith(`${nameNorm},`)) return true;
  return false;
}

function pickBetterCategoryDescription(
  name: string,
  current: string | null,
  candidate: string | null,
): string | null {
  const options = [current, candidate].filter(
    (value): value is string => Boolean(value) && !isRedundantCategoryDescription(name, value),
  );
  if (!options.length) return null;
  return options.sort((left, right) => right.length - left.length)[0];
}

function parseTicketCategory(item: { title: string; description?: string | null; priceRub: number }) {
  const parts = splitTitlePartsWithoutWeekdays(cleanDisplayText(item.title) || '');
  const name = parts[0]?.trim() || normalizeTicketCategoryLabel(item.title);
  let parsedDescription = parts.length > 1 ? parts.slice(1).join(', ').trim() : null;
  if (parsedDescription && (isTransportBoilerplate(parsedDescription) || isGenericTicketDescription(parsedDescription))) {
    parsedDescription = null;
  }

  const apiDescription = cleanDisplayText(item.description);
  let description =
    parsedDescription || (apiDescription && !isGenericTicketDescription(apiDescription) ? apiDescription : null);
  if (description && isTransportBoilerplate(description)) description = null;
  if (isRedundantCategoryDescription(name, description)) description = null;

  return { name, description };
}

function collectRawTicketPrices(payload: EventTicketCategoryInput): RawTicketPrice[] {
  if (Array.isArray(payload.ticketPrices) && payload.ticketPrices.length) {
    return payload.ticketPrices
      .filter((price) => typeof price.priceRub === 'number' && price.priceRub >= MIN_DISPLAY_PRICE_RUB)
      .map((price) => ({
        title: cleanDisplayText(price.title) || 'Билет',
        description: cleanDisplayText(price.description) || null,
        priceRub: price.priceRub,
        sortOrder: price.sortOrder ?? null,
      }));
  }

  const eventTitleKey = cleanDisplayText(payload.event.title).toLowerCase().replace(/\s+/g, ' ');
  return (payload.offers ?? [])
    .filter((offer) => offer.active !== false && typeof offer.priceRub === 'number' && offer.priceRub >= MIN_DISPLAY_PRICE_RUB)
    .map((offer, index) => {
      const rawTitle = cleanDisplayText(offer.title) || '';
      const titleKey = rawTitle.toLowerCase().replace(/\s+/g, ' ');
      const title =
        !titleKey || titleKey === eventTitleKey || titleKey === 'widget' || titleKey.includes('ticketscloud widget')
          ? 'Билет'
          : rawTitle;
      return { title, description: null, priceRub: offer.priceRub as number, sortOrder: index };
    })
    .sort((a, b) => (a.sortOrder ?? 9999) - (b.sortOrder ?? 9999));
}

/**
 * Group key must keep TEP package variants distinct.
 * Titles like "Взрослый, в одну сторону…" / "Взрослый, с ланчем…" share the same
 * first comma segment; collapsing on name alone hid those tariffs on the buy card.
 * Weekday-only suffixes are already stripped in parseTicketCategory, so genuine
 * "Взрослый, ПН—ЧТ" vs "Взрослый, ПТ—ВС" still merge into one row with a price fork.
 */
function ticketCategoryGroupKey(name: string, description: string | null): string {
  return `${name}|${description || ''}`.toLowerCase().replace(/\s+/g, ' ');
}

export function buildGroupedTicketCategories(payload: EventTicketCategoryInput): TicketCategoryRow[] {
  const order: string[] = [];
  const groupSortOrder = new Map<string, number>();
  const groups = new Map<string, TicketCategoryRow>();

  for (const item of collectRawTicketPrices(payload)) {
    const { name, description } = parseTicketCategory(item);
    const key = ticketCategoryGroupKey(name, description);
    const itemOrder = item.sortOrder ?? 9999;
    const existing = groups.get(key);
    if (!existing) {
      order.push(key);
      groups.set(key, { key, name, description, minPrice: item.priceRub, maxPrice: item.priceRub });
      groupSortOrder.set(key, itemOrder);
      continue;
    }
    existing.minPrice = Math.min(existing.minPrice, item.priceRub);
    existing.maxPrice = Math.max(existing.maxPrice, item.priceRub);
    existing.description = pickBetterCategoryDescription(name, existing.description, description);
    groupSortOrder.set(key, Math.min(groupSortOrder.get(key) ?? 9999, itemOrder));
  }

  return order
    .map((key) => groups.get(key)!)
    .sort((a, b) => (groupSortOrder.get(a.key) ?? 9999) - (groupSortOrder.get(b.key) ?? 9999));
}

/** Consolidate long numbered venue category lists into price tiers without dropping labels. */
export function compactSectorTicketCategories(rows: TicketCategoryRow[]): TicketCategoryRow[] {
  if (rows.length <= 8 || rows.some((row) => row.description)) return rows;

  const parsed = rows.map((row) => {
    const match = row.name.trim().match(/^(сектор|стол)\s+(\d+)$/iu);
    return match ? { row, kind: match[1].toLocaleLowerCase('ru'), number: Number(match[2]) } : null;
  });
  if (parsed.some((item) => !item) || new Set(parsed.map((item) => item!.kind)).size !== 1) return rows;
  const kind = parsed[0]!.kind;

  const tiers = new Map<string, TicketCategoryRow>();
  const numbersByTier = new Map<string, number[]>();
  for (const item of parsed) {
    const row = item!.row;
    const key = `${row.minPrice}:${row.maxPrice}`;
    numbersByTier.set(key, [...(numbersByTier.get(key) || []), item!.number]);
    if (!tiers.has(key)) tiers.set(key, { ...row, key: `numbered-category-tier-${key}`, name: '' });
  }

  const compactNumbers = (values: number[]) => {
    const sorted = [...new Set(values)].sort((a, b) => a - b);
    const ranges: string[] = [];
    for (let index = 0; index < sorted.length;) {
      const start = sorted[index];
      let end = start;
      while (index + 1 < sorted.length && sorted[index + 1] === end + 1) {
        end = sorted[++index];
      }
      ranges.push(end > start ? `${start}–${end}` : String(start));
      index += 1;
    }
    return ranges.join(', ');
  };

  for (const [key, row] of tiers) {
    const label = compactNumbers(numbersByTier.get(key) || []);
    row.name = kind === 'стол' ? `Столы ${label}` : `Секторы ${label}`;
  }

  return [...tiers.values()].sort((a, b) => a.minPrice - b.minPrice || a.maxPrice - b.maxPrice);
}

export function formatCategoryPrice(minPrice: number, maxPrice: number): string {
  if (minPrice === maxPrice) return `${formatNumber(Math.round(minPrice))} ₽`;
  return `${formatNumber(Math.round(minPrice))} - ${formatNumber(Math.round(maxPrice))} ₽`;
}

export function scrollToBuyCard() {
  const el = document.getElementById('buy-card') || document.getElementById('buy-card-desktop');
  el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
