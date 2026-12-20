// This is an internal, offline review boundary, not a public DTO/request field.
export type OfferSlotIdentity = Readonly<{
  eventId: string;
  offerId: string;
  provider: string;
  physicalSlotId: string;
  widgetId: string;
  tariffId: string | null;
  startsAt: string;
  priceMinor: number;
  currency: string;
}>;
type RetainedProduct = Readonly<{
  slug: string;
  canonicalPath: string;
  noindex: boolean;
  lifecycle: 'available' | 'evergreen' | 'archived';
}>;
export type ReviewedEventSlotMigration = Readonly<{
  reviewId: string;
  previous: RetainedProduct;
  decision:
    | { kind: 'retain' }
    | { kind: 'canonical' | 'redirect-301'; oldOffer: OfferSlotIdentity; targetOffer: OfferSlotIdentity; targetSlotPath: string }
    | { kind: 'gone'; status: 404 | 410 };
}>;
type Candidate = { slug: string; published: boolean; isIndexable: boolean; historicalAlias?: boolean; verifiedSelectionPath?: string } | null | undefined;
export type EventSlotMigrationDecision =
  | { kind:'retain' | 'canonical'; canonicalPath:string; noindex:boolean }
  | { kind:'redirect-301'; location:string }
  | { kind:'gone'; status:404 | 410 };

export const isReviewedEventPath = (p: string) => /^\/events\/[^/\\?#\s]+$/u.test(p) && !/%(?:2f|5c|0a|0d)/iu.test(p) && !/\/\.{1,2}$/u.test(p);
const equalOffer = (a: OfferSlotIdentity, b: OfferSlotIdentity) => {
  const keys = ['eventId','offerId','provider','physicalSlotId','widgetId','startsAt','currency'] as const;
  return keys.every((k) => Boolean(a[k]) && a[k] === b[k]) &&
    a.tariffId === b.tariffId && Number.isFinite(Date.parse(a.startsAt)) && /^[A-Z]{3}$/.test(a.currency) &&
    Number.isSafeInteger(a.priceMinor) && a.priceMinor >= 0 && a.priceMinor === b.priceMinor;
};

/** Caller must fetch an independently persisted, audited record. Never infer it from READY/content. */
export function resolveReviewedEventSlotMigration(
  requestedSlug: string,
  review: ReviewedEventSlotMigration | null | undefined,
  target: Candidate,
  availability?: string | null,
): EventSlotMigrationDecision | null {
  if (!review?.reviewId.trim() || review.previous.slug !== requestedSlug ||
      !isReviewedEventPath(review.previous.canonicalPath)) return null;
  const retain = (): EventSlotMigrationDecision => ({
    kind:'retain', canonicalPath:review.previous.canonicalPath, noindex:review.previous.noindex,
  });
  const d = review.decision;
  if (d.kind === 'retain') return retain();
  if (d.kind === 'gone') {
    return review.previous.lifecycle === 'archived' && availability === 'ENDED'
      ? {kind:'gone',status:d.status} : retain();
  }
  if (!target?.published || !target.isIndexable || target.historicalAlias ||
      target.slug === requestedSlug || !equalOffer(d.oldOffer,d.targetOffer)) return retain();
  const targetBase = '/events/' + encodeURIComponent(target.slug);
  if (!isReviewedEventPath(targetBase)) return retain();
  // Slot selection must be explicit. Never strip, rewrite or widen the reviewed slot.
  // The buyer-flow adapter must prove this exact URL selects the recorded slot/tariff.
  // A query copied from a prior URL or guessed here is not proof.
  const location = target.verifiedSelectionPath;
  if (!location || location !== d.targetSlotPath || !location.startsWith(targetBase + '?') ||
      location.includes('#') || /[\\\s]/u.test(location) || location.length <= targetBase.length + 1) return retain();
  return d.kind === 'redirect-301'
    ? {kind:'redirect-301', location}
    : {kind:'canonical', canonicalPath:targetBase, noindex:review.previous.noindex};
}
