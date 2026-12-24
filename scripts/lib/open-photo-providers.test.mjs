import assert from 'node:assert/strict';
import test from 'node:test';
import {
  archiveSearchUrl,
  europeanaSearchUrl,
  flickrSearchUrl,
  GEO_ONLY_PROVIDERS,
  licenseFromUrl,
  locSearchUrl,
  panoramaxBbox,
  panoramaxSearchUrl,
  parseArchiveResponse,
  parseEuropeanaResponse,
  parseFlickrResponse,
  parseLocResponse,
  parsePanoramaxResponse,
  parsePastVuResponse,
  parsePixabayResponse,
  pastvuSearchUrl,
  pixabaySearchUrl,
  PROVIDER_ENV_KEYS,
  providerForSource,
  SOURCE_TO_PROVIDER,
} from './open-photo-providers.mjs';
import { getSource } from './media-source-registry.mjs';

test('licenseFromUrl maps Creative Commons and public domain URLs', () => {
  assert.equal(licenseFromUrl('http://creativecommons.org/licenses/by-sa/4.0/').label, 'CC BY-SA');
  assert.equal(licenseFromUrl('http://creativecommons.org/licenses/by/4.0/').label, 'CC BY');
  assert.equal(licenseFromUrl('http://creativecommons.org/publicdomain/zero/1.0/').label, 'CC0 1.0');
  assert.equal(licenseFromUrl('http://creativecommons.org/publicdomain/mark/1.0/').label, 'Public Domain Mark');
  assert.equal(licenseFromUrl('http://creativecommons.org/licenses/by-nc-sa/4.0/').label, 'CC BY-NC-SA');
  assert.equal(licenseFromUrl('http://creativecommons.org/licenses/by-nd/4.0/').label, 'CC BY-ND');
  assert.equal(licenseFromUrl('').label, '');
  const unknown = licenseFromUrl('http://rightsstatements.org/vocab/InC/1.0/');
  assert.equal(unknown.label, 'http://rightsstatements.org/vocab/InC/1.0/');
});

test('pastvu: geosearch url and parser', () => {
  const url = pastvuSearchUrl({ lat: 54.7351, lon: 55.9587, limit: 5 });
  assert.match(url, /method=photo\.giveNearestPhotos/);
  assert.match(url, /54\.7351/);
  const parsed = parsePastVuResponse({
    result: {
      photos: [
        { cid: 1, file: 'a/b/c.jpg', title: 'Уфа, ледяная горка', year: 1900 },
        { cid: 2, file: '', title: 'Без файла' },
      ],
    },
  });
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].source, 'pastvu');
  assert.equal(parsed[0].directUrl, 'https://pastvu.com/_p/d/a/b/c.jpg');
  assert.equal(parsed[0].landingUrl, 'https://pastvu.com/p/1');
  assert.equal(parsed[0].geo, true);
  assert.match(parsed[0].license.label, /PastVu/);
  assert.equal(parsed[1].directUrl, '');
});

test('loc: search url and parser take the largest image and strip the fragment', () => {
  const url = locSearchUrl({ query: 'Ufa', limit: 5 });
  assert.match(url, /loc\.gov\/photos\/\?q=Ufa&fo=json&c=5/);
  const parsed = parseLocResponse({
    results: [
      {
        id: 'http://www.loc.gov/item/1/',
        title: 'Ufa. Mezhgore',
        contributor: ['prokudin-gorskii'],
        image_url: ['https://tile.loc.gov/a_150px.jpg#h=1', 'https://tile.loc.gov/a_v.jpg#w=1024'],
        description: ['1 photograph'],
      },
    ],
  });
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].directUrl, 'https://tile.loc.gov/a_v.jpg');
  assert.equal(parsed[0].author, 'prokudin-gorskii');
  assert.match(parsed[0].license.label, /source license: LoC/);
});

test('panoramax: bbox conversion, search url and parser', () => {
  const bbox = panoramaxBbox({ lat: 48.8566, lon: 2.3522, radius: 200 });
  const parts = bbox.split(',').map(Number);
  assert.equal(parts.length, 4);
  assert.ok(parts[0] < 2.3522 && parts[2] > 2.3522, 'longitude range');
  assert.ok(parts[1] < 48.8566 && parts[3] > 48.8566, 'latitude range');
  assert.match(panoramaxSearchUrl({ lat: 48.8566, lon: 2.3522 }), /api\.panoramax\.xyz\/api\/search\?bbox=/);

  const parsed = parsePanoramaxResponse({
    features: [
      {
        id: 'pic-1',
        properties: {
          license: 'etalab-2.0',
          'geovisio:image': 'https://storage.example/pic.jpg',
          'geovisio:producer': 'immergis',
          datetime: '2024-06-26T10:20:43Z',
        },
      },
      { id: 'pic-2', properties: {} },
    ],
  });
  assert.equal(parsed[0].license.label, 'etalab-2.0');
  assert.equal(parsed[0].directUrl, 'https://storage.example/pic.jpg');
  assert.match(parsed[0].landingUrl, /explorer\.panoramax\.fr/);
  assert.match(parsed[1].license.label, /Panoramax \(check instance\)/);
});

