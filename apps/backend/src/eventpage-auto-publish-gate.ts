/**
 * EventPage Auto-Publish Gate (pure, side-effect free).
 *
 * Evaluates one accumulated EventPage candidate (DRAFT) and returns
 * PASS / HOLD / EXCLUDE with machine-readable reasons. This module does not
 * publish, write or change any URL/SEO state; it is the acceptance contract
 * for a future automated publisher.
 *
 * Review fixes (2026-12-22):
 *  1. Gate checks the actual publishable EventPage text, not only the Event
 *     description; a safe source-text fill plan never overwrites editorial copy.
 *  2. EXCLUDE caused by missing/unsellable future sessions is recomputable
 *     (recheck on the next pass), never a permanent archive.
 *  3. Grouped EventPages validate every linked Event (status, city, venue,
 *     typization), not only the primary one.
 *  4. Gate PASS only means "eligible to READY + publish". SEO indexation is a
 *     separate decision (evaluateEventPageSeoIndexation) after READY + publish.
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

export type EventPageContentOrigin = 'EDITORIAL' | 'SOURCE' | 'NONE';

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
  /** Plain-text length of this event source description (override > source > short). */
  descriptionLength?: number;
  /** Verified source description plain text (used only for the safe fill plan). */
  sourceDescription?: string | null;
  /** Per-member sellability (optional): future sellable sessions of THIS event. */
  futureSellable?: number;
  /** Per-member future sessions (optional) regardless of sale status. */
  future?: number;
  /** Per-member active offers (optional). */
  activeOffers?: number;
}

export interface EventPagePageText {
  summary?: string | null;
  /** Plain text extracted from content sections/items (caller extracts it). */
  contentText?: string | null;
  /** EDITORIAL when content was written/rewritten by an editor (e.g. activeEditorialText). */
  origin?: EventPageContentOrigin | null;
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
  page?: EventPagePageText | null;
  /** All Events linked to the EventPage, primary first (EventPageEvent.position ASC). */
  linkedEvents: EventPageGateEvent[];
  /** Future sessions (page total) that are active, not cancelled and sellable. */
  sessionsFutureSellable?: number;
  /** Any future session (page total) regardless of sale status. */
  sessionsFuture?: number;
  activeOffers?: number;
  duplicate?: EventPageGateDuplicate | null;
  /**
   * Optional editorial practical-information block state
   * (checkEventPagePracticalInfoReadiness(content)); when provided and not
   * ready, the candidate stays HOLD (MISSING_PRACTICAL_INFORMATION).
   */
  practicalInfo?: { present?: boolean; ready?: boolean; editorial?: boolean } | null;
}

export interface EventPageGateReason {
  code: string;
  label: string;
  severity: 'blocker' | 'review';
  /** True when the reason disappears once the state changes (e.g. new sessions appear). */
  recomputable?: boolean;
  /** Event ids the reason refers to (for grouped pages). */
  eventIds?: string[];
}

export type EventPageExclusionKind = 'terminal' | 'recomputable';

export interface EventPageTextFillPlan {
  action: 'no_change_editorial' | 'no_change_existing' | 'fill_from_source' | 'hold_weak_source';
  preservesEditorialContent: boolean;
  summary?: string | null;
  provenance?: {
    kind: 'SOURCE_DESCRIPTION';
    eventId: string;
    field: 'description';
    sourceTextLength: number;
  };
  revisionNote?: string;
}

export interface EventPageGateResult {
  decision: EventPageGateDecision;
  reasons: EventPageGateReason[];
  warnings: EventPageGateReason[];
  /** Candidate can be READY + published without editorial rewrite. */
  publishableAsIs: boolean;
  /** True only when decision === 'PASS'; still not an indexation decision. */
  publishEligible: boolean;
  /** EXCLUDE ordering: 'recomputable' means recheck next pass, 'terminal' means archive. */
  exclusion: EventPageExclusionKind | null;
  /** Actual publishable text state and the safe fill plan from source description. */
  text: {
    pageTextLength: number;
    sourceTextLength: number;
    effectiveTextLength: number;
    textOk: boolean;
    fill: EventPageTextFillPlan;
  };
  rewrite: { mode: EventPageRewriteMode; required: boolean };
}

