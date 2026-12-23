/**
 * Strict contract for thematic landing catalog snapshots (new-year /
 * concerts-genre / family-kids).
 *
 * Incident 2026-12-22: during the 17:50 web build the first geo page of every
 * theme (`/novyj-god/moscow`, `/kontserty/moscow`, `/detyam-i-semyam/moscow`)
 * received a null/empty API page. `fetchCatalogSnapshot` silently returned an
 * empty snapshot (`total: 0`, `generatedAt: null`), so the ISR prerender baked
 * "0 программ" together with `robots: noindex` and kept serving it stale.
 *
 * DOT P0 QA (2026-12-22) showed "not null" is not enough: an incomplete
 * payload (`{items:[], total:5}`), a garbage `generatedAt`, `items:[null]`,
 * a short page, cross-page generation drift or duplicated rows could still be
 * accepted as a successful empty catalog. Every page is classified against the
 * real API contract before the snapshot is built:
 *
 *  - valid empty : `items: []`, `total: 0`, real ISO `generatedAt`;
 *  - incomplete  : page shape does not match `min(limit, total - offset)`;
 *  - invalid     : malformed items/total/limit/generatedAt;
 *  - unavailable : transport/HTTP failure (thrown by the reader, retried).
 */

export type CatalogPageProblem =
  | 'not-an-object'
  | 'items-not-array'
  | 'item-invalid'
  | 'item-id-missing'
  | 'generated-at-invalid'
  | 'total-invalid'
  | 'limit-invalid'
  | 'offset-mismatch'
  | 'page-shape-mismatch'
  | 'generation-mismatch'
  | 'pagination-drift'
  | 'duplicate-item';

export class ThematicCatalogSnapshotError extends Error {
  readonly landingSlug: string;
  readonly offset: number | null;
  readonly problem: CatalogPageProblem | 'pagination-mismatch' | 'reader-failed';

  constructor(
    landingSlug: string,
    offset: number | null,
    message?: string,
    problem: ThematicCatalogSnapshotError['problem'] = 'page-shape-mismatch',
  ) {
    super(
      message ||
        `Thematic catalog snapshot unavailable for ${landingSlug}${
          offset == null ? '' : ` (offset ${offset})`
        }`,
    );
    this.name = 'ThematicCatalogSnapshotError';
    this.landingSlug = landingSlug;
    this.offset = offset;
    this.problem = problem;
  }
}

export type ThematicCatalogPageLike =
  | {
      items?: unknown[] | null;
      total?: number | string | null;
      limit?: number | string | null;
      offset?: number | string | null;
      hasMore?: boolean | null;
      generatedAt?: string | null;
    }
  | null
  | undefined;

export const DEFAULT_THEMATIC_PAGE_SIZE = 200;

/**
 * A snapshot is built from one contiguous pass over the pages. The public API
 * stamps `generatedAt` per response (verified 2026-12-23: page 0 at
 * 07:29:44.600Z, page 1 at 07:29:44.868Z), so strict equality across pages
 * cannot be required. Pages of one snapshot must instead be generated inside a
 * single pass window, monotonic in page order; a page from an earlier or much
 * later generation is rejected and the loader re-reads the whole snapshot from
 * the fresh reader.
 */
export const PASS_GENERATION_WINDOW_MS = 60_000;

export type CatalogPageClassification =
  | {
      ok: true;
      items: unknown[];
      total: number;
      limit: number;
      generatedAt: string;
      ids: string[];
    }
  | { ok: false; problem: CatalogPageProblem };

function itemId(item: unknown): string | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const raw = (item as { id?: unknown }).id;
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  return null;
}

/** A real API timestamp: ISO-8601 date-time that actually parses. */
export function isIsoGeneratedAt(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text)) return false;
  return Number.isFinite(Date.parse(text));
}

/**
 * Classify one catalog page against the real `/api/public/events` contract.
 * `expectedGeneration` rejects a page that belongs to another snapshot cut.
 */
