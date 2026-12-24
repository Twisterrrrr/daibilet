/**
 * Open-license photo search helpers (Wikimedia Commons, Openverse, Unsplash,
 * Pexels and the providers in open-photo-providers.mjs).
 *
 * Pure functions only: query building, response parsing, license gate,
 * relevance scoring and SOURCES.md formatting. Network calls live in
 * scripts/find-open-photos.mjs so this module stays unit-testable offline.
 *
 * License policy (data/media/license-policy.json): ALLOW / REVIEW / BLOCK /
 * HOLD. Only ALLOW candidates are shown by default; REVIEW needs a human
 * check and is printed only with includeReview.
 */
import { licenseDecision } from './media-source-registry.mjs';

export { licenseDecision };


const STOPWORDS = new Set([
  // Russian
  'для', 'или', 'что', 'как', 'это', 'этот', 'эта', 'эти', 'где', 'когда', 'кто', 'уже',
  'был', 'была', 'были', 'быть', 'есть', 'нет', 'все', 'всё', 'если', 'так', 'там', 'тут',
  'его', 'ее', 'её', 'их', 'она', 'они', 'оно', 'мы', 'вы', 'вас', 'нам', 'сам',
  'сама', 'сами', 'очень', 'тоже', 'также', 'будет', 'будут', 'можно', 'нужно', 'надо',
  'после', 'перед', 'между', 'через', 'около', 'более', 'менее', 'самый', 'самая', 'самое',
  // Latin
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'these', 'those', 'are', 'was',
  'were', 'not', 'but', 'you', 'your', 'his', 'her', 'its', 'our', 'about', 'into', 'over',
  'under', 'near', 'photo', 'photos', 'image', 'images', 'picture', 'pictures', 'stock',
  'free', 'license', 'licensed', 'high', 'quality', 'resolution', 'jpg', 'jpeg', 'png',
  // Russian generic media words
  'фото', 'фотография', 'фотографии', 'снимок', 'снимки', 'изображение', 'картинка',
]);

/** Lowercase, strip accents/punctuation, return unique content tokens. */
export function tokenize(text) {
  const raw = String(text || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean);
  const out = [];
  const seen = new Set();
  for (const token of raw) {
    if (token.length < 3 || /^\d+$/.test(token)) continue;
    if (STOPWORDS.has(token)) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    out.push(token);
  }
  return out;
}

/**
 * Loose Russian morphology: "город" / "города" / "городе" share the first
 * characters. Falls back to the full token for short words.
 */
function stem(token) {
  return token.length >= 6 ? token.slice(0, token.length - 2) : token;
}

function tokensMatch(a, b) {
  if (a === b) return true;
  const sa = stem(a);
  const sb = stem(b);
  if (sa.length < 4 || sb.length < 4) return false;
  return sa.startsWith(sb.slice(0, 4)) || sb.startsWith(sa.slice(0, 4));
}

/**
 * Build provider search queries from a free-form context string.
 * `extra` queries (CLI --query) are passed through untouched and first.
 */
export function buildSearchQueries(context, extra = []) {
  const queries = [];
  const push = (q) => {
    const value = String(q || '').trim();
    if (value && !queries.some((existing) => existing.toLowerCase() === value.toLowerCase())) {
      queries.push(value);
    }
  };
  for (const q of extra || []) push(q);
  const tokens = tokenize(context);
  // Keep the query short: stock search engines degrade past ~6 keywords.
  push(tokens.slice(0, 6).join(' '));
  return queries.filter(Boolean);
}

/* ------------------------------------------------------------------ */
/* License gate                                                        */
/* ------------------------------------------------------------------ */

