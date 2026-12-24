/**
 * Extra open-license photo providers for scripts/find-open-photos.mjs.
 *
 * Existing providers (Commons, Openverse, Unsplash, Pexels) live in
 * open-photo-search.mjs. This module adds the rest of the registry that has a
 * usable API: PastVu, Library of Congress, Panoramax, Internet Archive,
 * Flickr, Europeana and Pixabay.
 *
 * Sources without an API stay in the registry as "manual": the CLI prints them
 * as the next manual step instead of pretending to search them.
 */
import { normalizeLicenseCode, stripHtml } from './open-photo-search.mjs';

/** Map a Creative Commons / public domain URL to a short license label. */
export function licenseFromUrl(url) {
  const value = String(url || '').trim();
  const lower = value.toLowerCase();
  if (!value) return { code: 'unknown', label: '' };
  if (lower.includes('publicdomain/zero')) return { code: 'cc0', label: 'CC0 1.0' };
  if (lower.includes('publicdomain/mark')) return { code: 'pd', label: 'Public Domain Mark' };
  if (lower.includes('licenses/by-sa')) return { code: 'cc-by-sa', label: 'CC BY-SA' };
  if (lower.includes('licenses/by-nc-sa')) return { code: 'cc-by-nc-sa', label: 'CC BY-NC-SA' };
  if (lower.includes('licenses/by-nc-nd')) return { code: 'cc-by-nc-nd', label: 'CC BY-NC-ND' };
  if (lower.includes('licenses/by-nc')) return { code: 'cc-by-nc', label: 'CC BY-NC' };
  if (lower.includes('licenses/by-nd')) return { code: 'cc-by-nd', label: 'CC BY-ND' };
  if (lower.includes('licenses/by')) return { code: 'cc-by', label: 'CC BY' };
  return { code: normalizeLicenseCode(value), label: value };
}

/* ------------------------------------------------------------------ */
/* PastVu (historical photos, geosearch only)                          */
/* ------------------------------------------------------------------ */

export function pastvuSearchUrl({ lat, lon, limit = 20 }) {
  const params = JSON.stringify({ geo: [Number(lat), Number(lon)], limit });
  return `https://pastvu.com/api2?method=photo.giveNearestPhotos&params=${encodeURIComponent(params)}`;
}

export function parsePastVuResponse(json) {
  const photos = json?.result?.photos || [];
  return photos.map((photo) => {
    const file = String(photo.file || '');
    const direct = file ? `https://pastvu.com/_p/d/${file}` : '';
    return {
      id: `pastvu:${photo.cid}`,
      source: 'pastvu',
      provider: 'PastVu',
      title: stripHtml(photo.title || ''),
      author: '',
      license: {
        code: 'individual',
        label: 'source license: PastVu (check rights)',
        url: 'https://pastvu.com/?l=en#/faq',
      },
      landingUrl: `https://pastvu.com/p/${photo.cid}`,
      directUrl: direct,
      originalUrl: direct,
      width: 0,
      height: 0,
      mime: 'image/jpeg',
      description: photo.year ? `Год: ${photo.year}` : '',
      geo: true,
    };
  });
}

/* ------------------------------------------------------------------ */
/* Library of Congress (loc.gov JSON API, no key)                      */
/* ------------------------------------------------------------------ */

export function locSearchUrl({ query, limit = 20 }) {
  const params = new URLSearchParams({ q: query, fo: 'json', c: String(limit) });
  return `https://www.loc.gov/photos/?${params.toString()}`;
}

