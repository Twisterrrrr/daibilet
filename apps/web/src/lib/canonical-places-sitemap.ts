import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

const pathPattern = /^\/places\/[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
const digestPattern = /^[0-9a-f]{64}$/;
const fileLimit = 2 * 1024 * 1024;
const schema = 'canonical-places-sitemap-v1';
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const integer = (value: number) => Number.isSafeInteger(value) && value >= 0;

export type VerifiedPlaceRoute = {
  requestedPath: string; canonicalPath: string; status: number; redirected: boolean;
  publishedEditorial: boolean; indexable: boolean; lastmod?: string;
};

// Offline only. Input is an independently verified renderer/content inventory,
// never a slug assembled from a Place/Venue table or a legacy sitemap entry.
export function renderVerifiedPlacesXml(origin: string, records: readonly VerifiedPlaceRoute[]) {
  const parsed = new URL(origin);
  if (parsed.protocol !== 'https:' || parsed.origin !== origin || records.length > 10000) {
    throw new Error('Invalid Places source scope');
  }
  const unique = new Set<string>(), rows: string[] = [];
  for (const record of records) {
    if (record.publishedEditorial !== true || record.indexable !== true) continue;
    if (record.redirected !== false || record.status !== 200 || !pathPattern.test(record.requestedPath) ||
      record.canonicalPath !== record.requestedPath || unique.has(record.requestedPath)) {
      throw new Error('Ineligible or ambiguous canonical Places PDP');
    }
    unique.add(record.requestedPath);
    if (record.lastmod && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(record.lastmod) ||
      new Date(record.lastmod).toISOString() !== record.lastmod)) throw new Error('Untrusted Places lastmod');
    rows.push(['  <url>', `    <loc>${origin}${record.requestedPath}</loc>`,
      ...(record.lastmod ? [`    <lastmod>${record.lastmod}</lastmod>`] : []), '  </url>'].join('\n'));
  }
  if (!rows.length) throw new Error('No verified canonical Places PDPs');
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    + rows.join('\n') + '\n</urlset>\n';
}

async function bounded(path: string, limit: number): Promise<Buffer> {
  const f = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = await f.stat();
    if (!before.isFile() || before.size <= 0 || before.size > limit) throw new Error('Invalid Places file');
    const contents = Buffer.alloc(before.size + 1);
    let offset = 0;
    while (offset < contents.length) {
      const { bytesRead } = await f.read(contents, offset, contents.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== before.size) throw new Error('Places file changed');
    return contents.subarray(0, before.size);
  } finally { await f.close(); }
}

export async function readVerifiedPlacesXml(input: {
  dir: string; authority: string; scope: string; origin: string; clock?: () => number;
}) {
  try {
    const { dir, authority, scope, origin, clock = Date.now } = input;
    if (!isAbsolute(dir) || !isAbsolute(authority) || !/^[A-Za-z0-9_-]{1,96}$/.test(scope)) return null;
    const receipt = await bounded(authority, 8192);
    const r = JSON.parse(receipt.toString('utf8'));
    if (r?.schema !== schema || r.scope !== scope || r.origin !== origin ||
      ![r.inputsSha256, r.xmlSha256].every(x => typeof x === 'string' && digestPattern.test(x)) ||
      ![r.validFrom, r.validUntil, r.bytes, r.count].every(integer) ||
      r.validUntil <= r.validFrom || r.validUntil - r.validFrom > 900000 ||
      r.bytes <= 0 || r.bytes > fileLimit || r.count <= 0 || r.count > 10000) return null;
    const start = clock();
    if (start < r.validFrom || start >= r.validUntil) return null;
    const xml = await bounded(join(dir, r.xmlSha256 + '.xml'), fileLimit);
    if (xml.length !== r.bytes || digest(xml) !== r.xmlSha256) return null;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(xml);
    const locs = [...text.matchAll(/<loc>([^<>]+)<\/loc>/g)].map(match => match[1]);
    if (!text.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n') ||
      !text.endsWith('</urlset>\n') || /<!DOCTYPE|<!ENTITY/i.test(text) ||
      locs.length !== r.count || [...text.matchAll(/<url>/g)].length !== r.count ||
      new Set(locs).size !== r.count ||
      !locs.every(loc => loc.startsWith(origin + '/') && pathPattern.test(loc.slice(origin.length)))) return null;
    if (!receipt.equals(await bounded(authority, 8192))) return null;
    const end = clock(), remaining = Math.floor((r.validUntil - end) / 1000);
    if (end < r.validFrom || remaining <= 0) return null;
    return { xml, remaining };
  } catch {
    return null;
  }
}

export function loadCanonicalPlacesMap(origin: string) {
  if (process.env.DAIBILET_CANONICAL_PLACES_SITEMAP !== '1') return Promise.resolve(null);
  return readVerifiedPlacesXml({
    dir: process.env.DAIBILET_CANONICAL_PLACES_SITEMAP_DIR ?? '',
    authority: process.env.DAIBILET_CANONICAL_PLACES_SITEMAP_AUTHORITY ?? '',
    scope: process.env.DAIBILET_CANONICAL_PLACES_SITEMAP_SCOPE ?? '',
    origin,
  });
}

export async function canonicalPlacesMapResponse(origin: string) {
  const result = await loadCanonicalPlacesMap(origin);
  const contentType = 'application/xml; charset=utf-8';
  return result
    ? new Response(Uint8Array.from(result.xml), {
      headers: { 'Content-Type': contentType, 'Cache-Control': 'public, s-maxage=' + Math.min(300, result.remaining) + ', must-revalidate' },
    })
    : new Response('Sitemap temporarily unavailable', {
      status: 503, headers: { 'Content-Type': contentType, 'Cache-Control': 'no-store' },
    });
}
export function selectPlacesSitemapIndex(stock: string, origin: string, ready: boolean) {
  if (!ready) return stock;
  return stock.replace('<loc>' + origin + '/sitemaps/venues.xml</loc>',
    '<loc>' + origin + '/sitemaps/places.xml</loc>');
}
