import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { PublicSessionDto } from './types/public.js';
import {
  buildCatalogReadModel,
  getCatalogReadModelCacheStats,
  pruneCatalogReadModelRevisions,
  publishCatalogReadModel,
  rollbackCatalogReadModel,
  withCatalogCityPartition,
} from './catalog-read-model.js';

function session(id: string, city: string, citySlug: string, overrides: Partial<PublicSessionDto> = {}): PublicSessionDto {
  return {
    id,
    title: `Synthetic event ${id}`,
    city,
    citySlug,
    sourceCitySlug: null,
    destination: city,
    destinationType: 'CITY',
    venue: `Venue ${id}`,
    venueSlug: `venue-${id}`,
    venueKind: 'institution',
    category: 'Театр',
    sourceCategory: 'Театр',
    subcategories: ['Спектакли'],
    tags: ['family'],
    startsAt: '2026-12-06T10:00:00.000Z',
    dateLabel: '6 декабря',
    timeLabel: '13:00',
    timeBucket: 'day',
    timeZone: 'Europe/Moscow',
    priceFrom: 1200,
    ageLimit: '6+',
    imageUrl: 'https://benchmark.invalid/event.jpg',
    description: 'This payload must not be copied into facet candidates',
    upcomingSlots: [{ startsAt: '2026-12-06T10:00:00.000Z', dateLabel: '6 декабря', timeLabel: '13:00' }],
    ...overrides,
  } as PublicSessionDto;
}

function matchesCity(sessionDto: PublicSessionDto, city: string): boolean {
  if (sessionDto.city === city || sessionDto.destination === city) return true;
  const requested = city.trim().toLowerCase();
  if (!requested) return true;
  const citySlug = String(sessionDto.citySlug || '').trim().toLowerCase();
  const sourceCitySlug = String(sessionDto.sourceCitySlug || '').trim().toLowerCase();
  return (Boolean(citySlug) && citySlug === requested) || (Boolean(sourceCitySlug) && sourceCitySlug === requested);
}

async function tempReadModel(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'daibilet-read-model-'));
}

test('city partitions preserve current city matching and carry only compact global filter candidates', () => {
  const sessions = [
    session('spb', 'Санкт-Петербург', 'spb', { destination: 'Санкт-Петербург' }),
    session('spb-suburb', 'Гатчина', 'gatchina', { sourceCitySlug: 'spb' }),
    session('moscow', 'Москва', 'moskva', { destination: 'Москва' }),
  ];
  const model = buildCatalogReadModel({ version: 3, builtAt: 1, sessions });
  const expected = sessions.filter((item) => matchesCity(item, 'spb'));
  const keys = [...(model.cityAliases.get('spb') || [])];
  const candidates = keys.flatMap((key) => model.cityPartitions.get(key) || []);
  assert.deepEqual(candidates.filter((item) => matchesCity(item, 'spb')), expected);
  assert.deepEqual([...(model.cityAliases.get('санкт-петербург') || [])], ['spb']);
  assert.deepEqual(model.facetCandidates.map((item) => item.id), sessions.map((item) => item.id));
  assert.equal('description' in model.facetCandidates[0]!, false);
  assert.deepEqual(model.facetCandidates[0]?.upcomingSlots, [{ startsAt: '2026-12-06T10:00:00.000Z' }]);
});

test('builder rejects sessions without a canonical geographic key instead of silently dropping them', () => {
  assert.throws(() => buildCatalogReadModel({ version: 3, builtAt: 1, sessions: [session('missing-city', '', '')] }), /missing canonical geographic key: missing-city/);
});

