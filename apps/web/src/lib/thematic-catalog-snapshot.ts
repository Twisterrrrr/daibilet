/**
 * Guard for thematic landing catalog snapshots (new-year / concerts-genre / family-kids).
 *
 * Incident 2026-12-22: during the 17:50 web build the first geo page of every
 * theme (`/novyj-god/moscow`, `/kontserty/moscow`, `/detyam-i-semyam/moscow`)
 * received a null/empty API page. `fetchCatalogSnapshot` silently returned an
 * empty snapshot (`total: 0`, `generatedAt: null`), so the ISR prerender baked
 * "0 программ" together with `robots: noindex` and kept serving it stale.
 *
 * These pure helpers make an unusable page an explicit error, so it is neither
 * cached nor rendered as an empty zero page.
 */

export class ThematicCatalogSnapshotError extends Error {
  readonly landingSlug: string;
  readonly offset: number | null;

  constructor(landingSlug: string, offset: number | null, message?: string) {
    super(
      message ||
        `Thematic catalog snapshot unavailable for ${landingSlug}${
          offset == null ? '' : ` (offset ${offset})`
        }`,
    );
    this.name = 'ThematicCatalogSnapshotError';
    this.landingSlug = landingSlug;
    this.offset = offset;
  }
}

export type ThematicCatalogPageLike =
  | {
      items?: unknown[] | null;
      total?: number | string | null;
      limit?: number | string | null;
      hasMore?: boolean | null;
      generatedAt?: string | null;
    }
  | null
  | undefined;

export const DEFAULT_THEMATIC_PAGE_SIZE = 200;

/**
 * A page is usable when it is a real API response: `items` is an array and the
 * payload carries at least one signal of a real catalog response (`generatedAt`
 * timestamp, positive `total`, or at least one item). `null`, `{}` and objects
 * without `items` are treated as unusable.
 */
export function isUsableCatalogPage(page: unknown): boolean {
  if (!page || typeof page !== 'object' || Array.isArray(page)) return false;
  const candidate = page as { items?: unknown; total?: unknown; generatedAt?: unknown };
  if (!Array.isArray(candidate.items)) return false;
  const items = candidate.items as unknown[];
  const hasGeneratedAt = typeof candidate.generatedAt === 'string' && candidate.generatedAt.trim() !== '';
  const total = Number(candidate.total);
  return hasGeneratedAt || (Number.isFinite(total) && total > 0) || items.length > 0;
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
 * Build a catalog snapshot from the first page and the following pages.
 * Throws ThematicCatalogSnapshotError for a null/empty/malformed page unless
 * `allowEmpty` (CI fixture build) is explicitly enabled.
 */
export function buildThematicCatalogSnapshot<T = unknown>(
  input: BuildThematicCatalogSnapshotInput<T>,
): ThematicCatalogSnapshot<T> {
  const { landingSlug, first, allowEmpty = false } = input;
  const pages = Array.isArray(input.rest) ? input.rest : [];

  if (!isUsableCatalogPage(first)) {
    if (allowEmpty) return { events: [], total: 0, generatedAt: null };
    throw new ThematicCatalogSnapshotError(landingSlug, 0);
  }

  const head = first as {
    items?: T[] | null;
    total?: number | string | null;
    limit?: number | string | null;
    generatedAt?: string | null;
  };
  const events: T[] = [...(Array.isArray(head.items) ? head.items : [])];
  const total = Number(head.total) || events.length;
  const pageSize = Number(head.limit) || DEFAULT_THEMATIC_PAGE_SIZE;
  const offsets = plannedCatalogOffsets(total, pageSize);

  if (pages.length !== offsets.length && !allowEmpty) {
    throw new ThematicCatalogSnapshotError(
      landingSlug,
      null,
      `Thematic catalog snapshot pagination mismatch for ${landingSlug}: expected ${offsets.length} pages, got ${pages.length}`,
    );
  }

  for (let index = 0; index < offsets.length; index += 1) {
    const page = pages[index];
    if (!isUsableCatalogPage(page)) {
      if (allowEmpty) continue;
      throw new ThematicCatalogSnapshotError(landingSlug, offsets[index]);
    }
    const items = (page as { items?: T[] | null }).items;
    if (Array.isArray(items)) events.push(...items);
  }

  return {
    events,
    total,
    generatedAt: typeof head.generatedAt === 'string' && head.generatedAt.trim() !== '' ? head.generatedAt : null,
  };
}

export interface ThematicCatalogLoaderDeps<T = unknown> {
  landingSlug: string;
  /** CI fixture build: empty snapshot is allowed instead of throwing. */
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
 * Load a thematic catalog snapshot page by page.
 *
 * A cached page that is missing, null/{} or throws ThematicCatalogSnapshotError
 * is retried through `readFreshPage` (a different cache key), never re-read from
 * the same cache entry; `freshRetryOffsets` records what was retried.
 */
export async function loadThematicCatalogSnapshot<T = unknown>(
  deps: ThematicCatalogLoaderDeps<T>,
): Promise<ThematicCatalogLoadResult<T>> {
  const { landingSlug, allowEmpty = false } = deps;
  const freshRetryOffsets: number[] = [];

  const readPage = async (offset: number): Promise<ThematicCatalogPageLike> => {
    let cached: ThematicCatalogPageLike;
    try {
      cached = await deps.readCachedPage(offset);
    } catch (error) {
      if (allowEmpty || !(error instanceof ThematicCatalogSnapshotError)) throw error;
      freshRetryOffsets.push(offset);
      return deps.readFreshPage(offset);
    }
    if (!allowEmpty && !isUsableCatalogPage(cached)) {
      freshRetryOffsets.push(offset);
      return deps.readFreshPage(offset);
    }
    return cached;
  };

  const first = await readPage(0);
  if (!first || !isUsableCatalogPage(first)) {
    if (allowEmpty) {
      return {
        events: [],
        total: 0,
        generatedAt: null,
        usedFreshRetry: freshRetryOffsets.length > 0,
        freshRetryOffsets,
      };
    }
    throw new ThematicCatalogSnapshotError(landingSlug, 0);
  }

  const head = first as { items?: T[] | null; total?: number | string | null; limit?: number | string | null };
  const total = Number(head.total) || (Array.isArray(head.items) ? head.items.length : 0);
  const pageSize = Number(head.limit) || DEFAULT_THEMATIC_PAGE_SIZE;
  const offsets = plannedCatalogOffsets(total, pageSize);
  const rest: ThematicCatalogPageLike[] = [];
  for (const offset of offsets) {
    rest.push(await readPage(offset));
  }

  const snapshot = buildThematicCatalogSnapshot<T>({ landingSlug, first, rest, allowEmpty });
  return {
    ...snapshot,
    usedFreshRetry: freshRetryOffsets.length > 0,
    freshRetryOffsets,
  };
}