/** Normalize a license label/id into a short code used across providers. */
export function normalizeLicenseCode(value) {
  const raw = String(value || '').trim().toLowerCase().replace(/[_\s-]+/g, ' ');
  if (!raw) return '';
  if (raw.startsWith('cc0') || raw === 'zero') return 'cc0';
  if (raw === 'pdm' || raw.startsWith('public domain') || raw === 'pd') return 'pd';
  if (raw.startsWith('cc by')) {
    // NC / ND variants must keep their restriction flags for the license gate.
    if (/\bnc\b/.test(raw) || /\bnd\b/.test(raw)) return raw.replace(/\s+/g, '-');
    if (raw.startsWith('cc by sa')) return 'cc-by-sa';
    return 'cc-by';
  }
  if (raw === 'by sa') return 'cc-by-sa';
  if (raw === 'by') return 'cc-by';
  return raw.replace(/\s+/g, '-');
}

/**
 * True when the license policy returns ALLOW (commercial use and derivatives
 * permitted). Kept as a boolean helper for callers that do not need the full
 * decision object; see licenseDecision() for ALLOW / REVIEW / BLOCK / HOLD.
 */
export function isOpenCommercialLicense(value) {
  return licenseDecision(value).decision === 'ALLOW';
}

/** Human readable license label: "CC0 1.0", "CC BY-SA 4.0", "Unsplash License". */
export function licenseLabel(codeValue, version = '') {
  const code = normalizeLicenseCode(codeValue);
  const suffix = version ? ` ${version}` : '';
  if (code === 'cc0') return `CC0${suffix || ' 1.0'}`;
  if (code === 'pd') return 'Public domain';
  if (code === 'cc-by') return `CC BY${suffix}`.trim();
  if (code === 'cc-by-sa') return `CC BY-SA${suffix}`.trim();
  return String(codeValue || 'Unknown');
}

export const LICENSE_URLS = {
  cc0: 'https://creativecommons.org/publicdomain/zero/1.0/',
  'cc-by': 'https://creativecommons.org/licenses/by/4.0/',
  'cc-by-sa': 'https://creativecommons.org/licenses/by-sa/4.0/',
};

/* ------------------------------------------------------------------ */
/* HTML helpers (Commons extmetadata comes as HTML)                    */
/* ------------------------------------------------------------------ */

const NAMED_ENTITIES = {
  amp: '&',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  nbsp: ' ',
};

export function stripHtml(value) {
  return String(value || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity) => {
      const lower = entity.toLowerCase();
      if (lower.startsWith('#x')) return String.fromCodePoint(parseInt(lower.slice(2), 16));
      if (lower.startsWith('#')) return String.fromCodePoint(parseInt(lower.slice(1), 10));
      return NAMED_ENTITIES[lower] ?? match;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
const COMMONS_IIPROP = 'url|size|mime|extmetadata';
const COMMONS_EXTMETA =
  'LicenseShortName|LicenseUrl|Artist|Credit|ImageDescription|UsageTerms|Attribution';

function commonsImageInfoParams(width) {
  return {
    prop: 'imageinfo',
    iiprop: COMMONS_IIPROP,
    iiurlwidth: String(width),
    iiextmetadatafilter: COMMONS_EXTMETA,
  };
}

/** Wikimedia Commons full-text search over the File: namespace. */
export function commonsSearchUrl({ query, limit = 20, width = 1600 }) {
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    generator: 'search',
    gsrsearch: `${query} filetype:bitmap`,
    gsrnamespace: '6',
    gsrlimit: String(limit),
    ...commonsImageInfoParams(width),
  });
  return `${COMMONS_API}?${params.toString()}`;
}

/** Wikimedia Commons geosearch: photos taken around lat/lon (radius in meters). */
export function commonsGeoSearchUrl({ lat, lon, radius = 10000, limit = 20, width = 1600 }) {
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    generator: 'geosearch',
    ggscoord: `${lat}|${lon}`,
    ggsradius: String(radius),
    ggslimit: String(limit),
    ggsnamespace: '6',
    ...commonsImageInfoParams(width),
  });
  return `${COMMONS_API}?${params.toString()}`;
}

