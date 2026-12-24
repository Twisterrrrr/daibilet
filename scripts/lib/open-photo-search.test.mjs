import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSearchQueries,
  commonsGeoSearchUrl,
  commonsPrefixSearchUrl,
  commonsSearchUrl,
  formatSourcesMarkdown,
  isOpenCommercialLicense,
  licenseLabel,
  normalizeLicenseCode,
  parseCommonsResponse,
  parseOpenverseResponse,
  parsePexelsResponse,
  parseUnsplashResponse,
  rankCandidates,
  renderMarkdownTable,
  scoreCandidate,
  passesHeroGate,
  stripHtml,
  tokenize,
} from './open-photo-search.mjs';

const COMMONS_FIXTURE = {
  query: {
    pages: [
      {
        pageid: 1,
        title: 'File:Ufa, Revolutionnaya street square 2022.jpg',
        imageinfo: [
          {
            url: 'https://upload.wikimedia.org/wikipedia/commons/0/01/Ufa.jpg',
            descriptionurl: 'https://commons.wikimedia.org/wiki/File:Ufa,_Revolutionnaya_street_square_2022.jpg',
            thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/0/01/Ufa.jpg/1600px-Ufa.jpg',
            width: 3872,
            height: 2592,
            mime: 'image/jpeg',
            extmetadata: {
              LicenseShortName: { value: 'CC BY-SA 4.0' },
              LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0' },
              Artist: { value: '<a href="//commons.wikimedia.org/wiki/User:Svetlov_Artem">Svetlov Artem</a>' },
              ImageDescription: { value: 'Revolutionnaya street square in Ufa &amp; city hall' },
            },
          },
        ],
      },
      {
        pageid: 2,
        title: 'File:Ufa noncommercial shot.jpg',
        imageinfo: [
          {
            url: 'https://upload.wikimedia.org/wikipedia/commons/2/02/Ufa-nc.jpg',
            descriptionurl: 'https://commons.wikimedia.org/wiki/File:Ufa_noncommercial_shot.jpg',
            width: 3000,
            height: 2000,
            mime: 'image/jpeg',
            extmetadata: { LicenseShortName: { value: 'CC BY-NC-SA 4.0' } },
          },
        ],
      },
      {
        pageid: 3,
        title: 'File:Ufa vertical shot.jpg',
        imageinfo: [
          {
            url: 'https://upload.wikimedia.org/wikipedia/commons/3/03/Ufa-vertical.jpg',
            descriptionurl: 'https://commons.wikimedia.org/wiki/File:Ufa_vertical_shot.jpg',
            width: 2000,
            height: 3000,
            mime: 'image/jpeg',
            extmetadata: { LicenseShortName: { value: 'CC0' } },
          },
        ],
      },
    ],
  },
};

const OPENVERSE_FIXTURE = {
  results: [
    {
      id: 'abc',
      title: 'Ufa city hall 2022-05 street',
      creator: 'Svetlov Artem',
      license: 'by-sa',
      license_version: '4.0',
      license_url: 'https://creativecommons.org/licenses/by-sa/4.0/',
      foreign_landing_url: 'https://commons.wikimedia.org/w/index.php?curid=119315315',
      url: 'https://upload.wikimedia.org/wikipedia/commons/3/3a/Ufa_city_hall_2022-05_street.jpg',
      width: 4000,
      height: 2667,
      provider: 'wikimedia',
      source: 'wikimedia',
      filetype: 'jpg',
      tags: [{ name: 'ufa' }, { name: 'city hall' }],
    },
  ],
};

test('tokenize drops stopwords, digits and duplicates', () => {
  const tokens = tokenize('Уфа, Гостиный двор — это 2024 год и лучшие фото города');
  assert.deepEqual(tokens, ['уфа', 'гостиный', 'двор', 'год', 'лучшие', 'города']);
});

test('buildSearchQueries keeps extra queries first and caps auto query length', () => {
  const queries = buildSearchQueries(
    'Ульяновск набережная Волги закат причал теплоход прогулка вечер',
    ['Ulyanovsk embankment'],
  );
  assert.equal(queries[0], 'Ulyanovsk embankment');
  assert.ok(queries.length >= 2);
  assert.ok(queries[1].split(' ').length <= 6);
});

test('license gate allows only open commercial licenses', () => {
  for (const ok of ['CC BY-SA 4.0', 'CC BY 2.0', 'CC0', 'Public domain', 'by', 'by-sa', 'cc0', 'pdm']) {
    assert.equal(isOpenCommercialLicense(ok), true, `${ok} should pass`);
  }
  for (const bad of ['CC BY-NC-SA 4.0', 'CC BY-ND 4.0', 'Noncommercial', 'Fair use', 'GFDL', '', 'Unknown']) {
    assert.equal(isOpenCommercialLicense(bad), false, `${bad} should be rejected`);
  }
});

