import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { PublicSessionDto } from './types/public.js';
import {
  buildCatalogReadModel,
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
  } finally {
    await fs.rm(root, { recursive: true, force: true });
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
    await fs.rm(root, { recursive: true, force: true });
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
    await fs.rm(root, { recursive: true, force: true });
  }
});