/**
 * Wikimedia Commons title prefix search (`generator=prefixsearch`). Does not
 * touch the CirrusSearch cluster, so it works as a fallback when full-text
 * search answers `cirrussearch-too-busy`.
 */
export function commonsPrefixSearchUrl({ query, limit = 20, width = 1600 }) {
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    generator: 'prefixsearch',
    gpssearch: query,
    gpsnamespace: '6',
    gpslimit: String(limit),
    ...commonsImageInfoParams(width),
  });
  return `${COMMONS_API}?${params.toString()}`;
}

/** Openverse: aggregate CC index (Commons, Flickr, museums). */
export function openverseSearchUrl({ query, limit = 20 }) {
  const params = new URLSearchParams({
    q: query,
    page_size: String(limit),
    license_type: 'commercial,modification',
  });
  return `https://api.openverse.org/v1/images/?${params.toString()}`;
}

export function unsplashSearchUrl({ query, limit = 20 }) {
  const params = new URLSearchParams({
    query,
    per_page: String(limit),
    orientation: 'landscape',
    content_filter: 'high',
  });
  return `https://api.unsplash.com/search/photos?${params.toString()}`;
}

export function pexelsSearchUrl({ query, limit = 20 }) {
  const params = new URLSearchParams({
    query,
    per_page: String(limit),
    orientation: 'landscape',
  });
  return `https://api.pexels.com/v1/search?${params.toString()}`;
}

function commonsLicense(rawLabel, rawUrl) {
  const code = normalizeLicenseCode(rawLabel);
  return {
    code,
    label: rawLabel || 'Unknown',
    url: rawUrl || LICENSE_URLS[code] || '',
  };
}

/** Parse a Commons imageinfo response into candidates (geo flag kept). */
export function parseCommonsResponse(json, { geo = false } = {}) {
  const pages = json?.query?.pages;
  const list = Array.isArray(pages) ? pages : pages ? Object.values(pages) : [];
  const out = [];
  for (const page of list) {
    const info = Array.isArray(page?.imageinfo) ? page.imageinfo[0] : null;
    if (!info || !info.url) continue;
    const meta = info.extmetadata || {};
    const licenseRaw = stripHtml(
      meta.LicenseShortName?.value || meta.UsageTerms?.value || meta.License?.value || '',
    );
    const title = String(page.title || '').replace(/^File:/i, '');
    out.push({
      id: `commons:${page.pageid ?? title}`,
      source: 'commons',
      provider: 'Wikimedia Commons',
      title: stripHtml(title),
      author: stripHtml(meta.Artist?.value || meta.Credit?.value || ''),
      license: commonsLicense(licenseRaw, meta.LicenseUrl?.value || ''),
      landingUrl: info.descriptionurl || `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(title)}`,
      directUrl: info.thumburl || info.url,
      originalUrl: info.url,
      width: info.width || info.thumbwidth || 0,
      height: info.height || info.thumbheight || 0,
      mime: info.mime || '',
      description: stripHtml(meta.ImageDescription?.value || '').slice(0, 500),
      geo: Boolean(geo),
    });
  }
  return out;
}

/** Parse an Openverse /v1/images response into candidates. */
export function parseOpenverseResponse(json) {
  const results = Array.isArray(json?.results) ? json.results : [];
  return results.map((r) => {
    const code = normalizeLicenseCode(r.license);
    const tags = (r.tags || []).map((t) => (typeof t === 'string' ? t : t?.name || '')).filter(Boolean);
    return {
      id: `openverse:${r.id}`,
      source: 'openverse',
      provider: r.provider || r.source || 'Openverse',
      title: stripHtml(r.title || ''),
      author: String(r.creator || ''),
      license: {
        code,
        label: licenseLabel(r.license, r.license_version),
        url: r.license_url || LICENSE_URLS[code] || '',
      },
      landingUrl: r.foreign_landing_url || '',
      directUrl: r.url || '',
      originalUrl: r.url || '',
      width: r.width || 0,
      height: r.height || 0,
      mime: r.filetype ? `image/${r.filetype}` : '',
      description: tags.join(', '),
      tags,
      geo: false,
    };
  });
}

