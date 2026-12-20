import { isReviewedEventPath, type ReviewedEventSlotMigration } from './event-slot-migration';

export type RetainedEventSeoRecord = {
  sourcePath: string;
  review: ReviewedEventSlotMigration & { decision: { kind: 'retain' } };
  sitemap: { member: boolean; lastmod: string | null };
};


export function buildRetainedEventSeoIndex(records: readonly RetainedEventSeoRecord[]) {
  if (records.length > 70_000) throw new Error('Retained Event SEO baseline exceeds hard limit');
  const result = new Map<string, RetainedEventSeoRecord>();
  for (const r of records) {
    const slug = r.review.previous.slug;
    const path = '/events/' + encodeURIComponent(slug);
    if (!slug || !r.review.reviewId.trim() || r.sourcePath !== path ||
        /[\\/#?\s]/u.test(slug) || /^\.{1,2}$/u.test(slug) || result.has(path) ||
        r.review.decision.kind !== 'retain' || !isReviewedEventPath(r.review.previous.canonicalPath)) throw new Error('Invalid or repeated reviewed Event URL');
    if (r.sitemap.member && (r.review.previous.noindex || r.review.previous.canonicalPath !== path)) {
      throw new Error('Retained sitemap membership requires a self-canonical indexable path');
    }
    if (r.sitemap.lastmod !== null && !Number.isFinite(Date.parse(r.sitemap.lastmod))) throw new Error('Invalid reviewed lastmod');
    result.set(path, r);
  }
  return result;
}

// Separate the reviewed migration allowlist (small) from the complete frozen
// legacy-slot baseline (possibly large). A full-catalog offline gate must attest
// the independent universe; this startup check fails closed on internal gaps.
export type EventSeoBaseline =
  | { mode: 'off' }
  | { mode: 'frozen'; manifestId: string; inventorySha256: string;
      expectedSourcePaths: readonly string[]; records: readonly RetainedEventSeoRecord[] };
export const EVENT_SEO_BASELINE: EventSeoBaseline = { mode: 'off' };

export function activateEventSeoBaseline(baseline: EventSeoBaseline) {
  if (baseline.mode === 'off') return { frozen: false, retained: buildRetainedEventSeoIndex([]) };
  if (!baseline.manifestId.trim() || !/^[a-f0-9]{64}$/.test(baseline.inventorySha256)) {
    throw new Error('Frozen Event SEO requires an independently verified inventory manifest');
  }
  const retained = buildRetainedEventSeoIndex(baseline.records);
  const paths = new Set(baseline.expectedSourcePaths);
  if (!paths.size || paths.size !== baseline.expectedSourcePaths.length ||
      paths.size !== retained.size || [...paths].some((path) => !retained.has(path))) {
    throw new Error('Frozen Event SEO baseline does not cover its whole declared legacy-slot inventory');
  }
  return { frozen: true, retained };
}
const ACTIVE_BASELINE = activateEventSeoBaseline(EVENT_SEO_BASELINE);
const index = ACTIVE_BASELINE.retained;
export const isEventSeoBaselineFrozen = () => ACTIVE_BASELINE.frozen;

export const findRetainedEventSeo = (slug: string) => index.get('/events/' + encodeURIComponent(slug));
export function applyRetainedEventSitemap<T>(entries: T[], toPath: (entry: T) => string,
  materialize: (record: RetainedEventSeoRecord) => T,
  reviewed: ReadonlyMap<string, RetainedEventSeoRecord> = index): T[] {
  if (!reviewed.size) return entries;
  const pending = new Map(reviewed);
  const adjusted = entries.flatMap((entry) => {
    const path = toPath(entry);
    if (!reviewed.has(path)) return [entry];
    const record = pending.get(path);
    pending.delete(path);
    return record?.sitemap.member ? [materialize(record)] : [];
  });
  for (const record of pending.values()) if (record.sitemap.member) adjusted.push(materialize(record));
  return adjusted;
}