export function classifyCatalogPage(
  page: unknown,
  options: {
    offset: number;
    /** First page of the pass: the window origin. */
    expectedGeneration?: string | null;
    /** Previous page of the pass: pages must not go back in time. */
    previousGeneration?: string | null;
    generationWindowMs?: number;
  },
): CatalogPageClassification {
  if (!page || typeof page !== 'object' || Array.isArray(page)) {
    return { ok: false, problem: 'not-an-object' };
  }
  const candidate = page as {
    items?: unknown;
    total?: unknown;
    limit?: unknown;
    offset?: unknown;
    generatedAt?: unknown;
  };

  if (!Array.isArray(candidate.items)) return { ok: false, problem: 'items-not-array' };

  const ids: string[] = [];
  for (const item of candidate.items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, problem: 'item-invalid' };
    }
    const id = itemId(item);
    if (!id) return { ok: false, problem: 'item-id-missing' };
    ids.push(id);
  }

  if (!isIsoGeneratedAt(candidate.generatedAt)) {
    return { ok: false, problem: 'generated-at-invalid' };
  }
  const generatedAt = candidate.generatedAt.trim();

  // QA 2026-12-22: `Number(null)`, `Number(false)` and `Number('')` are 0, which
  // used to turn a broken payload into a plausible empty catalog. Only real
  // numbers from the API contract are accepted.
  const total = candidate.total;
  if (typeof total !== 'number' || !Number.isInteger(total) || total < 0) {
    return { ok: false, problem: 'total-invalid' };
  }

  const limit = candidate.limit;
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit <= 0) {
    return { ok: false, problem: 'limit-invalid' };
  }

  const actualGeneration = Date.parse(generatedAt);
  const windowMs = options.generationWindowMs ?? PASS_GENERATION_WINDOW_MS;
  if (options.expectedGeneration) {
    const expected = Date.parse(options.expectedGeneration);
    // A page generated before the pass started, or further away than one pass
    // window, belongs to another snapshot generation.
    if (Number.isFinite(expected) && (actualGeneration < expected || actualGeneration - expected > windowMs)) {
      return { ok: false, problem: 'generation-mismatch' };
    }
  }
  if (options.previousGeneration) {
    const previous = Date.parse(options.previousGeneration);
    if (Number.isFinite(previous) && actualGeneration < previous) {
      return { ok: false, problem: 'generation-mismatch' };
    }
  }

  if (candidate.offset != null) {
    const offset = candidate.offset;
    if (typeof offset !== 'number' || !Number.isInteger(offset) || offset !== options.offset) {
      return { ok: false, problem: 'offset-mismatch' };
    }
  }

  const expectedItems = Math.min(limit, Math.max(0, total - options.offset));
  if (candidate.items.length !== expectedItems) {
    return { ok: false, problem: 'page-shape-mismatch' };
  }

  return { ok: true, items: candidate.items, total, limit, generatedAt, ids };
}

/** Backwards-compatible predicate: a page that satisfies the strict contract. */
export function isUsableCatalogPage(page: unknown): boolean {
  return classifyCatalogPage(page, { offset: 0 }).ok;
}

export function plannedCatalogOffsets(total: number, pageSize = DEFAULT_THEMATIC_PAGE_SIZE): number[] {
  const size = Number.isFinite(pageSize) && pageSize > 0 ? Math.floor(pageSize) : DEFAULT_THEMATIC_PAGE_SIZE;
  const safeTotal = Number.isFinite(total) && total > 0 ? total : 0;
  const pages = Math.max(0, Math.ceil(safeTotal / size) - 1);
  return Array.from({ length: pages }, (_, index) => (index + 1) * size);
}

export interface ThematicCatalogSnapshot<T = unknown> {
  events: T[];
  total: number;
  generatedAt: string | null;
}

export interface BuildThematicCatalogSnapshotInput<T = unknown> {
  landingSlug: string;
  first: ThematicCatalogPageLike;
  rest?: ThematicCatalogPageLike[];
  /** CI build fixture without an API process: empty snapshot is allowed. */
  allowEmpty?: boolean;
}

/**
 * Build a snapshot from the first page and the following pages.
 * Any page that does not satisfy the strict contract (shape, generation,
 * duplicates) throws `ThematicCatalogSnapshotError` unless `allowEmpty`
 * (CI fixture build) is explicitly enabled, so a bad response is never cached
 * or rendered as an empty zero page.
 */
