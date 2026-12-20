import { isReviewedEventPath, type ReviewedEventSlotMigration } from './event-slot-migration';

export type RetainedEventSeoRecord = {
  sourcePath: string;
  review: ReviewedEventSlotMigration & { decision: { kind: 'retain' } };
  sitemap: { member: boolean; lastmod: string | null };
};

// Durable baseline data, reviewed in its own exact-path pilot PR. Intentionally empty.
// Never populate this from request input, the current DTO, or the rewrite job.
export const REVIEWED_EVENT_SLOT_RETENTIONS: readonly RetainedEventSeoRecord[] = [];

export function buildRetainedEventSeoIndex(records: readonly RetainedEventSeoRecord[]) {
  if (records.length > 20) throw new Error('Event SEO pilot may contain at most 20 reviewed paths');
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
const index = buildRetainedEventSeoIndex(REVIEWED_EVENT_SLOT_RETENTIONS);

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