/** Parse an Unsplash /search/photos response into candidates. */
export function parseUnsplashResponse(json) {
  const results = Array.isArray(json?.results) ? json.results : [];
  return results.map((p) => ({
    id: `unsplash:${p.id}`,
    source: 'unsplash',
    provider: 'Unsplash',
    title: stripHtml(p.description || p.alt_description || ''),
    author: String(p.user?.name || ''),
    license: {
      code: 'unsplash',
      label: 'Unsplash License',
      url: 'https://unsplash.com/license',
    },
    landingUrl: p.links?.html || `https://unsplash.com/photos/${p.id}`,
    directUrl: p.urls?.raw || p.urls?.full || p.urls?.regular || '',
    originalUrl: p.urls?.raw || '',
    width: p.width || 0,
    height: p.height || 0,
    mime: 'image/jpeg',
    description: (p.tags || []).map((t) => t.title || '').join(', '),
    tags: (p.tags || []).map((t) => t.title || '').filter(Boolean),
    geo: false,
  }));
}

/** Parse a Pexels /v1/search response into candidates. */
export function parsePexelsResponse(json) {
  const photos = Array.isArray(json?.photos) ? json.photos : [];
  return photos.map((p) => ({
    id: `pexels:${p.id}`,
    source: 'pexels',
    provider: 'Pexels',
    title: stripHtml(p.alt || ''),
    author: String(p.photographer || ''),
    license: {
      code: 'pexels',
      label: 'Pexels License',
      url: 'https://www.pexels.com/license/',
    },
    landingUrl: p.url || '',
    directUrl: p.src?.original || p.src?.large2x || p.src?.large || '',
    originalUrl: p.src?.original || '',
    width: p.width || 0,
    height: p.height || 0,
    mime: 'image/jpeg',
    description: stripHtml(p.alt || ''),
    geo: false,
  }));
}

/* ------------------------------------------------------------------ */
/* Relevance scoring + ranking                                         */
/* ------------------------------------------------------------------ */

/** All searchable text of a candidate. */
export function candidateText(candidate) {
  return [candidate?.title || '', candidate?.description || '', (candidate?.tags || []).join(' ')]
    .join(' ')
    .trim();
}

/**
 * Relevance score 0..120: keyword overlap with the context (0..100) plus a
 * small bonus when the photo came from a geo lookup around the place.
 */
export function scoreCandidate(candidate, tokens) {
  const geoBonus = candidate?.geo ? 20 : 0;
  if (!tokens || !tokens.length) return geoBonus;
  const pool = tokenize(candidateText(candidate));
  if (!pool.length) return geoBonus;
  let hits = 0;
  for (const token of tokens) {
    if (pool.some((p) => tokensMatch(token, p))) hits += 1;
  }
  return Math.round((hits / tokens.length) * 100) + geoBonus;
}

function candidateArea(candidate) {
  return (candidate.width || 0) * (candidate.height || 0);
}

function dedupeKey(candidate) {
  return String(candidate.landingUrl || candidate.directUrl || '')
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?/, '')
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '');
}

/**
 * Filter (license decision, size, landscape), dedupe and sort by relevance.
 * Openverse re-indexes Commons files, so the dedupe key is the landing URL;
 * a second key covers same-title/same-size re-uploads.
 *
 * License decisions: BLOCK and HOLD are always dropped; REVIEW (PastVu,
 * Flickr Commons, source-owned licenses) is kept only with includeReview.
 * Photos with unknown dimensions (width = 0) are not dropped by minWidth.
 */