test('license codes and labels normalize across providers', () => {
  assert.equal(normalizeLicenseCode('CC BY-SA 3.0'), 'cc-by-sa');
  assert.equal(normalizeLicenseCode('by'), 'cc-by');
  assert.equal(normalizeLicenseCode('pdm'), 'pd');
  // NC / ND restrictions must survive normalization so the gate can reject them.
  assert.match(normalizeLicenseCode('CC BY-NC-SA 4.0'), /nc/);
  assert.match(normalizeLicenseCode('CC BY-ND 4.0'), /nd/);
  assert.equal(licenseLabel('by', '4.0'), 'CC BY 4.0');
  assert.equal(licenseLabel('cc0'), 'CC0 1.0');
  assert.equal(licenseLabel('by-sa', '4.0'), 'CC BY-SA 4.0');
});

test('stripHtml removes markup and decodes entities', () => {
  assert.equal(stripHtml('<a href="x">Svetlov&nbsp;Artem</a> &amp; Co'), 'Svetlov Artem & Co');
});

test('parseCommonsResponse maps imageinfo + extmetadata', () => {
  const [first] = parseCommonsResponse(COMMONS_FIXTURE);
  assert.equal(first.source, 'commons');
  assert.equal(first.title, 'Ufa, Revolutionnaya street square 2022.jpg');
  assert.equal(first.author, 'Svetlov Artem');
  assert.equal(first.license.code, 'cc-by-sa');
  assert.equal(first.license.label, 'CC BY-SA 4.0');
  assert.equal(first.width, 3872);
  assert.equal(first.directUrl.endsWith('1600px-Ufa.jpg'), true);
  assert.equal(first.landingUrl.includes('commons.wikimedia.org/wiki/File:'), true);
  assert.equal(first.geo, false);
});

test('parseCommonsResponse flags geosearch results', () => {
  const [first] = parseCommonsResponse(COMMONS_FIXTURE, { geo: true });
  assert.equal(first.geo, true);
});

test('parseOpenverseResponse maps license and tags', () => {
  const [first] = parseOpenverseResponse(OPENVERSE_FIXTURE);
  assert.equal(first.source, 'openverse');
  assert.equal(first.license.code, 'cc-by-sa');
  assert.equal(first.license.label, 'CC BY-SA 4.0');
  assert.equal(first.tags.includes('ufa'), true);
  assert.equal(first.width, 4000);
});

test('parseUnsplashResponse and parsePexelsResponse map basic fields', () => {
  const [unsplash] = parseUnsplashResponse({
    results: [
      {
        id: 'u1',
        description: 'City street at night',
        alt_description: null,
        user: { name: 'Jane Doe' },
        links: { html: 'https://unsplash.com/photos/u1' },
        urls: { raw: 'https://images.unsplash.com/photo-1?raw=1', regular: 'https://images.unsplash.com/photo-1' },
        width: 6000,
        height: 4000,
      },
    ],
  });
  assert.equal(unsplash.license.code, 'unsplash');
  assert.equal(isOpenCommercialLicense(unsplash.license.code), true);
  assert.equal(unsplash.author, 'Jane Doe');

  const [pexels] = parsePexelsResponse({
    photos: [
      {
        id: 42,
        alt: 'River embankment',
        photographer: 'Ivan Petrov',
        url: 'https://www.pexels.com/photo/42/',
        src: { original: 'https://images.pexels.com/photos/42/pexels-photo-42.jpeg' },
        width: 5000,
        height: 3333,
      },
    ],
  });
  assert.equal(pexels.license.code, 'pexels');
  assert.equal(pexels.directUrl.endsWith('pexels-photo-42.jpeg'), true);
});

test('scoreCandidate rewards keyword overlap and geo results', () => {
  const candidate = {
    title: 'Ufa city hall 2022-05 street',
    description: 'ufa, city hall',
    tags: ['ufa'],
    geo: false,
  };
  const tokens = tokenize('Уфа Гостиный двор');
  const textScore = scoreCandidate(candidate, tokens);
  const geoScore = scoreCandidate({ ...candidate, geo: true }, tokens);
  assert.ok(textScore >= 0);
  assert.equal(geoScore - textScore, 20);
});

test('rankCandidates filters by license, size, orientation and dedupes', () => {
  const commons = parseCommonsResponse(COMMONS_FIXTURE);
  const openverse = parseOpenverseResponse(OPENVERSE_FIXTURE);
  const ranked = rankCandidates([...commons, ...openverse], tokenize('Ufa city hall'), {
    minWidth: 800,
  });
  // CC BY-NC-SA and the vertical shot are dropped.
  assert.equal(ranked.every((c) => !c.license.code.includes('nc')), true);
  assert.equal(ranked.every((c) => c.height < c.width), true);
  assert.equal(ranked.every((c) => c.width >= 800), true);
  assert.equal(new Set(ranked.map((c) => c.id)).size, ranked.length);
  const titles = ranked.map((c) => c.title.toLowerCase());
  assert.equal(titles.filter((t) => t.includes('revolutionnaya')).length, 1);
});

