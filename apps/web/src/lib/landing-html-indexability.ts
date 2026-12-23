/**
 * Landing sitemap contract: the sitemap must agree with the HTML the site
 * actually serves. A code-level decision map is not proof of identity between
 * generations (Next Full Route Cache, ISR and the XML cache expire separately),
 * so the served document — robots, canonical and the rendered H1 shell — is the
 * authority for landing inclusion.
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
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  if (!match) return null;
  return match[1] ?? match[2] ?? match[3] ?? '';
}

export function readRobotsMeta(html: string): string | null {
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const name = (readAttribute(tag, 'name') || '').trim().toLowerCase();
    if (name !== 'robots') continue;
    return readAttribute(tag, 'content') ?? '';
  }
  return null;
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

/**
 * Decide from the served HTML whether a landing URL may be listed in the sitemap.
 * Fails closed: a missing robots tag, a missing/foreign canonical or an unrendered
 * H1 shell all resolve to `noindex`.
 */
export function decideLandingHtmlIndexability(input: { path: string; html: string }): LandingHtmlVerdict {
  const html = String(input.html || '');
  const robots = readRobotsMeta(html);
  const canonicalPath = normalizePathname(readCanonicalHref(html) || '') || null;
  const expectedPath = normalizePathname(input.path);

  if (!hasRenderedHeading(html)) {
    return { status: 'noindex', robots: robots ?? '', canonicalPath, reason: 'missing-h1' };
  }
  if (robots == null) {
    return { status: 'noindex', robots: '', canonicalPath, reason: 'missing-robots' };
  }
  if (!isIndexRobots(robots)) {
    return { status: 'noindex', robots, canonicalPath, reason: 'robots-noindex' };
  }
  if (!canonicalPath) {
    return { status: 'noindex', robots, canonicalPath, reason: 'missing-canonical' };
  }
  if (canonicalPath !== expectedPath) {
    return { status: 'noindex', robots, canonicalPath, reason: 'canonical-mismatch' };
  }
  return { status: 'indexable', robots, canonicalPath, reason: 'index' };
}