export function parseLocResponse(json) {
  const results = Array.isArray(json?.results) ? json.results : [];
  return results.map((item) => {
    const images = Array.isArray(item.image_url) ? item.image_url : [];
    const direct = images.length ? String(images[images.length - 1]).split('#')[0] : '';
    const rights = Array.isArray(item.rights) ? item.rights.join('; ') : item.rights || '';
    return {
      id: `loc:${item.id || item.url}`,
      source: 'loc',
      provider: 'Library of Congress',
      title: stripHtml(item.title || ''),
      author: stripHtml((item.contributor || []).join(', ') || ''),
      license: {
        code: 'individual',
        label: rights ? `source license: LoC (${rights})` : 'source license: LoC (check rights)',
        url: 'https://www.loc.gov/legal/',
      },
      landingUrl: item.id || item.url || '',
      directUrl: direct,
      originalUrl: direct,
      width: 0,
      height: 0,
      mime: 'image/jpeg',
      description: stripHtml((item.description || []).slice(0, 1).join(' ')),
      geo: false,
    };
  });
}

/* ------------------------------------------------------------------ */
/* Panoramax (federated street-level imagery, geosearch only)          */
/* ------------------------------------------------------------------ */

/** Convert a lat/lon + radius (meters) into a Panoramax bbox string. */
export function panoramaxBbox({ lat, lon, radius = 300 }) {
  const dLat = radius / 111320;
  const dLon = radius / (111320 * Math.max(Math.cos((Number(lat) * Math.PI) / 180), 0.2));
  const south = (Number(lat) - dLat).toFixed(6);
  const west = (Number(lon) - dLon).toFixed(6);
  const north = (Number(lat) + dLat).toFixed(6);
  const east = (Number(lon) + dLon).toFixed(6);
  return `${west},${south},${east},${north}`;
}

export function panoramaxSearchUrl({ lat, lon, radius = 300, limit = 20 }) {
  const params = new URLSearchParams({
    bbox: panoramaxBbox({ lat, lon, radius }),
    limit: String(limit),
  });
  return `https://api.panoramax.xyz/api/search?${params.toString()}`;
}

export function parsePanoramaxResponse(json) {
  const features = Array.isArray(json?.features) ? json.features : [];
  return features.map((feature) => {
    const props = feature.properties || {};
    const licenseValue = String(props.license || '').trim();
    const direct = props['geovisio:image'] || props['geovisio:thumbnail'] || '';
    const artist = props.exif?.['Exif.Image.Artist'] || props['geovisio:producer'] || '';
    return {
      id: `panoramax:${feature.id}`,
      source: 'panoramax',
      provider: 'Panoramax',
      title: stripHtml(`Panoramax ${props.datetime || props.created || ''}`.trim()),
      author: stripHtml(artist),
      license: licenseValue
        ? { code: normalizeLicenseCode(licenseValue), label: licenseValue, url: 'https://panoramax.fr/licences' }
        : {
            code: 'individual',
            label: 'source license: Panoramax (check instance)',
            url: 'https://panoramax.fr/licences',
          },
      landingUrl: feature.id ? `https://explorer.panoramax.fr/#focus=pic&pic=${feature.id}` : '',
      directUrl: direct,
      originalUrl: direct,
      width: 0,
      height: 0,
      mime: 'image/jpeg',
      description: stripHtml(props.collection?.semantics?.map((s) => `${s.key}=${s.value}`).join(' ') || ''),
      geo: true,
    };
  });
}

/* ------------------------------------------------------------------ */
/* Internet Archive (advancedsearch JSON, no key)                      */
/* ------------------------------------------------------------------ */

export function archiveSearchUrl({ query, limit = 20 }) {
  const params = new URLSearchParams({
    q: `${query} AND mediatype:image`,
    rows: String(limit),
    page: '1',
    output: 'json',
  });
  params.append('fl[]', 'identifier');
  params.append('fl[]', 'title');
  params.append('fl[]', 'creator');
  params.append('fl[]', 'licenseurl');
  params.append('fl[]', 'year');
  return `https://archive.org/advancedsearch.php?${params.toString()}`;
}