test('rankCandidates sorts by score then resolution', () => {
  const ranked = rankCandidates(
    [
      { id: 'a', title: 'Ufa', directUrl: 'u1', width: 1200, height: 800, license: { code: 'cc0', label: 'CC0' } },
      { id: 'b', title: 'Ufa city hall', directUrl: 'u2', width: 1200, height: 800, license: { code: 'cc0', label: 'CC0' } },
    ],
    tokenize('Ufa city hall'),
    { minWidth: 800 },
  );
  assert.equal(ranked[0].id, 'b');
});

test('rankCandidates dedupes Commons and Openverse copies of the same file', () => {
  const ranked = rankCandidates(
    [
      {
        id: 'commons:1',
        source: 'commons',
        title: 'Ufa city hall 2022-05 street.jpg',
        landingUrl: 'https://commons.wikimedia.org/wiki/File:Ufa_city_hall_2022-05_street.jpg',
        directUrl: 'https://upload.wikimedia.org/a.jpg',
        width: 3872,
        height: 2592,
        license: { code: 'cc-by-sa', label: 'CC BY-SA 4.0' },
      },
      {
        id: 'openverse:1',
        source: 'openverse',
        title: 'Ufa city hall 2022-05 street',
        landingUrl: 'https://commons.wikimedia.org/w/index.php?curid=119315315',
        directUrl: 'https://upload.wikimedia.org/a.jpg',
        width: 3872,
        height: 2592,
        license: { code: 'cc-by-sa', label: 'CC BY-SA 4.0' },
      },
    ],
    tokenize('Ufa city hall'),
    { minWidth: 800 },
  );
  assert.equal(ranked.length, 1);
});

test('formatSourcesMarkdown emits SOURCES.md bullet lines', () => {
  const lines = formatSourcesMarkdown(
    [
      {
        title: 'Гора Арбугинская',
        landingUrl: 'https://commons.wikimedia.org/wiki/File:Гора_Арбугинская.jpg',
        author: 'Игорь Улитин',
        license: { label: 'CC BY-SA 4.0' },
      },
      {
        title: 'Второй снимок',
        landingUrl: 'https://commons.wikimedia.org/wiki/File:Second.jpg',
        author: '',
        license: { label: 'CC0 1.0' },
      },
    ],
    { slug: 'arbuginskaya-gora' },
  );
  assert.match(lines, /^- `arbuginskaya-gora\.jpg` - \[Гора Арбугинская\]\(https:\/\/commons\.wikimedia\.org/);
  assert.match(lines, /, author Игорь Улитин, CC BY-SA 4\.0\.$/m);
  assert.match(lines, /^- `arbuginskaya-gora-2\.jpg` - \[Второй снимок\]/m);
  assert.match(lines, /, CC0 1\.0\.$/m);
});

test('renderMarkdownTable prints header and one row per candidate', () => {
  const table = renderMarkdownTable([
    {
      source: 'commons',
      title: 'Ufa city hall',
      landingUrl: 'https://commons.wikimedia.org/wiki/File:Ufa.jpg',
      author: 'Svetlov Artem',
      license: { label: 'CC BY-SA 4.0' },
      width: 4000,
      height: 2667,
      score: 80,
    },
  ]);
  const lines = table.split('\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^\| # \| source \| title/);
  assert.match(lines[2], /Ufa city hall/);
  assert.match(lines[2], /CC BY-SA 4\.0/);
});

test('passesHeroGate enforces hero shape limits', () => {
  assert.equal(passesHeroGate({ width: 1600, height: 900 }), true);
  assert.equal(passesHeroGate({ width: 1200, height: 900 }), true);
  assert.equal(passesHeroGate({ width: 900, height: 1600 }), false); // vertical
  assert.equal(passesHeroGate({ width: 640, height: 400 }), false); // too small
  assert.equal(passesHeroGate({ width: 2400, height: 900 }), false); // panorama
});

test('provider URLs carry the required query parameters', () => {
  const commons = commonsSearchUrl({ query: 'Уфа Гостиный двор', limit: 10 });
  assert.match(commons, /generator=search/);
  assert.match(commons, /gsrnamespace=6/);
  assert.match(commons, /filetype%3Abitmap/);
  assert.match(commons, /iiextmetadatafilter=/);

  const geo = commonsGeoSearchUrl({ lat: 54.735, lon: 55.958, radius: 5000, limit: 5 });
  assert.match(geo, /generator=geosearch/);
  assert.match(geo, /ggscoord=54\.735%7C55\.958/);
  assert.match(geo, /ggsradius=5000/);

  const prefix = commonsPrefixSearchUrl({ query: 'Ulyanovsk', limit: 5 });
  assert.match(prefix, /generator=prefixsearch/);
  assert.match(prefix, /gpsnamespace=6/);
  assert.match(prefix, /gpssearch=Ulyanovsk/);
});
