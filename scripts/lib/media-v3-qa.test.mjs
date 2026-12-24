import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildDecisionRows,
  computeCoverage,
  computeFunnel,
  recalculateResults,
  renderQaContactSheets,
  sha256File,
  writeDecisionTable,
  writeManifest,
} from './media-v3-qa.mjs';

function cand(overrides = {}) {
  return {
    id: 'commons:1',
    original_id: 'commons:1',
    source: 'commons',
    provider: 'Wikimedia Commons',
    title: 'Золотой мост',
    author: 'Ivan',
    license: { label: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0' },
    landingUrl: 'https://commons.wikimedia.org/wiki/File:Bridge.jpg',
    originalUrl: 'https://upload.wikimedia.org/bridge.jpg',
    directUrl: 'https://upload.wikimedia.org/thumb/bridge.jpg',
    width: 1600,
    height: 900,
    identity_status: 'MATCH',
    identity_hint: 'wikidata_p18',
    identity_score: 100,
    identity_reasons: ['structured match: Wikidata P18 image of the resolved item'],
    license_decision: 'ALLOW',
    quality_status: 'PASS',
    publication_status: 'ACCEPTED',
    historical: false,
    ...overrides,
  };
}

function place(overrides = {}) {
  return {
    id: 'pdp:1',
    name: 'Золотой мост',
    city: 'Владивосток',
    lat: 43.11,
    lon: 131.89,
    placeType: 'ARCHITECTURE',
    ...overrides,
  };
}

test('recalculateResults switches ACCEPTED to READY_FOR_QA and category to PROBABLE', () => {
  const results = [
    {
      place: place(),
      profile: 'gallery',
      threshold: 40,
      rawTotal: 3,
      evaluated: [
        cand(),
        cand({
          id: 'commons:2',
          identity_status: 'MATCH',
          identity_hint: 'commons_category',
          identity_score: 95,
          publication_status: 'ACCEPTED',
        }),
      ],
      stored: [],
    },
  ];
  const [out] = recalculateResults(results);
  const byId = Object.fromEntries(out.kept.map((c) => [c.id, c]));
  assert.equal(byId['commons:1'].publication_status, 'READY_FOR_QA');
  assert.equal(byId['commons:2'].identity_status, 'PROBABLE');
  assert.equal(byId['commons:2'].publication_status, 'REVIEW');
  assert.equal(out.kept.length, 2);
});

test('computeFunnel has one denominator per stage (rawTotal or summary fallback)', () => {
  const results = [
    { rawTotal: 10, evaluated: [1, 2, 3, 4, 5, 6, 7, 8], kept: [1, 2, 3] },
    { rawTotal: 4, evaluated: [1, 2], kept: [1] },
  ];
  assert.deepEqual(computeFunnel(results), {
    provider_emissions: 14,
    unique_after_dedupe: 10,
    dedupe_removed: 4,
    kept_after_identity_threshold: 4,
    filtered_out_by_identity_or_threshold: 6,
  });
  const fromSummary = computeFunnel([{ evaluated: [1], kept: [1] }], { providerEmissions: 5 });
  assert.equal(fromSummary.provider_emissions, 5);
  assert.equal(fromSummary.dedupe_removed, 4);
});

test('computeCoverage splits ready / review-only / none and counts by city, type, provider', () => {
  const results = [
    {
      place: place({ id: 'a', city: 'Уфа', placeType: 'MUSEUM' }),
      kept: [
        cand({ publication_status: 'READY_FOR_QA' }),
        cand({
          id: 'c2',
          historical: true,
          publication_status: 'REVIEW',
          source: 'pastvu',
          found_by: ['pastvu'],
        }),
      ],
    },
    {
      place: place({ id: 'b', city: 'Уфа', placeType: 'NATURE' }),
      kept: [cand({ id: 'c3', identity_status: 'PROBABLE', publication_status: 'REVIEW' })],
    },
    {
      place: place({ id: 'c', city: 'Тверь', placeType: 'MUSEUM' }),
      kept: [cand({ id: 'c4', license_decision: 'BLOCK', publication_status: 'REJECTED' })],
    },
  ];
  const coverage = computeCoverage(results);
  assert.equal(coverage.places_total, 3);
  assert.equal(coverage.places_ready_for_qa, 1);
  assert.equal(coverage.places_review_only, 1);
  assert.equal(coverage.places_without_usable_candidates, 1);
  assert.equal(coverage.by_city['Уфа'].places, 2);
  assert.equal(coverage.by_city['Уфа'].ready, 1);
  assert.equal(coverage.by_type.MUSEUM.places, 2);
  assert.equal(coverage.by_type.MUSEUM.none, 1);
  assert.equal(coverage.historical.candidates, 1);
  assert.equal(coverage.modern.candidates, 3);
  assert.equal(coverage.provider_unique_places.commons, 3);
  assert.equal(coverage.provider_unique_places.pastvu, 1);
  assert.equal(coverage.eligible_candidates_allow_pass, 3);
});

test('buildDecisionRows + writeDecisionTable produce one row per kept candidate', () => {
  const results = [
    {
      place: place(),
      kept: [cand(), cand({ id: 'commons:2', publication_status: 'REVIEW' })],
    },
  ];
  const rows = buildDecisionRows(results, { addressByPlaceId: { 'pdp:1': 'Золотой мост, 1' } });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].address, 'Золотой мост, 1');
  assert.equal(rows[0].city, 'Владивосток');
  assert.equal(rows[0].lat, 43.11);
  assert.equal(rows[0].auto_status, 'ACCEPTED');
  assert.equal(rows[1].auto_status, 'REVIEW');
  assert.equal(rows[0].qa_decision, '');
  assert.equal(rows[0].identity_basis.includes('Wikidata P18'), true);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-v3-qa-'));
  writeDecisionTable(dir, rows);
  const csv = fs.readFileSync(path.join(dir, 'decisions.csv'), 'utf8');
  assert.equal(csv.split('\n').filter(Boolean).length, 3);
  assert.match(csv, /candidate_id/);
  assert.match(csv, /"commons:1"/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'decisions.json'), 'utf8')).length, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('contact sheets are grouped by PDP and show address, coords, id, source, license and basis', () => {
  const results = [
    {
      place: place({ address: 'Золотой мост, Владивосток' }),
      profile: 'gallery',
      wikidata: { qid: 'Q209832' },
      kept: [cand({ publication_status: 'READY_FOR_QA' })],
    },
  ];
  const html = renderQaContactSheets(results, {
    addressByPlaceId: { 'pdp:1': 'Золотой мост, Владивосток' },
    generatedAt: '2026-12-24',
  });
  assert.match(html, /Золотой мост/);
  assert.match(html, /Владивосток/);
  assert.match(html, /43\.11000, 131\.89000/);
  assert.match(html, /commons:1/);
  assert.match(html, /CC BY-SA 4\.0/);
  assert.match(html, /Wikidata P18/);
  assert.match(html, /Q209832/);
  assert.match(html, /READY_FOR_QA/);
  assert.equal((html.match(/<section>/g) || []).length, 1, 'one section per PDP');
});

test('writeManifest lists sha256 for every file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-v3-manifest-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello', 'utf8');
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'b.txt'), 'world', 'utf8');
  const count = writeManifest(dir);
  assert.equal(count, 2);
  const manifest = fs.readFileSync(path.join(dir, 'manifest.sha256'), 'utf8');
  assert.match(manifest, /a\.txt/);
  assert.match(manifest, /sub\/b\.txt/);
  assert.equal(manifest.includes(sha256File(path.join(dir, 'a.txt'))), true);
  fs.rmSync(dir, { recursive: true, force: true });
});


