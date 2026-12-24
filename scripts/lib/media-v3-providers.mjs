/**
 * MEDIA.OPEN-SEARCH.V3 adapters beyond the PR #228 set.
 *
 * New structured sources (verified 2026-12-24, no API key):
 *   - Wikidata resolver: exact item -> P18 image (File:) + P373 Commons category
 *   - Wikimedia Commons category search (generator=categorymembers)
 *   - Art Institute of Chicago, Cleveland Museum of Art, Wellcome Collection
 *
 * Disabled / key-gated (documented in docs/reports/2026 audit):
 *   - Met Museum search API answers HTTP 410 Gone (objects/1 still works)
 *   - Geograph syndicator requires a key
 *   - Smithsonian, DigitaltMuseum, NYPL require keys
 */
import { parseCommonsResponse, stripHtml } from './open-photo-search.mjs';

const WD_API = 'https://www.wikidata.org/w/api.php';
const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';

/* ------------------------------------------------------------------ */
/* Wikidata: resolve item + structured image / category                */
/* ------------------------------------------------------------------ */

export function wikidataSearchUrl(query, limit = 5) {
  const params = new URLSearchParams({
    action: 'wbsearchentities',
    search: query,
    language: 'ru',
    uselang: 'ru',
    type: 'item',
    limit: String(limit),
    format: 'json',
  });
  return `${WD_API}?${params.toString()}`;
}

export function wikidataEntityUrl(qid) {
  const params = new URLSearchParams({
    action: 'wbgetentities',
    ids: qid,
    props: 'claims|labels|descriptions',
    languages: 'ru|en',
    format: 'json',
  });
  return `${WD_API}?${params.toString()}`;
}

function claimValues(entity, property) {
  const claims = entity?.claims?.[property] || [];
  return claims
    .map((claim) => claim?.mainsnak?.datavalue?.value)
    .filter((value) => value !== undefined && value !== null);
}

/** Extract structured identity data from a Wikidata entity. */
export function parseWikidataEntity(entity) {
  return {
    qid: entity?.id || '',
    labelRu: entity?.labels?.ru?.value || '',
    labelEn: entity?.labels?.en?.value || '',
    description: entity?.descriptions?.ru?.value || entity?.descriptions?.en?.value || '',
    imageFile: claimValues(entity, 'P18')[0] || '',
    commonsCategory: claimValues(entity, 'P373')[0] || '',
    coords: claimValues(entity, 'P625')[0] || null,
    instanceOf: claimValues(entity, 'P31').map((v) => v?.id || '').filter(Boolean),
  };
}

/**
 * Resolve a place to a Wikidata item. Rejects candidates whose coordinates are
 * farther than maxDistanceKm from the PDP coordinates (guards against namesakes).
 */
export async function resolveWikidata(ctx, place, { maxDistanceKm = 25 } = {}) {
  const query = place.name || place.englishName;
  if (!query) return null;
  const search = await ctx.fetchJson(wikidataSearchUrl(query));
  const hits = search?.search || [];
  for (const hit of hits.slice(0, 3)) {
    const entityJson = await ctx.fetchJson(wikidataEntityUrl(hit.id));
    const parsed = parseWikidataEntity(entityJson?.entities?.[hit.id]);
    if (place.lat !== undefined && place.lon !== undefined && parsed.coords) {
      const dist = ctx.distance(
        { lat: place.lat, lon: place.lon },
        { lat: parsed.coords.latitude, lon: parsed.coords.longitude },
      );
      if (dist !== null && dist > maxDistanceKm) continue;
    }
    if (!parsed.imageFile && !parsed.commonsCategory) continue;
    return parsed;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Wikimedia Commons: image file + category members                    */
/* ------------------------------------------------------------------ */

export function commonsFileUrl(fileName, width = 1600) {
  const title = String(fileName).startsWith('File:') ? fileName : `File:${fileName}`;
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    titles: title,
    prop: 'imageinfo',
    iiprop: 'url|size|mime|extmetadata',
    iiurlwidth: String(width),
    iiextmetadatafilter: 'LicenseShortName|LicenseUrl|Artist|Credit|ImageDescription|UsageTerms',
  });
  return `${COMMONS_API}?${params.toString()}`;
}