test('internet archive: search url and parser handle missing licenseurl', () => {
  const url = archiveSearchUrl({ query: 'russia photo', limit: 5 });
  assert.match(url, /mediatype%3Aimage/);
  assert.match(url, /output=json/);
  const parsed = parseArchiveResponse({
    response: {
      docs: [
        { identifier: 'doc-1', title: 'Old album', creator: ['Ivan'], licenseurl: 'https://creativecommons.org/licenses/by/4.0/' },
        { identifier: 'doc-2', title: 'No license', year: 1900 },
      ],
    },
  });
  assert.equal(parsed[0].landingUrl, 'https://archive.org/details/doc-1');
  assert.equal(parsed[0].directUrl, 'https://archive.org/services/img/doc-1');
  assert.equal(parsed[0].license.label, 'CC BY');
  assert.match(parsed[1].license.label, /Internet Archive \(check rights\)/);
});

test('flickr: url requests only CC BY/CC BY-SA/CC0/PDM licenses and parser maps them', () => {
  const url = flickrSearchUrl({ query: 'ufa', lat: 54.735, lon: 55.958, radiusKm: 5, limit: 10, apiKey: 'KEY' });
  assert.match(url, /license=4%2C5%2C9%2C10/);
  assert.match(url, /radius=5/);
  assert.match(url, /api_key=KEY/);
  const parsed = parseFlickrResponse({
    stat: 'ok',
    photos: {
      photo: [
        { id: '1', title: 'Ufa', ownername: 'Ivan', license: '4', server: '1', secret: 's', owner: 'o1', latitude: 54.7, tags: 'ufa city' },
        { id: '2', title: 'Ufa old', ownername: 'Petr', license: '10', server: '2', secret: 't', owner: 'o2' },
      ],
    },
  });
  assert.equal(parsed[0].license.label, 'CC BY');
  assert.equal(parsed[0].directUrl, 'https://live.staticflickr.com/1/1_s_b.jpg');
  assert.equal(parsed[0].geo, true);
  assert.equal(parsed[1].license.label, 'Public Domain Mark');
  assert.equal(parsed[1].geo, false);
  assert.throws(() => parseFlickrResponse({ stat: 'fail', code: 100, message: 'Invalid API Key' }), /Invalid API Key/);
});

test('europeana: url asks for open reusable media and parser maps rights', () => {
  const url = europeanaSearchUrl({ query: 'Ufa', limit: 5, apiKey: 'KEY' });
  assert.match(url, /reusability=open/);
  assert.match(url, /wskey=KEY/);
  const parsed = parseEuropeanaResponse({
    items: [
      {
        id: '/1/item',
        title: ['Ufa city'],
        dcCreator: ['Author'],
        rights: ['http://creativecommons.org/licenses/by-sa/4.0/'],
        edmIsShownBy: ['https://example.test/img.jpg'],
        edmIsShownAt: ['https://example.test/item'],
      },
    ],
  });
  assert.equal(parsed[0].license.label, 'CC BY-SA');
  assert.equal(parsed[0].directUrl, 'https://example.test/img.jpg');
  assert.throws(() => parseEuropeanaResponse({ error: 'Invalid key' }), /Invalid key/);
});

test('pixabay: url and parser', () => {
  const url = pixabaySearchUrl({ query: 'city', limit: 5, apiKey: 'KEY' });
  assert.match(url, /image_type=photo/);
  assert.match(url, /orientation=horizontal/);
  const parsed = parsePixabayResponse({
    hits: [{ id: 1, tags: 'city, night', user: 'ivan', pageURL: 'https://pixabay.com/photos/1/', largeImageURL: 'https://cdn.example/1.jpg', imageWidth: 1920, imageHeight: 1080 }],
  });
  assert.equal(parsed[0].license.label, 'Pixabay Content License');
  assert.equal(parsed[0].width, 1920);
  assert.throws(() => parsePixabayResponse({ error: 'Invalid API key' }), /Invalid API key/);
});

test('every provider source_id exists in the registry', () => {
  for (const [sourceId, provider] of Object.entries(SOURCE_TO_PROVIDER)) {
    const source = getSource(sourceId);
    assert.ok(source, `${sourceId} is missing in media-source-registry.json`);
    assert.ok(provider, `${sourceId} has no provider key`);
    assert.notEqual(source.automation, 'manual', `${sourceId} is automated, check automation flag`);
  }
  assert.equal(providerForSource('wikimedia_commons'), 'commons');
  assert.equal(providerForSource('pastvu'), 'pastvu');
  assert.equal(providerForSource('kremlin'), null);
});

test('geo-only providers and env key requirements are explicit', () => {
  assert.equal(GEO_ONLY_PROVIDERS.has('pastvu'), true);
  assert.equal(GEO_ONLY_PROVIDERS.has('panoramax'), true);
  assert.equal(GEO_ONLY_PROVIDERS.has('commons'), false);
  assert.equal(PROVIDER_ENV_KEYS.flickr, 'FLICKR_API_KEY');
  assert.equal(PROVIDER_ENV_KEYS.europeana, 'EUROPEANA_API_KEY');
  assert.equal(PROVIDER_ENV_KEYS.pixabay, 'PIXABAY_API_KEY');
  assert.equal(PROVIDER_ENV_KEYS.unsplash, 'UNSPLASH_ACCESS_KEY');
  assert.equal(PROVIDER_ENV_KEYS.pexels, 'PEXELS_API_KEY');
});