export function buildThematicCatalogSnapshot<T = unknown>(
  input: BuildThematicCatalogSnapshotInput<T>,
): ThematicCatalogSnapshot<T> {
  const { landingSlug, first, allowEmpty = false } = input;
  const pages = Array.isArray(input.rest) ? input.rest : [];

  const head = classifyCatalogPage(first, { offset: 0 });
  if (!head.ok) {
    if (allowEmpty) return { events: [], total: 0, generatedAt: null };
    throw new ThematicCatalogSnapshotError(
      landingSlug,
      0,
      `Thematic catalog snapshot rejected for ${landingSlug} (offset 0): ${head.problem}`,
      head.problem,
    );
  }

  const offsets = plannedCatalogOffsets(head.total, head.limit);
  if (pages.length !== offsets.length && !allowEmpty) {
    throw new ThematicCatalogSnapshotError(
      landingSlug,
      null,
      `Thematic catalog snapshot pagination mismatch for ${landingSlug}: expected ${offsets.length} pages, got ${pages.length}`,
      'pagination-mismatch',
    );
  }

  const events: T[] = [];
  const seen = new Set<string>();
  const appendPage = (items: unknown[], ids: string[], offset: number) => {
    for (let index = 0; index < items.length; index += 1) {
      const id = ids[index];
      if (seen.has(id)) {
        if (allowEmpty) continue;
        throw new ThematicCatalogSnapshotError(
          landingSlug,
          offset,
          `Thematic catalog snapshot has duplicate item ${id} for ${landingSlug} (offset ${offset})`,
          'duplicate-item',
        );
      }
      seen.add(id);
      events.push(items[index] as T);
    }
  };
  appendPage(head.items, head.ids, 0);

  let previousGeneration = head.generatedAt;
  for (let index = 0; index < offsets.length; index += 1) {
    const offset = offsets[index];
    const classified = classifyCatalogPage(pages[index], {
      offset,
      expectedGeneration: head.generatedAt,
      previousGeneration,
    });
    if (!classified.ok) {
      if (allowEmpty) continue;
      throw new ThematicCatalogSnapshotError(
        landingSlug,
        offset,
        `Thematic catalog snapshot rejected for ${landingSlug} (offset ${offset}): ${classified.problem}`,
        classified.problem,
      );
    }
    previousGeneration = classified.generatedAt;
    if (!allowEmpty && (classified.total !== head.total || classified.limit !== head.limit)) {
      throw new ThematicCatalogSnapshotError(
        landingSlug,
        offset,
        `Thematic catalog snapshot pagination drift for ${landingSlug} (offset ${offset})`,
        'pagination-drift',
      );
    }
    appendPage(classified.items, classified.ids, offset);
  }

  return { events, total: head.total, generatedAt: head.generatedAt };
}

export interface ThematicCatalogLoaderDeps<T = unknown> {
  landingSlug: string;
  /** CI fixture build: an empty snapshot is allowed instead of throwing. */
  allowEmpty?: boolean;
  /** Cached page reader (unstable_cache + Next fetch data cache). */
  readCachedPage: (offset: number) => Promise<ThematicCatalogPageLike>;
  /**
   * Fresh page reader that bypasses every cache layer. It must NOT reuse the
   * cached URL/entry (the retry uses a different cache key), otherwise it just
   * replays the same poisoned response.
   */
  readFreshPage: (offset: number) => Promise<ThematicCatalogPageLike>;
}

export interface ThematicCatalogLoadResult<T = unknown> extends ThematicCatalogSnapshot<T> {
  usedFreshRetry: boolean;
  freshRetryOffsets: number[];
}

/**
 * Load a thematic catalog snapshot from one contiguous pass over the pages.
 *
 * A cached pass that is incomplete, invalid or throws (HTTP 503, malformed JSON,
 * timeout on any page) is discarded as a whole and the snapshot is re-read
 * through `readFreshPage` (a different cache key), so the pages of one snapshot
 * always come from a single generation window and never mix cached and fresh
 * cuts. If the fresh pass also fails the loader throws, so ISR revalidation
 * keeps the last valid HTML instead of baking an empty zero page.
 */