export function commonsCategoryUrl(category, limit = 20, width = 1600) {
  const title = String(category).startsWith('Category:') ? category : `Category:${category}`;
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    generator: 'categorymembers',
    gcmtitle: title,
    gcmtype: 'file',
    gcmlimit: String(limit),
    prop: 'imageinfo',
    iiprop: 'url|size|mime|extmetadata',
    iiurlwidth: String(width),
    iiextmetadatafilter: 'LicenseShortName|LicenseUrl|Artist|Credit|ImageDescription|UsageTerms',
  });
  return `${COMMONS_API}?${params.toString()}`;
}

/** Candidates from the P18 file of a resolved Wikidata item (identity MATCH). */
export async function fetchWikidataImage(ctx, wikidata) {
  if (!wikidata?.imageFile) return [];
  const json = await ctx.fetchJson(commonsFileUrl(wikidata.imageFile));
  return parseCommonsResponse(json).map((candidate) => ({
    ...candidate,
    identity_hint: 'wikidata_p18',
    wikidata_qid: wikidata.qid,
  }));
}

/** Candidates from the Commons category bound to the Wikidata item (MATCH). */
export async function fetchCommonsCategory(ctx, wikidata, limit = 20) {
  if (!wikidata?.commonsCategory) return [];
  const json = await ctx.fetchJson(commonsCategoryUrl(wikidata.commonsCategory, limit));
  return parseCommonsResponse(json, { geo: false }).map((candidate) => ({
    ...candidate,
    identity_hint: 'commons_category',
    wikidata_qid: wikidata.qid,
  }));
}

/* ------------------------------------------------------------------ */
/* Art Institute of Chicago (no key)                                   */
/* ------------------------------------------------------------------ */

export function aicSearchUrl({ query, limit = 10 }) {
  const params = new URLSearchParams({
    q: query,
    limit: String(limit),
    fields: 'id,title,image_id,artist_display,is_public_domain,date_display',
  });
  return `https://api.artic.edu/api/v1/artworks/search?${params.toString()}`;
}

export function parseAicResponse(json) {
  const data = Array.isArray(json?.data) ? json.data : [];
  return data
    .filter((item) => item.image_id)
    .map((item) => ({
      id: `aic:${item.id}`,
      original_id: `aic:${item.id}`,
      source: 'aic',
      provider: 'Art Institute of Chicago',
      title: stripHtml(item.title || ''),
      author: stripHtml(String(item.artist_display || '').split('\n')[0] || ''),
      license: item.is_public_domain
        ? { code: 'cc0', label: 'CC0', url: 'https://www.artic.edu/open-access' }
        : { code: 'individual', label: 'source license: AIC (check rights)', url: 'https://www.artic.edu/open-access' },
      landingUrl: `https://www.artic.edu/artworks/${item.id}`,
      directUrl: `https://www.artic.edu/iiif/2/${item.image_id}/full/843,/0/default.jpg`,
      originalUrl: `https://www.artic.edu/iiif/2/${item.image_id}/full/full/0/default.jpg`,
      width: 0,
      height: 0,
      mime: 'image/jpeg',
      description: stripHtml(item.date_display || ''),
      geo: false,
    }));
}

/* ------------------------------------------------------------------ */
/* Cleveland Museum of Art (no key)                                    */
/* ------------------------------------------------------------------ */

export function clevelandSearchUrl({ query, limit = 10 }) {
  const params = new URLSearchParams({ q: query, limit: String(limit), has_image: '1' });
  return `https://openaccess-api.clevelandart.org/api/artworks/?${params.toString()}`;
}

