import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAttribution,
  buildPlaceQueries,
  dedupeKeys,
  distanceKm,
  formatSourcesFromMetadata,
  getProfile,
  identifyCandidate,
  mergeCandidates,
  normalizeName,
  publicationStatus,
  qualityStatus,
  transliterate,
} from './media-v3-core.mjs';

test('transliterate converts cyrillic names and keeps latin text', () => {
  assert.equal(transliterate('Золотой мост'), 'Zolotoy most');
  assert.equal(transliterate('Нижний Новгород'), 'Nizhniy Novgorod');
  assert.equal(transliterate('Уфа'), 'Ufa');
  assert.equal(transliterate('Sochi'), 'Sochi');
});

test('buildPlaceQueries builds ru, city, translit and type queries without inventing English', () => {
  const queries = buildPlaceQueries({
    name: 'Золотой мост',
    city: 'Владивосток',
    placeType: 'ARCHITECTURE',
    placeSubtype: 'bridge',
    aliases: ['Золотой мост (мост)'],
    historicalNames: ['Мост через Золотой Рог'],
  });
  const kinds = queries.map((q) => q.kind);
  assert.ok(kinds.includes('name'));
  assert.ok(kinds.includes('name_city'));
  assert.ok(kinds.includes('translit'));
  assert.ok(kinds.includes('translit_city'));
  assert.ok(kinds.includes('alias'));
  assert.ok(kinds.includes('historical'));
  assert.ok(kinds.includes('name_type'));
  assert.equal(queries.some((q) => q.kind === 'english'), false, 'no invented English name');
  assert.equal(queries.find((q) => q.kind === 'translit').text, 'Zolotoy most');
  assert.ok(queries.every((q) => q.script === 'cyrillic' || q.script === 'latin'));
});

test('buildPlaceQueries uses englishName only when provided', () => {
  const queries = buildPlaceQueries({ name: 'Эрмитаж', city: 'Санкт-Петербург', englishName: 'State Hermitage Museum' });
  const english = queries.find((q) => q.kind === 'english');
  assert.equal(english?.text, 'State Hermitage Museum');
  assert.equal(english?.script, 'latin');
});

test('identifyCandidate: stock is MISMATCH, structured hints are MATCH', () => {
  const place = { name: 'Золотой мост', city: 'Владивосток' };
  assert.equal(identifyCandidate({ source: 'unsplash', title: 'Золотой мост' }, place).status, 'MISMATCH');
  assert.equal(
    identifyCandidate({ source: 'commons', identity_hint: 'wikidata_p18', title: 'Любое имя' }, place).status,
    'MATCH',
  );
  assert.equal(
    identifyCandidate({ source: 'commons', identity_hint: 'commons_category', title: 'Любое имя' }, place).status,
    'MATCH',
  );
});

test('identifyCandidate never returns MATCH from text or geo alone', () => {
  const place = { name: 'Золотой мост', city: 'Владивосток' };
  const textOnly = identifyCandidate(
    { source: 'commons', title: 'Золотой мост Владивосток', geo: true },
    place,
  );
  assert.equal(textOnly.status, 'PROBABLE');
  assert.ok(textOnly.score >= 50);
  const weak = identifyCandidate({ source: 'commons', title: 'Городской пейзаж' }, place);
  assert.equal(weak.status, 'UNKNOWN');
});

test('identifyCandidate rejects far coordinates', () => {
  const place = { name: 'Золотой мост', city: 'Владивосток', lat: 43.11, lon: 131.89 };
  const far = identifyCandidate(
    { source: 'commons', title: 'Золотой мост', distance_km: 120 },
    place,
  );
  assert.equal(far.status, 'MISMATCH');
});

test('distanceKm is sane for Moscow and Vladivostok', () => {
  const dist = distanceKm({ lat: 55.75, lon: 37.62 }, { lat: 43.11, lon: 131.89 });
  assert.ok(dist > 6000 && dist < 7000, `unexpected distance ${dist}`);
  assert.equal(distanceKm({ lat: 1, lon: 1 }, null), null);
});

test('quality profiles: hero gates, historical handling, orientation per profile', () => {
  assert.equal(qualityStatus({ width: 0, height: 0 }, 'hero').status, 'REVIEW', 'hero unknown size is not PASS');
  assert.equal(qualityStatus({ width: 1600, height: 900 }, 'hero').status, 'PASS');
  assert.equal(qualityStatus({ width: 900, height: 1600 }, 'hero').status, 'FAIL');
  assert.equal(qualityStatus({ width: 800, height: 600 }, 'hero').status, 'FAIL');
  assert.equal(qualityStatus({ width: 1200, height: 1600 }, 'gallery').status, 'PASS', 'gallery allows vertical');
  assert.equal(
    qualityStatus({ width: 1200, height: 800, historical: true }, 'hero').status,
    'FAIL',
    'historical photo cannot represent the current look',
  );
  assert.equal(
    qualityStatus({ width: 1200, height: 800, historical: true }, 'gallery').status,
    'REVIEW',
    'historical photo in gallery needs marking',
  );
  assert.equal(
    qualityStatus({ width: 800, height: 600 }, 'historical').status,
    'FAIL',
    'historical profile requires a historical photo',
  );
  assert.equal(qualityStatus({ width: 2000, height: 1400, historical: true }, 'article').status, 'PASS');
  assert.throws(() => getProfile('nope'), /Unknown profile/);
});

