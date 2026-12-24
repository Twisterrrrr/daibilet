import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCascade,
  findRegistryGaps,
  getSource,
  licenseDecision,
  LICENSE_DECISIONS,
  listSources,
  loadLicensePolicy,
  loadSourceRegistry,
  normalizeLicenseInput,
} from './media-source-registry.mjs';
import { rankCandidates, renderMarkdownTable, tokenize } from './open-photo-search.mjs';

const REQUIRED_FIELDS = [
  'source_id',
  'source_name',
  'source_url',
  'source_type',
  'geographic_coverage',
  'license_policy_url',
  'allowed_licenses',
  'commercial_use',
  'derivatives_allowed',
  'attribution_required',
  'api_available',
  'api_url',
  'geo_search_available',
  'bulk_access_allowed',
  'priority',
  'cascade_step',
  'automation',
  'default_license_decision',
  'verification_status',
  'last_verified_at',
  'notes',
];

test('registry holds 61 sources with the agreed schema', () => {
  const registry = loadSourceRegistry();
  assert.equal(registry.sources.length, 61);
  assert.equal(registry.source_count, 61);
  for (const source of registry.sources) {
    for (const field of REQUIRED_FIELDS) {
      assert.ok(Object.hasOwn(source, field), `${source.source_id} is missing ${field}`);
    }
    assert.match(source.source_id, /^[a-z0-9_]+$/);
    assert.ok(['P0', 'P1', 'P2', 'P3'].includes(source.priority), `${source.source_id} priority`);
    assert.ok(
      ['auto', 'api_key', 'manual'].includes(source.automation),
      `${source.source_id} automation`,
    );
    assert.ok(
      LICENSE_DECISIONS.includes(source.default_license_decision),
      `${source.source_id} default_license_decision`,
    );
  }
});

test('registry ids are unique and every source is in exactly one cascade step', () => {
  const registry = loadSourceRegistry();
  const ids = registry.sources.map((source) => source.source_id);
  assert.equal(new Set(ids).size, ids.length);
  const cascadeIds = registry.cascade.flatMap((step) => step.source_ids);
  assert.equal(new Set(cascadeIds).size, cascadeIds.length, 'duplicate cascade entries');
  assert.deepEqual(findRegistryGaps(registry), { missingFromSources: [], notInCascade: [] });
});

test('cascade order puts Wikimedia Commons, Openverse and Flickr before stock banks', () => {
  const cascade = buildCascade();
  assert.equal(cascade.length, 6);
  const firstStep = cascade[0].sources.map((source) => source.source_id);
  assert.deepEqual(firstStep.slice(0, 3), ['wikimedia_commons', 'openverse', 'flickr']);
  assert.deepEqual(
    cascade.map((step) => step.step),
    [1, 2, 3, 4, 5, 6],
  );
  const stockStep = cascade.find((step) => step.id === 'universal_stock');
  assert.ok(stockStep.sources.some((source) => source.source_id === 'unsplash'));
});

test('Russian regional sources are manual and default to REVIEW or HOLD', () => {
  const regional = listSources({ source_type: 'regional_specialized' });
  assert.equal(regional.length, 13);
  for (const source of regional) {
    assert.equal(source.automation, 'manual', `${source.source_id} must stay manual`);
    assert.ok(
      ['REVIEW', 'HOLD'].includes(source.default_license_decision),
      `${source.source_id} default decision`,
    );
    assert.equal(source.verification_status, 'unverified');
  }
});

test('getSource/listSources filter by type, priority and automation', () => {
  assert.equal(getSource('pastvu').source_type, 'historical_archive');
  assert.equal(getSource('no_such_source'), undefined);
  assert.ok(listSources({ priority: 'P0' }).every((source) => source.priority === 'P0'));
  assert.ok(listSources({ automation: 'api_key' }).every((s) => s.automation === 'api_key'));
  assert.equal(listSources({ source_type: 'museum_collection' }).length, 10);
});