const REASON_LABELS: Record<string, string> = {
  NO_LINKED_EVENT: 'кандидат не связан с событием',
  EVENT_HIDDEN: 'событие скрыто',
  EMPTY_TITLE: 'нет названия события',
  DUPLICATE_OF_INDEXABLE_PAGE: 'дубль уже индексируемой EventPage',
  NO_FUTURE_SESSIONS: 'нет будущих сеансов',
  NO_SELLABLE_FUTURE_SESSIONS: 'нет продаваемых будущих сеансов',
  EVENT_NOT_CONFIRMED: 'событие не подтверждено (не READY)',
  GROUP_MEMBER_HIDDEN: 'участник группы скрыт',
  GROUP_MEMBER_TITLE: 'у участника группы нет названия',
  MISSING_CATEGORY: 'не выбрана категория',
  MISSING_CITY: 'не подтверждён город',
  MISSING_VENUE: 'не подтверждена площадка',
  WEAK_DESCRIPTION: 'слабое описание',
  MISSING_PURCHASE_ENTRY: 'нет активного способа покупки',
  MULTI_EVENT_GROUPING_REVIEW: 'группировка событий требует проверки',
  DUPLICATE_SOURCE_IDENTITY: 'несколько страниц на один источник',
  MISSING_SUBCATEGORY: 'не выбрана подкатегория',
  MISSING_IMAGE: 'нет изображения',
  MISSING_PRACTICAL_INFORMATION: 'нет структурированного блока «Практическая информация»',
  SELLABLE_SESSIONS_NOT_ON_PUBLISHED_MEMBER: 'продаваемые сеансы есть только у непубликуемых участников',
};