export function parseArchiveResponse(json) {
  const docs = Array.isArray(json?.response?.docs) ? json.response.docs : [];
  return docs.map((doc) => {
    const identifier = String(doc.identifier || '');
    const licenseUrl = String(doc.licenseurl || '');
    const license = licenseUrl
      ? { ...licenseFromUrl(licenseUrl), url: licenseUrl }
      : { code: 'individual', label: 'source license: Internet Archive (check rights)', url: 'https://archive.org/about/terms.php' };
    return {
      id: `archive:${identifier}`,
      source: 'archive',
      provider: 'Internet Archive',
      title: stripHtml(doc.title || identifier),
      author: stripHtml(Array.isArray(doc.creator) ? doc.creator.join(', ') : doc.creator || ''),
      license,
      landingUrl: identifier ? `https://archive.org/details/${identifier}` : '',
      directUrl: identifier ? `https://archive.org/services/img/${identifier}` : '',
      originalUrl: identifier ? `https://archive.org/services/img/${identifier}` : '',
      width: 0,
      height: 0,
      mime: 'image/jpeg',
      description: doc.year ? `Год: ${doc.year}` : '',
      geo: false,
    };
  });
}

/* ------------------------------------------------------------------ */
/* Flickr (API key, license server-side filter)                        */
/* ------------------------------------------------------------------ */

// 4 CC BY, 5 CC BY-SA, 9 CC0, 10 Public Domain Mark (flickr license ids).
const FLICKR_ALLOWED_LICENSES = '4,5,9,10';
const FLICKR_LICENSE_LABELS = {
  4: 'CC BY',
  5: 'CC BY-SA',
  7: 'no known copyright restrictions',
  9: 'CC0 1.0',
  10: 'Public Domain Mark',
};

export function flickrSearchUrl({ query, lat, lon, radiusKm, limit = 20, apiKey }) {
  const params = new URLSearchParams({
    method: 'flickr.photos.search',
    api_key: apiKey,
    license: FLICKR_ALLOWED_LICENSES,
    sort: 'relevance',
    per_page: String(limit),
    content_type: '1',
    media: 'photos',
    format: 'json',
    nojsoncallback: '1',
  });
  if (query) params.set('text', query);
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    params.set('lat', String(lat));
    params.set('lon', String(lon));
    params.set('radius', String(radiusKm || 1));
  }
  return `https://api.flickr.com/services/rest/?${params.toString()}`;
}

export function parseFlickrResponse(json) {
  if (json?.stat === 'fail') {
    throw new Error(`flickr: ${json.message || json.code || 'request failed'}`);
  }
  const photos = json?.photos?.photo || [];
  return photos.map((photo) => {
    const licenseId = Number(photo.license);
    const label = FLICKR_LICENSE_LABELS[licenseId] || `flickr license ${photo.license}`;
    const direct =
      photo.server && photo.secret
        ? `https://live.staticflickr.com/${photo.server}/${photo.id}_${photo.secret}_b.jpg`
        : '';
    return {
      id: `flickr:${photo.id}`,
      source: 'flickr',
      provider: 'Flickr',
      title: stripHtml(photo.title || ''),
      author: stripHtml(photo.ownername || ''),
      license: {
        code: normalizeLicenseCode(label),
        label,
        url: 'https://www.flickr.com/creativecommons/',
      },
      landingUrl: photo.owner
        ? `https://www.flickr.com/photos/${photo.owner}/${photo.id}`
        : `https://www.flickr.com/photo.gne?id=${photo.id}`,
      directUrl: direct,
      originalUrl: direct,
      width: 0,
      height: 0,
      mime: 'image/jpeg',
      description: String(photo.tags || '').split(' ').filter(Boolean).slice(0, 12).join(', '),
      geo: Boolean(photo.latitude),
    };
  });
}

/* ------------------------------------------------------------------ */
/* Europeana (API key, reusability=open)                               */
/* ------------------------------------------------------------------ */

export function europeanaSearchUrl({ query, limit = 20, apiKey }) {
  const params = new URLSearchParams({
    wskey: apiKey,
    query,
    rows: String(limit),
    reusability: 'open',
    media: 'true',
    profile: 'minimal',
  });
  return `https://api.europeana.eu/record/v2/search.json?${params.toString()}`;
}

