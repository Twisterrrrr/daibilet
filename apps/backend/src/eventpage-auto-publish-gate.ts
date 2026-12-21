/**
 * EventPage Auto-Publish Gate (pure, side-effect free).
 *
 * Evaluates one accumulated EventPage candidate (DRAFT) and returns
 * PASS / HOLD / EXCLUDE with machine-readable reasons. This module does not
 * publish, write or change any URL/SEO state; it is the acceptance contract
 * for a future automated publisher.
 *
 * Thresholds reuse the existing admin readiness rules (dto.js):
 * WEAK_DESCRIPTION below 120 plain-text characters is a review issue.
 */

export const EVENTPAGE_MIN_DESCRIPTION_LENGTH = 120;

const SALE_BLOCKED_SESSION_STATUSES = new Set([
  'widget_blocked',
  'paused',
  'suspended',
  'stopped',
  'cancelled',
  'canceled',
  'draft',
  'hidden',
  'stand_by',
  'closed',
  'sales_closed',
  'sale_closed',
  'not_for_sale',
]);

export type EventPageGateDecision = 'PASS' | 'HOLD' | 'EXCLUDE';

export type EventPageRewriteMode =
  | 'publish_as_is'
  | 'rewrite_before_publish'
  | 'publish_then_rewrite';

export interface EventPageGateCandidate {
  id?: string | null;
  slug?: string | null;
  status?: string | null;
  publishedAt?: string | Date | null;
  isIndexable?: boolean | null;
}

export interface EventPageGateEvent {
  id?: string | null;
  status?: string | null;
  kind?: string | null;
  title?: string | null;
  hasCategory?: boolean;
  hasSubcategory?: boolean;
  hasImage?: boolean;
  city?: string | null;
  venue?: string | null;
  /** Plain-text length of the source description (override > source > short). */
  descriptionLength?: number;
}

export interface EventPageGateDuplicate {
  /** Provider identity (e.g. source + metaExternalId), null when unique. */
  sourceIdentityKey?: string | null;
  /** How many EventPages share the identity key (1 = unique). */
  groupPages?: number;
  /** True when another page in the identity group is already indexable. */
  groupHasIndexablePage?: boolean;
}

export interface EventPageGateInput {
  candidate?: EventPageGateCandidate | null;
  /** Number of Events linked to the candidate page. */
  linkedEvents?: number;
  /** Distinct cities / venues across linked events (for grouped pages). */
  groupCities?: number;
  groupVenues?: number;
  event?: EventPageGateEvent | null;
  /** Future sessions that are active, not cancelled and sellable. */
  sessionsFutureSellable?: number;
  /** Any future session regardless of sale status. */
  sessionsFuture?: number;
  activeOffers?: number;
  duplicate?: EventPageGateDuplicate | null;
}

export interface EventPageGateReason {
  code: string;
  label: string;
  severity: 'blocker' | 'review';
}

export interface EventPageGateResult {
  decision: EventPageGateDecision;
  reasons: EventPageGateReason[];
  warnings: EventPageGateReason[];
  /** Candidate can be published without editorial rewrite. */
  publishableAsIs: boolean;
  rewrite: { mode: EventPageRewriteMode; required: boolean };
  seo: { indexable: boolean; canonical: 'self' | 'inherit' };
}

const REASON_LABELS: Record<string, string> = {
  NO_LINKED_EVENT: 'кандидат не связан с событием',
  EVENT_HIDDEN: 'событие скрыто',
  EMPTY_TITLE: 'нет названия события',
  DUPLICATE_OF_INDEXABLE_PAGE: 'дубль уже индексируемой EventPage',
  NO_FUTURE_SESSIONS: 'нет будущих сеансов',
  NO_SELLABLE_FUTURE_SESSIONS: 'нет продаваемых будущих сеансов',
  EVENT_NOT_CONFIRMED: 'событие не подтверждено (не READY)',
  MISSING_CATEGORY: 'не выбрана категория',
  MISSING_CITY: 'не подтверждён город',
  MISSING_VENUE: 'не подтверждена площадка',
  WEAK_DESCRIPTION: 'слабое описание',
  MISSING_PURCHASE_ENTRY: 'нет активного способа покупки',
  MULTI_EVENT_GROUPING_REVIEW: 'группировка событий требует проверки',
  DUPLICATE_SOURCE_IDENTITY: 'несколько страниц на один источник',
  MISSING_SUBCATEGORY: 'не выбрана подкатегория',
  MISSING_IMAGE: 'нет изображения',
};

function reason(code: string, severity: 'blocker' | 'review'): EventPageGateReason {
  return { code, label: REASON_LABELS[code] || code, severity };
}