test('unknown city returns an empty partition with pinned global facet candidates', async () => {
  const root = await tempReadModel();
  try {
    const published = await publishCatalogReadModel(root, { version: 3, builtAt: 100, sessions: [session('spb', 'Санкт-Петербург', 'spb'), session('msk', 'Москва', 'moskva')] });
    const result = await withCatalogCityPartition(root, 'unknown-city', (lease) => ({
      revisionId: lease.manifest.revisionId,
      sessions: lease.sessions,
      facetIds: lease.facetCandidates.map((item) => item.id),
    }));
    assert.deepEqual(result, { revisionId: published.revisionId, sessions: [], facetIds: ['spb', 'msk'] });
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('publication is immutable and city reader pins one revision while exposing global facet candidates', async () => {
  const root = await tempReadModel();
  try {
    const first = await publishCatalogReadModel(root, { version: 3, builtAt: 100, sessions: [session('spb', 'Санкт-Петербург', 'spb'), session('msk', 'Москва', 'moskva')] });
    let reachedReader!: () => void;
    let finishReader!: () => void;
    const reached = new Promise<void>((resolve) => { reachedReader = resolve; });
    const finish = new Promise<void>((resolve) => { finishReader = resolve; });
    const reader = withCatalogCityPartition(root, 'spb', async (lease) => {
      reachedReader();
      await finish;
      assert.equal(lease.manifest.revisionId, first.revisionId);
      assert.deepEqual(lease.sessions.map((item) => item.id), ['spb']);
      assert.deepEqual(lease.facetCandidates.map((item) => item.id), ['spb', 'msk']);
    });
    await reached;
    const second = await publishCatalogReadModel(root, { version: 3, builtAt: 200, sessions: [session('spb-next', 'Санкт-Петербург', 'spb'), session('msk', 'Москва', 'moskva')] });
    assert.notEqual(first.revisionId, second.revisionId);
    assert.deepEqual(await pruneCatalogReadModelRevisions(root, 1), []);
    finishReader();
    await reader;
    assert.deepEqual(await pruneCatalogReadModelRevisions(root, 1), [first.revisionId]);
    const current = await withCatalogCityPartition(root, 'spb', (lease) => lease.sessions.map((item) => item.id));
    assert.deepEqual(current, ['spb-next']);
    const cache = getCatalogReadModelCacheStats();
    assert.ok(cache.partitionEntries <= 8);
    assert.ok(cache.partitionBytes <= 32 * 1024 * 1024);
    assert.ok(cache.facetEntries <= 2);
    assert.ok(cache.facetBytes <= 64 * 1024 * 1024);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('failed empty publication leaves the last published revision current', async () => {
  const root = await tempReadModel();
  try {
    const first = await publishCatalogReadModel(root, { version: 3, builtAt: 100, sessions: [session('spb', 'Санкт-Петербург', 'spb')] });
    const stale = await publishCatalogReadModel(root, { version: 3, builtAt: 100, sessions: [session('spb-stale', 'Санкт-Петербург', 'spb')] });
    assert.equal(stale.revisionId, first.revisionId);
    await assert.rejects(() => publishCatalogReadModel(root, { version: 3, builtAt: 200, sessions: [] }), /empty or invalid catalog read model/);
    const current = await withCatalogCityPartition(root, 'spb', (lease) => lease.manifest.revisionId);
    assert.equal(current, first.revisionId);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('rollback restores a retained revision and rejects corrupted immutable files', async () => {
  const root = await tempReadModel();
  try {
    const first = await publishCatalogReadModel(root, { version: 3, builtAt: 100, sessions: [session('spb-old', 'Санкт-Петербург', 'spb')] });
    const second = await publishCatalogReadModel(root, { version: 3, builtAt: 200, sessions: [session('spb-new', 'Санкт-Петербург', 'spb')] });
    await rollbackCatalogReadModel(root, first.revisionId);
    const restored = await withCatalogCityPartition(root, 'spb', (lease) => ({ id: lease.sessions[0]?.id, revision: lease.manifest.revisionId }));
    assert.deepEqual(restored, { id: 'spb-old', revision: first.revisionId });
    await rollbackCatalogReadModel(root, second.revisionId);
    const secondPartition = second.partitions.spb;
    assert.ok(secondPartition);
    const secondFile = path.join(root, 'revisions', second.revisionId, secondPartition.file);
    await fs.writeFile(secondFile, '[]');
    await assert.rejects(() => withCatalogCityPartition(root, 'spb', (lease) => lease.sessions), /checksum mismatch/);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('corrupt current.json recovers to the newest fully verified immutable revision', async () => {
  const root = await tempReadModel();
  try {
    const first = await publishCatalogReadModel(root, { version: 3, builtAt: 100, sessions: [session('old', 'Санкт-Петербург', 'spb')] });
    const second = await publishCatalogReadModel(root, { version: 3, builtAt: 200, sessions: [session('new', 'Санкт-Петербург', 'spb')] });
    await fs.writeFile(path.join(root, 'current.json'), '{truncated');
    const recovered = await withCatalogCityPartition(root, 'spb', (lease) => ({ revisionId: lease.manifest.revisionId, id: lease.sessions[0]?.id }));
    assert.deepEqual(recovered, { revisionId: second.revisionId, id: 'new' });
    assert.notEqual(recovered?.revisionId, first.revisionId);
    const repaired = JSON.parse(await fs.readFile(path.join(root, 'current.json'), 'utf8')) as { revisionId: string };
    assert.equal(repaired.revisionId, second.revisionId);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('facet candidates are cached by revision and partition cache stays within entry and byte bounds', async () => {
  const root = await tempReadModel();
  try {
    const cities = Array.from({ length: 12 }, (_, index) => session(`city-${index}`, `City ${index}`, `city-${index}`));
    const manifest = await publishCatalogReadModel(root, { version: 3, builtAt: 100, sessions: cities });
    const facetPath = path.join(root, 'revisions', manifest.revisionId, manifest.facetCandidates.file);
    const first = await withCatalogCityPartition(root, 'city-0', (lease) => lease.sessions[0]?.id);
    assert.equal(first, 'city-0');
    await fs.writeFile(facetPath, 'corrupted after cache population');
    const next = await withCatalogCityPartition(root, 'city-1', (lease) => lease.sessions[0]?.id);
    assert.equal(next, 'city-1');
    await Promise.all(cities.slice(2).map((city) => withCatalogCityPartition(root, city.citySlug || '', (lease) => lease.sessions.length)));
    const stats = getCatalogReadModelCacheStats();
    assert.ok(stats.partitionEntries <= 8);
    assert.ok(stats.partitionBytes <= 32 * 1024 * 1024);
    assert.ok(stats.facetEntries <= 2);
    assert.ok(stats.facetBytes <= 64 * 1024 * 1024);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('pruning clears stale interrupted publication artifacts without changing current revision', async () => {
  const root = await tempReadModel();
  try {
    const current = await publishCatalogReadModel(root, { version: 3, builtAt: 100, sessions: [session('spb', 'Санкт-Петербург', 'spb')] });
    const abandonedRevision = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const staging = path.join(root, 'revisions', `.${abandonedRevision}.staging`);
    const orphanTemp = path.join(root, `.current.${abandonedRevision}.tmp`);
    await fs.mkdir(staging, { recursive: true });
    await fs.writeFile(path.join(staging, 'partial.json'), '{');
    await fs.writeFile(orphanTemp, '{');
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await fs.utimes(staging, old, old);
    await fs.utimes(orphanTemp, old, old);
    await pruneCatalogReadModelRevisions(root, 1);
    assert.equal(await fs.stat(staging).then(() => true, () => false), false);
    assert.equal(await fs.stat(orphanTemp).then(() => true, () => false), false);
    const after = await withCatalogCityPartition(root, 'spb', (lease) => lease.manifest.revisionId);
    assert.equal(after, current.revisionId);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('parallel readers share a revision and PID reuse does not preserve an unrelated stale lock', async () => {
  const root = await tempReadModel();
  try {
    const revision = await publishCatalogReadModel(root, { version: 3, builtAt: 100, sessions: [session('spb', 'Санкт-Петербург', 'spb')] });
    const reads = await Promise.all(Array.from({ length: 12 }, () =>
      withCatalogCityPartition(root, 'spb', (lease) => [lease.manifest.revisionId, lease.sessions[0]?.id]),
    ));
    assert.ok(reads.every((read) => read?.[0] === revision.revisionId && read[1] === 'spb'));

    const lockDir = path.join(root, '.coordination-lock');
    await fs.mkdir(lockDir);
    await fs.writeFile(path.join(lockDir, 'owner.json'), JSON.stringify({
      pid: process.platform === 'linux' ? process.pid : 2_000_000_000,
      hostname: os.hostname().trim().toLowerCase(),
      processStart: process.platform === 'linux' ? 'pid-reused-process-token' : null,
      createdAt: Date.now() - 1000,
    }));
    const next = await publishCatalogReadModel(root, { version: 3, builtAt: 200, sessions: [session('spb-new', 'Санкт-Петербург', 'spb')] });
    assert.equal(next.builtAt, 200);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