export function rankCandidates(
  candidates,
  tokens,
  { minWidth = 800, landscape = true, requireOpenLicense = true, includeReview = false } = {},
) {
  const seenUrl = new Set();
  const seenTitle = new Set();
  const ranked = [];
  for (const candidate of candidates || []) {
    if (!candidate || !candidate.directUrl) continue;
    const decision = licenseDecision(candidate.license?.label || candidate.license?.code || '');
    if (requireOpenLicense) {
      if (decision.decision === 'BLOCK' || decision.decision === 'HOLD') continue;
      if (decision.decision === 'REVIEW' && !includeReview) continue;
    }
    if (minWidth && candidate.width && candidate.width < minWidth) continue;
    if (landscape && candidate.width && candidate.height && candidate.height >= candidate.width) {
      continue;
    }
    const urlKey = dedupeKey(candidate);
    // Commons titles end with ".jpg", Openverse re-uses the same title without
    // the extension - normalize before comparing same-title/same-size uploads.
    const titleKey = `${String(candidate.title || '')
      .toLowerCase()
      .replace(/\.(jpe?g|png|webp|tiff?)$/, '')
      .trim()}|${candidate.width || 0}x${candidate.height || 0}`;
    if ((urlKey && seenUrl.has(urlKey)) || seenTitle.has(titleKey)) continue;
    if (urlKey) seenUrl.add(urlKey);
    seenTitle.add(titleKey);
    ranked.push({
      ...candidate,
      decision: decision.decision,
      decision_reason: decision.reason,
      score: scoreCandidate(candidate, tokens),
    });
  }
  ranked.sort(
    (a, b) =>
      b.score - a.score ||
      Number(a.decision !== 'ALLOW') - Number(b.decision !== 'ALLOW') ||
      candidateArea(b) - candidateArea(a),
  );
  return ranked;
}

/* ------------------------------------------------------------------ */
/* Output formatting                                                   */
/* ------------------------------------------------------------------ */

/** SOURCES.md bullet lines ready to paste under "## City hub photographs". */
export function formatSourcesMarkdown(candidates, { slug = '', limit = 10 } = {}) {
  const lines = [];
  (candidates || []).slice(0, limit).forEach((candidate, index) => {
    const suffix = index === 0 ? '' : `-${index + 1}`;
    const file = `${slug || 'photo'}${suffix}.jpg`;
    const title = String(candidate.title || 'Untitled').replace(/[[\]]/g, '');
    const author = candidate.author ? `, author ${candidate.author}` : '';
    lines.push(`- \`${file}\` - [${title}](${candidate.landingUrl})${author}, ${candidate.license.label}.`);
  });
  return lines.join('\n');
}

/**
 * Hero-slot shape gate (>=800x600, horizontal, aspect 1.2-2.2). Mirrors
 * scripts/lib/hero-photo-check.js assessHeroPhoto() - kept inline because
 * that module is ESM .js inside a CommonJS scripts/lib, so importing it from
 * an .mjs entrypoint prints MODULE_TYPELESS_PACKAGE_JSON on every run.
 */
export function passesHeroGate(candidate) {
  const width = candidate?.width || 0;
  const height = candidate?.height || 0;
  if (width < 800 || height < 600) return false;
  if (height >= width) return false;
  const ratio = width / height;
  return ratio >= 1.2 && ratio <= 2.2;
}

/** Compact markdown table for terminal output. */
export function renderMarkdownTable(candidates) {
  if (!candidates || !candidates.length) return 'No candidates.';
  const rows = candidates.map((c, i) => {
    const title = String(c.title || '').replace(/\|/g, '/').slice(0, 60);
    const author = String(c.author || '-').replace(/\|/g, '/').slice(0, 30);
    const size = `${c.width || '?'}x${c.height || '?'}`;
    return `| ${i + 1} | ${c.source} | [${title}](${c.landingUrl}) | ${author} | ${c.license.label} | ${size} | ${c.score} | ${c.decision || '-'} |`;
  });
  return [
    '| # | source | title | author | license | size | score | decision |',
    '|---|---|---|---|---|---|---|---|',
    ...rows,
  ].join('\n');
}