export function plainReadinessTextLength(value: unknown): number {
  return String(value ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&[a-z0-9#]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim().length;
}

export function isSellBlockedSessionStatus(status: unknown): boolean {
  return SALE_BLOCKED_SESSION_STATUSES.has(String(status ?? '').trim().toLowerCase());
}

export function evaluateEventPageAutoPublishGate(input: EventPageGateInput): EventPageGateResult {
  const exclude: EventPageGateReason[] = [];
  const hold: EventPageGateReason[] = [];
  const warnings: EventPageGateReason[] = [];

  const event = input.event ?? null;
  const linkedEvents = Number(input.linkedEvents ?? 0);
  const status = String(event?.status ?? '').trim().toUpperCase();
  const kind = String(event?.kind ?? '').trim().toUpperCase();
  const title = String(event?.title ?? '').trim();
  const offers = Number(input.activeOffers ?? 0);
  const futureSellable = Number(input.sessionsFutureSellable ?? 0);
  const future = Number(input.sessionsFuture ?? 0);
  const duplicate = input.duplicate ?? null;

  if (!event || !event.id || linkedEvents <= 0) exclude.push(reason('NO_LINKED_EVENT', 'blocker'));
  if (status === 'HIDDEN') exclude.push(reason('EVENT_HIDDEN', 'blocker'));
  if (!title) exclude.push(reason('EMPTY_TITLE', 'blocker'));
  if (duplicate?.groupHasIndexablePage === true) exclude.push(reason('DUPLICATE_OF_INDEXABLE_PAGE', 'blocker'));

  const openDateSellable = kind === 'OPEN_DATE' && offers > 0;
  if (!openDateSellable && futureSellable === 0) {
    exclude.push(reason(future === 0 ? 'NO_FUTURE_SESSIONS' : 'NO_SELLABLE_FUTURE_SESSIONS', 'blocker'));
  }

  if (exclude.length === 0) {
    if (status !== 'READY') hold.push(reason('EVENT_NOT_CONFIRMED', 'review'));
    if (event?.hasCategory !== true) hold.push(reason('MISSING_CATEGORY', 'review'));
    if (!String(event?.city ?? '').trim()) hold.push(reason('MISSING_CITY', 'review'));
    if (!String(event?.venue ?? '').trim()) hold.push(reason('MISSING_VENUE', 'review'));

    const descriptionLength = Number(event?.descriptionLength ?? 0);
    if (!Number.isFinite(descriptionLength) || descriptionLength < EVENTPAGE_MIN_DESCRIPTION_LENGTH) {
      hold.push(reason('WEAK_DESCRIPTION', 'review'));
    }
    if (offers === 0) hold.push(reason('MISSING_PURCHASE_ENTRY', 'review'));

    const groupCities = Number(input.groupCities ?? 1);
    const groupVenues = Number(input.groupVenues ?? 1);
    if (linkedEvents > 1 && (groupCities > 1 || groupVenues > 1)) {
      hold.push(reason('MULTI_EVENT_GROUPING_REVIEW', 'review'));
    }
    const duplicateGroupPages = Number(duplicate?.groupPages ?? 1);
    if (duplicateGroupPages > 1 && duplicate?.groupHasIndexablePage !== true) {
      hold.push(reason('DUPLICATE_SOURCE_IDENTITY', 'review'));
    }

    // Medium readiness issues stay warnings: they never block auto-publish.
    if (event?.hasSubcategory === false) warnings.push(reason('MISSING_SUBCATEGORY', 'review'));
    if (event?.hasImage === false) warnings.push(reason('MISSING_IMAGE', 'review'));
  }

  const decision: EventPageGateDecision = exclude.length
    ? 'EXCLUDE'
    : hold.length
      ? 'HOLD'
      : 'PASS';

  const weakDescription = hold.some((item) => item.code === 'WEAK_DESCRIPTION');
  const rewrite: EventPageGateResult['rewrite'] = decision === 'PASS'
    ? { mode: 'publish_as_is', required: false }
    : weakDescription
      ? { mode: 'rewrite_before_publish', required: true }
      : { mode: 'publish_as_is', required: false };

  return {
    decision,
    reasons: [...exclude, ...hold],
    warnings,
    publishableAsIs: decision === 'PASS',
    rewrite,
    seo: {
      indexable: decision === 'PASS',
      canonical: decision === 'PASS' ? 'self' : 'inherit',
    },
  };
}

/**
 * Rewrite is optional for a PASS page. The caller may choose a voluntary
 * rewrite before publish or after publish; absence of a rewrite never turns a
 * PASS page into HOLD.
 */
export function resolveEventPageRewriteMode(
  result: EventPageGateResult,
  requested: EventPageRewriteMode = 'publish_as_is',
): { mode: EventPageRewriteMode; required: boolean; allowed: boolean } {
  if (result.decision !== 'PASS') {
    return {
      mode: result.rewrite.mode,
      required: result.rewrite.required,
      allowed: result.rewrite.required && requested === 'rewrite_before_publish',
    };
  }
  const mode = requested === 'publish_as_is' ? 'publish_as_is' : requested;
  return { mode, required: false, allowed: true };
}

