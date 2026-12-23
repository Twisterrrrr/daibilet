import type { LandingHtmlStatus } from '@/lib/landing-html-indexability';

/**
 * The sitemap emits a landing URL only when the served HTML says `indexable`.
 * A code-level decision map is not proof of the same generation cut, so the
 * HTML verdict wins:
 *
 *  - `codeIndexable: true` + HTML `noindex` -> URL is dropped (this is the
 *    sitemap/noindex conflict the audit found);
 *  - `codeIndexable: false` + HTML `indexable` -> URL is kept and reported as a
 *    divergence, so a wrong data count never mass-removes live pages;
 *  - `unavailable` (network error, timeout, non-200) -> the whole chunk fails
 *    closed instead of silently shipping a shorter sitemap.
 */

export type LandingGateCandidate = {
  path: string;
  /** Decision computed from catalog data; used for divergence reporting only. */
  codeIndexable: boolean;
};

export type LandingGateDivergence = {
  path: string;
  codeIndexable: boolean;
  htmlStatus: LandingHtmlStatus;
};

export type LandingGateResult = {
  paths: string[];
  /** pathname -> final decision; every emitted path is `true`. */
  decisions: Map<string, boolean>;
  divergences: LandingGateDivergence[];
};

export class LandingSitemapUnavailableError extends Error {
  readonly paths: string[];

  constructor(paths: readonly string[]) {
    super(`Landing sitemap verification unavailable for: ${paths.join(', ')}`);
    this.name = 'LandingSitemapUnavailableError';
    this.paths = [...paths];
  }
}

function normalizeLandingPath(path: string): string {
  const value = String(path || '').trim();
  if (!value) return '';
  const withSlash = value.startsWith('/') ? value : `/${value}`;
  return withSlash.replace(/\/+$/, '') || '/';
}

export function applyLandingHtmlGate(
  candidates: readonly LandingGateCandidate[],
  html: ReadonlyMap<string, { status: LandingHtmlStatus }>,
): LandingGateResult {
  const unavailable: string[] = [];
  const decisions = new Map<string, boolean>();
  const paths: string[] = [];
  const divergences: LandingGateDivergence[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    const path = normalizeLandingPath(candidate.path);
    if (!path || seen.has(path)) continue;
    seen.add(path);

    const status: LandingHtmlStatus = html.get(path)?.status ?? 'unavailable';
    if (status === 'unavailable') {
      unavailable.push(path);
      decisions.set(path, false);
      continue;
    }

    const indexable = status === 'indexable';
    decisions.set(path, indexable);
    if (indexable) paths.push(path);
    if (indexable !== Boolean(candidate.codeIndexable)) {
      divergences.push({ path, codeIndexable: Boolean(candidate.codeIndexable), htmlStatus: status });
    }
  }

  if (unavailable.length) throw new LandingSitemapUnavailableError(unavailable);
  return { paths, decisions, divergences };
}

/** Every emitted landing path must carry an explicit `true` decision. */
export function assertLandingDecisionsCover(
  entries: readonly { url: string }[],
  decisions: ReadonlyMap<string, boolean>,
  landingPaths: ReadonlySet<string>,
): void {
  const offenders = entries
    .map((item) => {
      try {
        return new URL(item.url).pathname.replace(/\/+$/, '') || '/';
      } catch {
        return item.url;
      }
    })
    .filter((path) => landingPaths.has(path) && decisions.get(path) !== true);
  if (offenders.length) {
    throw new Error(`Sitemap contains noindex landing URL: ${offenders.join(', ')}`);
  }
}