test('publicationStatus: ACCEPTED requires ALLOW + MATCH + PASS', () => {
  assert.equal(
    publicationStatus({ license_decision: 'ALLOW', identity_status: 'MATCH', quality_status: 'PASS' }),
    'ACCEPTED',
  );
  assert.equal(
    publicationStatus({ license_decision: 'ALLOW', identity_status: 'PROBABLE', quality_status: 'PASS' }),
    'REVIEW',
  );
  assert.equal(
    publicationStatus({ license_decision: 'ALLOW', identity_status: 'MATCH', quality_status: 'REVIEW' }),
    'REVIEW',
  );
  assert.equal(
    publicationStatus({ license_decision: 'REVIEW', identity_status: 'MATCH', quality_status: 'PASS' }),
    'REVIEW',
  );
  assert.equal(
    publicationStatus({ license_decision: 'BLOCK', identity_status: 'MATCH', quality_status: 'PASS' }),
    'REJECTED',
  );
  assert.equal(
    publicationStatus({ license_decision: 'HOLD', identity_status: 'MATCH', quality_status: 'PASS' }),
    'HOLD',
  );
  assert.equal(
    publicationStatus({ license_decision: 'ALLOW', identity_status: 'MISMATCH', quality_status: 'PASS' }),
    'REJECTED',
  );
  assert.equal(
    publicationStatus({ license_decision: 'ALLOW', identity_status: 'MATCH', quality_status: 'FAIL' }),
    'REJECTED',
  );
});

test('dedupeKeys and mergeCandidates keep all discovery sources and ignore titles alone', () => {
  const a = {
    id: 'commons:1',
    original_id: 'commons:1',
    source: 'commons',
    title: 'Золотой мост.jpg',
    landingUrl: 'https://commons.wikimedia.org/wiki/File:Zolotoy_most.jpg',
    originalUrl: 'https://upload.wikimedia.org/a.jpg',
    width: 3872,
    height: 2592,
    author: 'Ivan',
  };
  const b = {
    id: 'openverse:1',
    original_id: 'openverse:1',
    source: 'openverse',
    title: 'Золотой мост',
    landingUrl: 'https://commons.wikimedia.org/w/index.php?curid=1',
    originalUrl: 'https://upload.wikimedia.org/a.jpg',
    width: 3872,
    height: 2592,
    author: 'Ivan',
  };
  const merged = mergeCandidates([a], [b]);
  assert.equal(merged.length, 1, 'same normalized file URL merges');
  assert.deepEqual(merged[0].found_by.sort(), ['commons', 'openverse']);

  const differentFile = {
    ...a,
    id: 'commons:2',
    original_id: 'commons:2',
    landingUrl: 'https://commons.wikimedia.org/wiki/File:Other_most.jpg',
    originalUrl: 'https://upload.wikimedia.org/b.jpg',
    author: 'Petr',
  };
  const notMerged = mergeCandidates([a], [differentFile]);
  assert.equal(notMerged.length, 2, 'same title without a shared key or author is not a merge');
  assert.equal(dedupeKeys(a).fileUrl.startsWith('upload.wikimedia.org/'), true);
});

test('buildAttribution + formatSourcesFromMetadata produce SOURCES.md lines', () => {
  const record = buildAttribution(
    {
      id: 'commons:1',
      title: 'Гора Арбугинская',
      author: 'Игорь Улитин',
      landingUrl: 'https://commons.wikimedia.org/wiki/File:Arbuginskaya.jpg',
      originalUrl: 'https://upload.wikimedia.org/a.jpg',
      license: { label: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0' },
      source: 'commons',
    },
    { checkedAt: '2026-12-24', linkBasis: 'wikidata P18' },
  );
  assert.equal(record.checked_at, '2026-12-24');
  assert.equal(record.link_basis, 'wikidata P18');
  assert.equal(record.found_by[0], 'commons');
  const lines = formatSourcesFromMetadata([record], { slug: 'arbuginskaya-gora' });
  assert.match(lines, /^- `arbuginskaya-gora\.jpg` - \[Гора Арбугинская\]\(https:\/\/commons\.wikimedia\.org/);
  assert.match(lines, /, author Игорь Улитин, CC BY-SA 4\.0\.$/m);
});

test('normalizeName strips punctuation and yo', () => {
  assert.equal(normalizeName('Золотой  мост, №1 (Ёлка)'), 'золотой мост 1 елка');
});