export function parseEuropeanaResponse(json) {
  if (json?.error) {
    throw new Error(`europeana: ${json.error} ${json.message || ''}`.trim());
  }
  const items = Array.isArray(json?.items) ? json.items : [];
  return items.map((item) => {
    const rights = Array.isArray(item.rights) ? item.rights[0] : item.rights;
    const direct = (Array.isArray(item.edmIsShownBy) && item.edmIsShownBy[0]) || '';
    const landing = (Array.isArray(item.edmIsShownAt) && item.edmIsShownAt[0]) || item.guid || '';
    const license = rights
      ? { ...licenseFromUrl(rights), url: rights }
      : { code: 'unknown', label: '', url: 'https://www.europeana.eu/en/rights' };
    return {
      id: `europeana:${item.id}`,
      source: 'europeana',
      provider: 'Europeana',
      title: stripHtml((item.title || [])[0] || ''),
      author: stripHtml((item.dcCreator || [])[0] || (item.dataProvider || [])[0] || ''),
      license,
      landingUrl: landing,
      directUrl: direct,
      originalUrl: direct,
      width: 0,
      height: 0,
      mime: 'image/jpeg',
      description: stripHtml((item.dcDescription || [])[0] || ''),
      geo: false,
    };
  });
}

/* ------------------------------------------------------------------ */
/* Pixabay (API key)                                                   */
/* ------------------------------------------------------------------ */

export function pixabaySearchUrl({ query, limit = 20, apiKey }) {
  const params = new URLSearchParams({
    key: apiKey,
    q: query,
    image_type: 'photo',
    orientation: 'horizontal',
    per_page: String(limit),
    safesearch: 'true',
  });
  return `https://pixabay.com/api/?${params.toString()}`;
}

export function parsePixabayResponse(json) {
  if (json?.error) throw new Error(`pixabay: ${json.error}`);
  const hits = Array.isArray(json?.hits) ? json.hits : [];
  return hits.map((hit) => ({
    id: `pixabay:${hit.id}`,
    source: 'pixabay',
    provider: 'Pixabay',
    title: stripHtml(hit.tags || ''),
    author: String(hit.user || ''),
    license: {
      code: 'pixabay',
      label: 'Pixabay Content License',
      url: 'https://pixabay.com/service/license-summary/',
    },
    landingUrl: hit.pageURL || '',
    directUrl: hit.largeImageURL || hit.webformatURL || '',
    originalUrl: hit.largeImageURL || '',
    width: hit.imageWidth || 0,
    height: hit.imageHeight || 0,
    mime: 'image/jpeg',
    description: stripHtml(hit.tags || ''),
    geo: false,
  }));
}

/* ------------------------------------------------------------------ */
/* Registry source_id <-> CLI provider key                             */
/* ------------------------------------------------------------------ */

export const SOURCE_TO_PROVIDER = {
  wikimedia_commons: 'commons',
  openverse: 'openverse',
  flickr: 'flickr',
  pastvu: 'pastvu',
  library_of_congress: 'loc',
  panoramax: 'panoramax',
  internet_archive: 'archive',
  unsplash: 'unsplash',
  pexels: 'pexels',
  pixabay: 'pixabay',
  europeana: 'europeana',
};

export const PROVIDER_ENV_KEYS = {
  flickr: 'FLICKR_API_KEY',
  europeana: 'EUROPEANA_API_KEY',
  pixabay: 'PIXABAY_API_KEY',
  unsplash: 'UNSPLASH_ACCESS_KEY',
  pexels: 'PEXELS_API_KEY',
};

/** Providers that cannot search without coordinates. */
export const GEO_ONLY_PROVIDERS = new Set(['pastvu', 'panoramax']);

export function providerForSource(sourceId) {
  return SOURCE_TO_PROVIDER[sourceId] || null;
}
