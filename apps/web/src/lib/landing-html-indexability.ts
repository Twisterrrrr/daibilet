/**
 * Landing sitemap contract: the sitemap must agree with the HTML the site
 * actually serves. A code-level decision map is not proof of identity between
 * generations (Next Full Route Cache, ISR and the XML cache expire separately),
 * so the served document — robots, canonical and the rendered H1 shell — is the
 * authority for landing inclusion.
 *
 * Independent QA (2026-12-22) added two fail-closed rules:
 *  - a canonical on a foreign origin with the same path is NOT self-canonical;
 *  - every `robots` meta counts: a second `noindex` tag wins over an earlier
 *    `index` tag.
 */

export type LandingHtmlStatus = 'indexable' | 'noindex' | 'unavailable';

export type LandingHtmlVerdict = {
  status: LandingHtmlStatus;
  /** Raw `robots` meta content, or '' when the tag is absent. */
  robots: string;
  /** Pathname from `rel="canonical"`, or null when absent/unparseable. */
  canonicalPath: string | null;
  reason: string;
};

function readAttribute(tag: string, name: string): string | null {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:["']([^"']*)["']|([^\\s>]+))`, 'i').exec(tag);
  if (!match) return null;
  return match[1] ?? match[2] ?? '';
}

/** Every `<meta name="robots">` content in document order. */
export function readRobotsMetas(html: string): string[] {
  const values: string[] = [];
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const name = (readAttribute(tag, 'name') || '').trim().toLowerCase();
    if (name !== 'robots') continue;
    values.push(readAttribute(tag, 'content') ?? '');
  }
  return values;
}

/** First `robots` meta content, or null when the tag is absent. */
export function readRobotsMeta(html: string): string | null {
  return readRobotsMetas(html)[0] ?? null;
}

export function readCanonicalHref(html: string): string | null {
  for (const tag of html.match(/<link\b[^>]*>/gi) || []) {
    const rel = (readAttribute(tag, 'rel') || '').trim();
    if (!/(^|\s)canonical(\s|$)/i.test(rel)) continue;
    return readAttribute(tag, 'href');
  }
  return null;
}

function normalizePathname(value: string): string {
  const trimmed = String(value || '').trim();
  if (!trimmed) return '';
  try {
    return new URL(trimmed, 'https://daibilet.ru').pathname.replace(/\/+$/, '') || '/';
  } catch {
    return trimmed.replace(/\/+$/, '') || '/';
  }
}

function normalizeOrigin(value: string): string | null {
  const trimmed = String(value || '').trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    return `${url.protocol}//${url.host}`.toLowerCase();
  } catch {
    return null;
  }
}

export function hasRenderedHeading(html: string): boolean {
  const match = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  if (!match) return false;
  const text = match[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > 0;
}

export function isIndexRobots(robots: string): boolean {
  const value = String(robots || '').toLowerCase();
  if (!value.trim()) return false;
  if (/(^|[\s,])noindex([\s,]|$)/.test(value)) return false;
  if (/(^|[\s,])none([\s,]|$)/.test(value)) return false;
  return /(^|[\s,])index([\s,]|$)/.test(value);
}

/** A page is indexable only when every robots meta allows it. */
export function isIndexRobotsList(values: readonly string[]): boolean {
  if (!values.length) return false;
  if (values.some((value) => /(^|[\s,])(noindex|none)([\s,]|$)/i.test(value))) return false;
  return values.some((value) => isIndexRobots(value));
}

/**
 * Decide from the served HTML whether a landing URL may be listed in the
 * sitemap. Fails closed: a missing robots tag, any `noindex` robots tag, a
 * missing/foreign canonical (path or origin) or an unrendered H1 shell all
 * resolve to `noindex`.
 */
export function decideLandingHtmlIndexability(input: {
  path: string;
  /** Origin the HTML was fetched from; canonical must point at the same origin. */
  origin: string;
  html: string;
}): LandingHtmlVerdict {
  const html = String(input.html || '');
  const robotsValues = readRobotsMetas(html);
  const robots = robotsValues.join(', ');
  const canonicalHref = readCanonicalHref(html) || '';
  const canonicalPath = normalizePathname(canonicalHref) || null;
  const expectedPath = normalizePathname(input.path);
  const expectedOrigin = normalizeOrigin(input.origin);

  if (!hasRenderedHeading(html)) {
    return { status: 'noindex', robots, canonicalPath, reason: 'missing-h1' };
  }
  if (!robotsValues.length) {
    return { status: 'noindex', robots: '', canonicalPath, reason: 'missing-robots' };
  }
  if (!isIndexRobotsList(robotsValues)) {
    return { status: 'noindex', robots, canonicalPath, reason: 'robots-noindex' };
  }
  if (!canonicalPath) {
    return { status: 'noindex', robots, canonicalPath, reason: 'missing-canonical' };
  }
  let canonicalOrigin: string | null = null;
  let canonicalUrl: URL | null = null;
  try {
    canonicalUrl = new URL(canonicalHref);
    canonicalOrigin = normalizeOrigin(canonicalUrl.origin);
  } catch {
    canonicalOrigin = null;
  }
  if (!expectedOrigin || !canonicalOrigin || canonicalOrigin !== expectedOrigin) {
    return { status: 'noindex', robots, canonicalPath, reason: 'canonical-origin-mismatch' };
  }
  if (canonicalPath !== expectedPath) {
    return { status: 'noindex', robots, canonicalPath, reason: 'canonical-mismatch' };
  }
  // QA 2026-12-22: a canonical with a query or hash (e.g. `?page=2`) is a
  // different URL even when the pathname matches the expected landing path.
  if (canonicalUrl && (canonicalUrl.search !== '' || canonicalUrl.hash !== '')) {
    return { status: 'noindex', robots, canonicalPath, reason: 'canonical-query-mismatch' };
  }
  return { status: 'indexable', robots, canonicalPath, reason: 'index' };
}