export function parseClevelandResponse(json) {
  const data = Array.isArray(json?.data) ? json.data : [];
  return data
    .filter((item) => item?.images?.web?.url || item?.images?.print?.url)
    .map((item) => {
      const cc0 = String(item.share_license_status || '').toUpperCase() === 'CC0';
      return {
        id: `cleveland:${item.id}`,
        original_id: `cleveland:${item.accession_number || item.id}`,
        source: 'cleveland',
        provider: 'Cleveland Museum of Art',
        title: stripHtml(item.title || ''),
        author: stripHtml((item.creators || []).map((c) => c?.description || '').join(', ')),
        license: cc0
          ? { code: 'cc0', label: 'CC0', url: 'https://www.clevelandart.org/open-access' }
          : { code: 'individual', label: 'source license: CMA (check rights)', url: 'https://www.clevelandart.org/open-access' },
        landingUrl: item.url || `https://www.clevelandart.org/art/${item.accession_number || item.id}`,
        directUrl: item.images?.web?.url || item.images?.print?.url || '',
        originalUrl: item.images?.print?.url || item.images?.web?.url || '',
        width: 0,
        height: 0,
        mime: 'image/jpeg',
        description: stripHtml(item.creation_date || ''),
        geo: false,
      };
    });
}

/* ------------------------------------------------------------------ */
/* Wellcome Collection (no key for catalogue/images)                   */
/* ------------------------------------------------------------------ */

export function wellcomeImagesUrl({ query, limit = 10 }) {
  const params = new URLSearchParams({ query, pageSize: String(limit) });
  return `https://api.wellcomecollection.org/catalogue/v2/images?${params.toString()}`;
}

export function parseWellcomeResponse(json) {
  const results = Array.isArray(json?.results) ? json.results : [];
  return results
    .map((image) => {
      const location = (image.locations || [])[0];
      const licenseInfo = location?.license || {};
      const label = licenseInfo.label || licenseInfo.id || '';
      const direct = location?.url || '';
      if (!direct) return null;
      return {
        id: `wellcome:${image.id}`,
        original_id: `wellcome:${image.id}`,
        source: 'wellcome',
        provider: 'Wellcome Collection',
        title: stripHtml(image.source?.title || image.id || ''),
        author: stripHtml((image.source?.contributors || []).map((c) => c?.agent?.label || '').join(', ')),
        license: {
          code: String(licenseInfo.id || '').toLowerCase() || 'unknown',
          label: label || 'source license: Wellcome (check rights)',
          url: licenseInfo.url || 'https://wellcomecollection.org/pages/Wuw2MSIAACtd3Ssg',
        },
        landingUrl: `https://wellcomecollection.org/works/${image.source?.id || image.id}`,
        directUrl: direct,
        originalUrl: direct,
        width: 0,
        height: 0,
        mime: 'image/jpeg',
        description: '',
        geo: false,
      };
    })
    .filter(Boolean);
}

/* ------------------------------------------------------------------ */
/* Met Museum: search API disabled (HTTP 410 Gone)                     */
/* ------------------------------------------------------------------ */

export const MET_SEARCH_DISABLED_REASON =
  'Met Collection API search answers HTTP 410 Gone (checked 2026-12-24); object endpoint works but is unusable without search';

export async function searchMet() {
  throw new Error(MET_SEARCH_DISABLED_REASON);
}

/* ------------------------------------------------------------------ */
/* Key-gated adapters not implemented on purpose                       */
/* ------------------------------------------------------------------ */

/** Documented reasons for sources that stay manual / key-gated in V3. */
export const V3_ADAPTER_AUDIT = {
  met: 'search API HTTP 410 Gone on 2026-12-24; manual only',
  geograph: 'syndicator API requires a key; not verified without one',
  smithsonian: 'api.si.edu requires SMITHSONIAN_API_KEY',
  digitaltmuseum: 'api.digitaltmuseum.org does not resolve (checked 2026-12-24); needs a valid endpoint/key',
  nypl: 'api.repo.nypl.org answers 401 without a token',
  rijksmuseum: 'API requires RIJKS_API_KEY',
  dpla: 'api.dp.la requires DPLA_API_KEY',
  mapillary: 'Graph API requires MAPILLARY_TOKEN',
  getty: 'API requires a key; Open Content is reachable manually',
  europeana: 'API requires EUROPEANA_API_KEY (401 without wskey)',
  flickr: 'API requires FLICKR_API_KEY',
  pixabay: 'API requires PIXABAY_API_KEY',
  unsplash: 'API requires UNSPLASH_ACCESS_KEY',
  pexels: 'API requires PEXELS_API_KEY',
};