test('license policy rules have unique ids and cover the matrix', () => {
  const policy = loadLicensePolicy();
  const ids = policy.rules.map((rule) => rule.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(policy.default_decision, 'HOLD');
  assert.equal(normalizeLicenseInput('CC BY-SA 4.0'), 'cc by sa 4 0');
});

test('license matrix: ALLOW, REVIEW, BLOCK and HOLD cases', () => {
  const allow = [
    'CC0',
    'CC0 1.0',
    'Public domain',
    'PD',
    'CC BY 4.0',
    'CC BY-SA 4.0',
    'Unsplash License',
    'Pexels License',
    'Pixabay Content License',
  ];
  const review = [
    'CC BY-ND 4.0',
    'no known copyright restrictions',
    'GFDL',
    'etalab-2.0',
    'source license: PastVu (check rights)',
  ];
  const block = ['CC BY-NC 4.0', 'CC BY-NC-SA 4.0', 'CC BY-NC-ND 4.0', 'All rights reserved', 'Fair use'];
  const hold = ['', 'unknown', 'individual'];
  for (const value of allow) assert.equal(licenseDecision(value).decision, 'ALLOW', value);
  for (const value of review) assert.equal(licenseDecision(value).decision, 'REVIEW', value);
  for (const value of block) assert.equal(licenseDecision(value).decision, 'BLOCK', value);
  for (const value of hold) assert.equal(licenseDecision(value).decision, 'HOLD', value);
});

test('license decision exposes commercial use and attribution flags', () => {
  const bySa = licenseDecision('CC BY-SA 4.0');
  assert.equal(bySa.commercial_use, 'allowed');
  assert.equal(bySa.derivatives_allowed, 'allowed');
  assert.equal(bySa.attribution_required, 'yes');
  const nc = licenseDecision('CC BY-NC-SA 4.0');
  assert.equal(nc.commercial_use, 'blocked');
  const nd = licenseDecision('CC BY-ND 4.0');
  assert.equal(nd.decision, 'REVIEW');
  assert.equal(nd.derivatives_allowed, 'blocked');
});

test('rankCandidates keeps REVIEW only with includeReview and drops HOLD', () => {
  const base = { width: 1600, height: 900 };
  const candidates = [
    {
      ...base,
      id: 'allow',
      title: 'Ufa city hall',
      directUrl: 'https://example.test/a.jpg',
      landingUrl: 'https://example.test/a',
      license: { label: 'CC BY-SA 4.0' },
    },
    {
      ...base,
      id: 'review',
      title: 'Ufa old photo',
      directUrl: 'https://example.test/b.jpg',
      landingUrl: 'https://example.test/b',
      license: { label: 'source license: PastVu (check rights)' },
    },
    {
      ...base,
      id: 'hold',
      title: 'Ufa unknown rights',
      directUrl: 'https://example.test/c.jpg',
      landingUrl: 'https://example.test/c',
      license: { label: 'individual' },
    },
    {
      ...base,
      id: 'block',
      title: 'Ufa noncommercial',
      directUrl: 'https://example.test/d.jpg',
      landingUrl: 'https://example.test/d',
      license: { label: 'CC BY-NC-SA 4.0' },
    },
  ];
  const strict = rankCandidates(candidates, tokenize('Ufa'), { minWidth: 800 });
  assert.deepEqual(strict.map((c) => c.id), ['allow']);
  assert.equal(strict[0].decision, 'ALLOW');
  const relaxed = rankCandidates(candidates, tokenize('Ufa'), { minWidth: 800, includeReview: true });
  assert.deepEqual(relaxed.map((c) => c.id).sort(), ['allow', 'review']);
  assert.equal(relaxed.find((c) => c.id === 'review').decision, 'REVIEW');
});

test('rankCandidates keeps photos with unknown dimensions', () => {
  const ranked = rankCandidates(
    [
      {
        id: 'pastvu-like',
        title: 'Уфа, ледяная горка',
        directUrl: 'https://pastvu.com/_p/d/x.jpg',
        landingUrl: 'https://pastvu.com/p/1',
        width: 0,
        height: 0,
        license: { label: 'source license: PastVu (check rights)' },
      },
    ],
    tokenize('Уфа'),
    { minWidth: 800, includeReview: true },
  );
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].decision, 'REVIEW');
});

test('renderMarkdownTable prints the decision column', () => {
  const table = renderMarkdownTable([
    {
      source: 'commons',
      title: 'Ufa',
      landingUrl: 'https://commons.wikimedia.org/wiki/File:Ufa.jpg',
      author: 'A',
      license: { label: 'CC BY-SA 4.0' },
      width: 1600,
      height: 900,
      score: 100,
      decision: 'ALLOW',
    },
  ]);
  assert.match(table.split('\n')[0], /decision \|$/);
  assert.match(table.split('\n')[2], /ALLOW \|$/);
});