function reason(
  code: string,
  severity: 'blocker' | 'review',
  extra: Partial<EventPageGateReason> = {},
): EventPageGateReason {
  return { code, label: REASON_LABELS[code] || code, severity, ...extra };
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


const SOURCE_SUMMARY_MAX_LENGTH = 600;

/** Clip a verified source description to a page summary without touching facts. */
export function clipSourceSummary(text: string): string {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (normalized.length <= SOURCE_SUMMARY_MAX_LENGTH) return normalized;
  return `${normalized.slice(0, SOURCE_SUMMARY_MAX_LENGTH - 1).replace(/[\s,.;:!?-]+$/u, '')}…`;
}

/**
 * Safe source-text fill plan for an empty EventPage.
 * Never overwrites EDITORIAL content or already present page text; the source
 * (eventId + field) is preserved in `provenance`, and the caller records a
 * revision note so the edit stays in EventPageRevision history.
 */
export function planEventPageTextFill(
  page: EventPagePageText | null | undefined,
  linkedEvents: EventPageGateEvent[],
): EventPageTextFillPlan {
  const summaryText = String(page?.summary ?? '');
  const contentText = String(page?.contentText ?? '');
  const pageTextLength = plainReadinessTextLength(summaryText) + plainReadinessTextLength(contentText);
  const origin: EventPageContentOrigin = page?.origin ?? (pageTextLength > 0 ? 'SOURCE' : 'NONE');

  if (origin === 'EDITORIAL') {
    return { action: 'no_change_editorial', preservesEditorialContent: true };
  }
  if (pageTextLength > 0) {
    return { action: 'no_change_existing', preservesEditorialContent: true };
  }

  const withText = [...linkedEvents]
    .filter((ev) => String(ev.status ?? '').trim().toUpperCase() === 'READY')
    .map((ev) => {
      const text = String(ev.sourceDescription ?? '');
      const textLen = plainReadinessTextLength(text);
      const len = textLen || Number(ev.descriptionLength ?? 0);
      return { ev, text, textLen, len };
    })
    .filter((item) => item.len >= EVENTPAGE_MIN_DESCRIPTION_LENGTH);
  const primaryId = linkedEvents[0]?.id;
  const best = withText.find((item) => item.ev.id === primaryId) ?? withText[0];
  if (!best) {
    return { action: 'hold_weak_source', preservesEditorialContent: true };
  }
  return {
    action: 'fill_from_source',
    preservesEditorialContent: true,
    summary: best.textLen > 0 ? clipSourceSummary(best.text) : null,
    provenance: {
      kind: 'SOURCE_DESCRIPTION',
      eventId: String(best.ev.id ?? ''),
      field: 'description',
      sourceTextLength: best.len,
    },
    revisionNote: 'summary заполнен из проверенного описания события (auto-publish gate; источник сохранён)',
  };
}


export function evaluateEventPageAutoPublishGate(input: EventPageGateInput): EventPageGateResult {
  const exclude: EventPageGateReason[] = [];
  const hold: EventPageGateReason[] = [];
  const warnings: EventPageGateReason[] = [];

  const events = (Array.isArray(input.linkedEvents) ? input.linkedEvents : []).filter(Boolean);
  const primary = events[0] ?? null;
  const offers = Number(input.activeOffers ?? 0);
  const futureSellable = Number(input.sessionsFutureSellable ?? 0);
  const future = Number(input.sessionsFuture ?? 0);
  const duplicate = input.duplicate ?? null;
  const norm = (value: unknown) => String(value ?? '').trim().toUpperCase();
  const idsOf = (list: EventPageGateEvent[]) => list.map((ev) => String(ev.id ?? ''));

  const primaryStatus = norm(primary?.status);
  const primaryKind = norm(primary?.kind);
  const primaryTitle = String(primary?.title ?? '').trim();

  if (!primary || !primary.id) exclude.push(reason('NO_LINKED_EVENT', 'blocker'));
  if (primary && primaryStatus === 'HIDDEN') exclude.push(reason('EVENT_HIDDEN', 'blocker'));
  if (primary && !primaryTitle) exclude.push(reason('EMPTY_TITLE', 'blocker'));
  if (duplicate?.groupHasIndexablePage === true) exclude.push(reason('DUPLICATE_OF_INDEXABLE_PAGE', 'blocker'));

  // Remark 2: session-based exclusion is recomputable on every pass (new sessions may appear).
  // Risk A: when per-member sellability is known, only visible READY members count
  // as published participants; sessions/offers of hidden or unconfirmed members
  // never make the page sellable.
  const perMember = events.some(
    (ev) => typeof ev.futureSellable === 'number' || typeof ev.future === 'number' || typeof ev.activeOffers === 'number',
  );
  const publishedMembers = events.filter((ev) => norm(ev.status) === 'READY');
  const effectiveFutureSellable = perMember
    ? publishedMembers.reduce((sum, ev) => sum + Number(ev.futureSellable ?? 0), 0)
    : futureSellable;
  const effectiveFuture = perMember
    ? publishedMembers.reduce((sum, ev) => sum + Number(ev.future ?? 0), 0)
    : future;
  const effectiveOffers = perMember
    ? publishedMembers.reduce((sum, ev) => sum + Number(ev.activeOffers ?? 0), 0)
    : offers;

  const openDateSellable = primaryKind === 'OPEN_DATE' && effectiveOffers > 0;
  if (!openDateSellable && effectiveFutureSellable === 0) {
    if (perMember && futureSellable > 0) {
      exclude.push(reason('SELLABLE_SESSIONS_NOT_ON_PUBLISHED_MEMBER', 'blocker', { recomputable: true }));
    } else {
      exclude.push(reason(effectiveFuture === 0 ? 'NO_FUTURE_SESSIONS' : 'NO_SELLABLE_FUTURE_SESSIONS', 'blocker', { recomputable: true }));
    }
  }

  // Remark 1: actual publishable EventPage text (page text or safe source fill), not Event description alone.
  const pageTextLength =
    plainReadinessTextLength(input.page?.summary) + plainReadinessTextLength(input.page?.contentText);
  const sourceTextLength = events.reduce(
    (max, ev) => Math.max(max, Number(ev.descriptionLength ?? 0) || plainReadinessTextLength(ev.sourceDescription)),
    0,
  );
  const effectiveTextLength = pageTextLength > 0 ? pageTextLength : sourceTextLength;
  const textOk = effectiveTextLength >= EVENTPAGE_MIN_DESCRIPTION_LENGTH;
  const fill = planEventPageTextFill(input.page, events);

  if (exclude.length === 0) {
    // Remark 3: every visible linked Event in a group is validated, not only the primary one.
    // HIDDEN/DRAFT events are filtered out of the public page, so a hidden member is a
    // warning (it does not publish), while unconfirmed (e.g. REVIEW) members are shown
    // publicly and therefore block publication.
    const visible = events.filter((ev) => norm(ev.status) !== 'HIDDEN');
    const unconfirmed = visible.filter((ev) => norm(ev.status) !== 'READY');
    if (unconfirmed.length) hold.push(reason('EVENT_NOT_CONFIRMED', 'review', { eventIds: idsOf(unconfirmed) }));
    const hiddenMembers = events.slice(1).filter((ev) => norm(ev.status) === 'HIDDEN');
    if (hiddenMembers.length) warnings.push(reason('GROUP_MEMBER_HIDDEN', 'review', { eventIds: idsOf(hiddenMembers) }));
    const untitledMembers = visible.filter((ev) => !String(ev.title ?? '').trim());
    if (untitledMembers.length) hold.push(reason('GROUP_MEMBER_TITLE', 'review', { eventIds: idsOf(untitledMembers) }));

    const missingCategory = visible.filter((ev) => ev.hasCategory !== true);
    if (missingCategory.length) hold.push(reason('MISSING_CATEGORY', 'review', { eventIds: idsOf(missingCategory) }));
    const missingCity = visible.filter((ev) => !String(ev.city ?? '').trim());
    if (missingCity.length) hold.push(reason('MISSING_CITY', 'review', { eventIds: idsOf(missingCity) }));
    const missingVenue = visible.filter((ev) => !String(ev.venue ?? '').trim());
    if (missingVenue.length) hold.push(reason('MISSING_VENUE', 'review', { eventIds: idsOf(missingVenue) }));

    const cities = new Set(visible.map((ev) => String(ev.city ?? '').trim().toLowerCase()).filter(Boolean));
    const venues = new Set(visible.map((ev) => String(ev.venue ?? '').trim().toLowerCase()).filter(Boolean));
    if (visible.length > 1 && (cities.size > 1 || venues.size > 1)) {
      hold.push(reason('MULTI_EVENT_GROUPING_REVIEW', 'review', { eventIds: idsOf(visible) }));
    }

    if (!textOk) hold.push(reason('WEAK_DESCRIPTION', 'review'));
    if (input.practicalInfo && input.practicalInfo.ready !== true) {
      // Risk B: practical information block is advisory — its absence must not
      // block publication when mandatory data is already available in structured fields.
      warnings.push(reason('MISSING_PRACTICAL_INFORMATION', 'review'));
    }
    if (effectiveOffers === 0) hold.push(reason('MISSING_PURCHASE_ENTRY', 'review'));

    const duplicateGroupPages = Number(duplicate?.groupPages ?? 1);
    if (duplicateGroupPages > 1 && duplicate?.groupHasIndexablePage !== true) {
      hold.push(reason('DUPLICATE_SOURCE_IDENTITY', 'review'));
    }

    if (visible.some((ev) => ev.hasSubcategory === false)) warnings.push(reason('MISSING_SUBCATEGORY', 'review'));
    if (visible.some((ev) => ev.hasImage === false)) warnings.push(reason('MISSING_IMAGE', 'review'));
  }

  const decision: EventPageGateDecision = exclude.length ? 'EXCLUDE' : hold.length ? 'HOLD' : 'PASS';
  const exclusion: EventPageExclusionKind | null = decision === 'EXCLUDE'
    ? (exclude.every((item) => item.recomputable === true) ? 'recomputable' : 'terminal')
    : null;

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
    publishEligible: decision === 'PASS',
    exclusion,
    text: { pageTextLength, sourceTextLength, effectiveTextLength, textOk, fill },
    rewrite,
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
  const mode: EventPageRewriteMode = requested === 'publish_as_is' ? 'publish_as_is' : requested;
  return { mode, required: false, allowed: true };
}

/**
 * Remark 4: SEO indexation is a separate decision from Gate PASS.
 * A page is indexable only after READY + publishedAt, with the indexation flag
 * on, self canonical and no robots noindex; sitemap inclusion is verified as a
 * separate output (never implied by PASS).
 */
export interface EventPageSeoIndexationInput {
  page?: {
    status?: string | null;
    publishedAt?: string | Date | null;
    isIndexable?: boolean | null;
    canonicalPath?: string | null;
    slug?: string | null;
  } | null;
  /** Rendered robots noindex flag for this page. */
  robotsNoindex?: boolean | null;
  /** Sitemap confirmation from the sitemap builder (explicit, not inferred). */
  sitemapIncludesPage?: boolean | null;
  /** False when none of the linked events has a publishable future session. */
  hasPublishedEvents?: boolean | null;
}

export interface EventPageSeoIndexationResult {
  ready: boolean;
  indexable: boolean;
  canonicalPath: string | null;
  sitemap: 'include' | 'exclude';
  reasons: string[];
}

export function evaluateEventPageSeoIndexation(input: EventPageSeoIndexationInput): EventPageSeoIndexationResult {
  const reasons: string[] = [];
  const page = input.page ?? null;
  const status = String(page?.status ?? '').trim().toUpperCase();
  const published = page?.publishedAt != null;
  const ready = status === 'READY' && published;
  if (status !== 'READY') reasons.push('NOT_READY');
  if (!published) reasons.push('NOT_PUBLISHED');

  const selfPath = page?.slug ? `/events/${String(page.slug)}` : null;
  const storedCanonical = String(page?.canonicalPath ?? '').trim() || null;
  const canonicalPath = ready ? storedCanonical || selfPath : null;
  if (ready && storedCanonical && selfPath && storedCanonical !== selfPath) reasons.push('CANONICAL_MISMATCH');
  if (page?.isIndexable !== true) reasons.push('NOT_INDEXABLE_FLAG');
  if (input.robotsNoindex === true) reasons.push('ROBOTS_NOINDEX');
  if (input.hasPublishedEvents === false) reasons.push('NO_PUBLISHED_EVENTS');

  const indexable = ready && reasons.length === 0;
  const sitemap: 'include' | 'exclude' = indexable && input.sitemapIncludesPage === true ? 'include' : 'exclude';
  if (indexable && sitemap === 'exclude') reasons.push('SITEMAP_NOT_CONFIRMED');

  return { ready, indexable, canonicalPath, sitemap, reasons };
}