export async function loadThematicCatalogSnapshot<T = unknown>(
  deps: ThematicCatalogLoaderDeps<T>,
): Promise<ThematicCatalogLoadResult<T>> {
  const { landingSlug, allowEmpty = false } = deps;

  type PassFailure = { offset: number | null; problem: ThematicCatalogSnapshotError['problem']; error?: unknown };
  type PassResult =
    | { ok: true; first: ThematicCatalogPageLike; rest: ThematicCatalogPageLike[] }
    | { ok: false; failure: PassFailure };

  const readOnce = async (
    reader: (offset: number) => Promise<ThematicCatalogPageLike>,
    offset: number,
  ): Promise<{ page: ThematicCatalogPageLike; error?: unknown }> => {
    try {
      return { page: await reader(offset) };
    } catch (error) {
      return { page: null, error };
    }
  };

  const readPass = async (reader: (offset: number) => Promise<ThematicCatalogPageLike>): Promise<PassResult> => {
    const firstRead = await readOnce(reader, 0);
    if (firstRead.error) {
      return { ok: false, failure: { offset: 0, problem: 'reader-failed', error: firstRead.error } };
    }
    const head = classifyCatalogPage(firstRead.page, { offset: 0 });
    if (!head.ok) return { ok: false, failure: { offset: 0, problem: head.problem } };

    const offsets = plannedCatalogOffsets(head.total, head.limit);
    const rest: ThematicCatalogPageLike[] = [];
    let previousGeneration = head.generatedAt;
    for (const offset of offsets) {
      const pageRead = await readOnce(reader, offset);
      if (pageRead.error) {
        return { ok: false, failure: { offset, problem: 'reader-failed', error: pageRead.error } };
      }
      const classified = classifyCatalogPage(pageRead.page, {
        offset,
        expectedGeneration: head.generatedAt,
        previousGeneration,
      });
      if (!classified.ok) return { ok: false, failure: { offset, problem: classified.problem } };
      if (classified.total !== head.total || classified.limit !== head.limit) {
        return { ok: false, failure: { offset, problem: 'pagination-drift' } };
      }
      previousGeneration = classified.generatedAt;
      rest.push(pageRead.page);
    }
    return { ok: true, first: firstRead.page, rest };
  };

  const snapshotError = (failure: PassFailure): ThematicCatalogSnapshotError => {
    if (failure.error instanceof ThematicCatalogSnapshotError) return failure.error;
    if (failure.problem === 'reader-failed') {
      const message = failure.error instanceof Error ? failure.error.message : String(failure.error);
      return new ThematicCatalogSnapshotError(
        landingSlug,
        failure.offset,
        `Thematic catalog page unavailable for ${landingSlug} (offset ${failure.offset ?? 0}): ${message}`,
        'reader-failed',
      );
    }
    return new ThematicCatalogSnapshotError(
      landingSlug,
      failure.offset,
      `Thematic catalog snapshot rejected for ${landingSlug} (offset ${failure.offset ?? 0}): ${failure.problem}`,
      failure.problem,
    );
  };

  const cachedPass = await readPass(deps.readCachedPage);
  if (!cachedPass.ok) {
    if (allowEmpty) {
      return {
        events: [],
        total: 0,
        generatedAt: null,
        usedFreshRetry: false,
        freshRetryOffsets: [],
      };
    }
    // The whole snapshot is re-read fresh: never assemble one snapshot from a
    // mix of cached pages of one generation and fresh pages of another.
    const freshPass = await readPass(deps.readFreshPage);
    if (!freshPass.ok) throw snapshotError(freshPass.failure);
    const snapshot = buildThematicCatalogSnapshot<T>({
      landingSlug,
      first: freshPass.first,
      rest: freshPass.rest,
      allowEmpty,
    });
    return {
      ...snapshot,
      usedFreshRetry: true,
      freshRetryOffsets: [cachedPass.failure.offset ?? 0],
    };
  }

  const snapshot = buildThematicCatalogSnapshot<T>({
    landingSlug,
    first: cachedPass.first,
    rest: cachedPass.rest,
    allowEmpty,
  });
  return {
    ...snapshot,
    usedFreshRetry: false,
    freshRetryOffsets: [],
  };
}


