import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { PublicSessionDto } from './types/public.js';

const READ_MODEL_SCHEMA_VERSION = 1 as const;
const LOCK_RETRY_MS = 25;
const LOCK_TIMEOUT_MS = 10_000;

export type CatalogFacetCandidate = Pick<
  PublicSessionDto,
  | 'id'
  | 'slug'
  | 'groupKey'
  | 'title'
  | 'city'
  | 'citySlug'
  | 'sourceCitySlug'
  | 'destination'
  | 'venue'
  | 'venueSlug'
  | 'category'
  | 'subcategories'
  | 'tags'
  | 'catalogCategory'
  | 'catalogSubcategory'
  | 'catalogLists'
  | 'landingSlugs'
  | 'startsAt'
  | 'timeBucket'
  | 'timeZone'
  | 'kind'
  | 'sourceStatus'
  | 'priceFrom'
  | 'ageLimit'
  | 'upcomingSlots'
>;

export interface CatalogReadModelManifest {
  schemaVersion: typeof READ_MODEL_SCHEMA_VERSION;
  revisionId: string;
  status: 'published';
  builtAt: number;
  publishedAt: number;
  source: { snapshotVersion: 1 | 2 | 3; snapshotBuiltAt: number; sessionCount: number };
  dependencies: { cityPartitions: 'final-grouped-sessions'; facetCandidates: 'final-grouped-sessions' };
  cityAliases: Record<string, string[]>;
  partitions: Record<string, { file: string; sha256: string; bytes: number; itemCount: number }>;
  facetCandidates: { file: string; sha256: string; bytes: number; itemCount: number };
  counts: { cityPartitions: number; sessions: number; facetCandidates: number };
}

export interface CatalogCityReadLease {
  manifest: CatalogReadModelManifest;
  city: string;
  sessions: PublicSessionDto[];
  facetCandidates: CatalogFacetCandidate[];
  release(): Promise<void>;
}

export type CatalogReadModelSnapshotInput = {
  version: 1 | 2 | 3;
  builtAt: number;
  sessions: PublicSessionDto[];
};

type LeaseRecord = { pid: number; hostname: string; createdAt: number };

function sha256(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

function cityKey(value: unknown): string {
  return String(value || '').trim().toLowerCase();
}

function cityAliases(session: PublicSessionDto): string[] {
  return [...new Set([
    session.city,
    session.destination,
    session.citySlug,
    session.sourceCitySlug,
  ].map(cityKey).filter(Boolean))];
}

function canonicalCityKey(session: PublicSessionDto): string {
  return cityKey(session.citySlug || session.sourceCitySlug || session.city || session.destination);
}

function matchesCatalogCity(session: PublicSessionDto, city: string): boolean {
  if (session.city === city || session.destination === city) return true;
  const requested = city.trim().toLowerCase();
  if (!requested) return true;
  const citySlug = String(session.citySlug || '').trim().toLowerCase();
  const sourceCitySlug = String(session.sourceCitySlug || '').trim().toLowerCase();
  return (Boolean(citySlug) && citySlug === requested) || (Boolean(sourceCitySlug) && sourceCitySlug === requested);
}

function cityPartitionFile(key: string): string {
  return `${createHash('sha256').update(key).digest('hex').slice(0, 24)}.json`;
}

function projectFacetCandidate(session: PublicSessionDto): CatalogFacetCandidate {
  const candidate: Record<string, unknown> = {
    id: session.id,
    slug: session.slug,
    groupKey: session.groupKey,
    title: session.title,
    city: session.city,
    citySlug: session.citySlug,
    sourceCitySlug: session.sourceCitySlug,
    destination: session.destination,
    venue: session.venue,
    venueSlug: session.venueSlug,
    category: session.category,
    subcategories: session.subcategories,
    tags: session.tags,
    catalogCategory: session.catalogCategory,
    catalogSubcategory: session.catalogSubcategory,
    catalogLists: session.catalogLists,
    landingSlugs: session.landingSlugs,
    startsAt: session.startsAt,
    timeBucket: session.timeBucket,
    timeZone: session.timeZone,
    kind: session.kind,
    sourceStatus: session.sourceStatus,
    priceFrom: session.priceFrom,
    ageLimit: session.ageLimit,
    upcomingSlots: session.upcomingSlots?.map((slot) => ({ startsAt: slot.startsAt })),
  };
  for (const key of Object.keys(candidate)) if (candidate[key] === undefined) delete candidate[key];
  return candidate as unknown as CatalogFacetCandidate;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isManifest(value: unknown): value is CatalogReadModelManifest {
  if (!isObject(value) || value.schemaVersion !== READ_MODEL_SCHEMA_VERSION || value.status !== 'published') return false;
  if (typeof value.revisionId !== 'string' || !/^[a-f0-9-]{36}$/.test(value.revisionId)) return false;
  if (!Number.isFinite(value.builtAt) || !Number.isFinite(value.publishedAt)) return false;
  if (!isObject(value.source) || !isObject(value.partitions) || !isObject(value.cityAliases) || !isObject(value.facetCandidates) || !isObject(value.counts)) return false;
  if (value.source.snapshotVersion !== 1 && value.source.snapshotVersion !== 2 && value.source.snapshotVersion !== 3) return false;
  if (!Number.isFinite(value.source.snapshotBuiltAt) || !Number.isInteger(value.source.sessionCount)) return false;
  if (typeof value.facetCandidates.file !== 'string' || typeof value.facetCandidates.sha256 !== 'string' ||
    !Number.isInteger(value.facetCandidates.bytes) || !Number.isInteger(value.facetCandidates.itemCount)) return false;
  const partitions = value.partitions as Record<string, unknown>;
  return Object.values(value.partitions).every((partition) =>
    isObject(partition) && typeof partition.file === 'string' && typeof partition.sha256 === 'string' &&
    Number.isInteger(partition.itemCount) && Number.isInteger(partition.bytes),
  ) && Object.values(value.cityAliases).every((keys) => Array.isArray(keys) && keys.every((key) => typeof key === 'string' && Object.hasOwn(partitions, key))) &&
    Number.isInteger(value.counts.cityPartitions) && Number.isInteger(value.counts.sessions) && Number.isInteger(value.counts.facetCandidates);
}

async function writeJson(filePath: string, value: unknown): Promise<{ sha256: string; bytes: number }> {
  const json = JSON.stringify(value);
  const bytes = Buffer.byteLength(json, 'utf8');
  await fs.writeFile(filePath, json, { encoding: 'utf8', flag: 'wx' });
  return { sha256: sha256(json), bytes };
}

async function readVerifiedJson<T>(root: string, record: { file: string; sha256: string; bytes: number }): Promise<T> {
  const filePath = path.resolve(root, record.file);
  if (!filePath.startsWith(`${path.resolve(root)}${path.sep}`)) throw new Error('Catalog read model path escapes revision');
  const raw = await fs.readFile(filePath, 'utf8');
  if (Buffer.byteLength(raw, 'utf8') !== record.bytes || sha256(raw) !== record.sha256) {
    throw new Error(`Catalog read model checksum mismatch: ${record.file}`);
  }
  return JSON.parse(raw) as T;
}

async function acquireCatalogReadModelLock(root: string): Promise<() => Promise<void>> {
  const lockDir = path.join(root, '.coordination-lock');
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  await fs.mkdir(root, { recursive: true });
  while (Date.now() < deadline) {
    try {
      await fs.mkdir(lockDir);
      await fs.writeFile(path.join(lockDir, 'owner.json'), JSON.stringify({ pid: process.pid, hostname: process.env.COMPUTERNAME || process.env.HOSTNAME || 'unknown', createdAt: Date.now() }), { flag: 'wx' });
      return async () => fs.rm(lockDir, { recursive: true, force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        const owner = JSON.parse(await fs.readFile(path.join(lockDir, 'owner.json'), 'utf8')) as LeaseRecord;
        const hostname = process.env.COMPUTERNAME || process.env.HOSTNAME || os.hostname();
        const stale = owner.hostname === hostname && Number.isInteger(owner.pid) && !isProcessAlive(owner.pid);
        if (stale) {
          await clearStaleLock(lockDir, owner);
          continue;
        }
      } catch (readError) {
        if ((readError as NodeJS.ErrnoException).code !== 'ENOENT' && !(readError instanceof SyntaxError)) throw readError;
        const stat = await fs.stat(lockDir).catch(() => null);
        if (stat && Date.now() - stat.mtimeMs > LOCK_TIMEOUT_MS) await clearStaleLock(lockDir, null, stat);
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
    }
  }
  throw new Error(`Timed out waiting for catalog read model lock: ${lockDir}`);
}

async function clearStaleLock(
  lockDir: string,
  expectedOwner: LeaseRecord | null,
  expectedStat?: { ino: number; birthtimeMs: number; mtimeMs: number },
): Promise<void> {
  const breakerPath = path.join(lockDir, '.stale-breaker');
  const breakerToken = randomUUID();
  try {
    await fs.writeFile(breakerPath, breakerToken, { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST' || (error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }

  let removed = false;
  try {
    if (expectedOwner) {
      const ownerNow = JSON.parse(await fs.readFile(path.join(lockDir, 'owner.json'), 'utf8')) as LeaseRecord;
      const sameOwner = ownerNow.pid === expectedOwner.pid && ownerNow.hostname === expectedOwner.hostname && ownerNow.createdAt === expectedOwner.createdAt;
      const hostname = process.env.COMPUTERNAME || process.env.HOSTNAME || os.hostname();
      if (!sameOwner || ownerNow.hostname !== hostname || isProcessAlive(ownerNow.pid)) return;
    } else {
      try {
        await fs.readFile(path.join(lockDir, 'owner.json'), 'utf8');
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      const stat = await fs.stat(lockDir);
      if (!expectedStat || stat.ino !== expectedStat.ino || stat.birthtimeMs !== expectedStat.birthtimeMs || Date.now() - expectedStat.mtimeMs <= LOCK_TIMEOUT_MS) return;
    }
    await fs.rm(lockDir, { recursive: true, force: true });
    removed = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  } finally {
    if (!removed) {
      const token = await fs.readFile(breakerPath, 'utf8').catch(() => '');
      if (token === breakerToken) await fs.rm(breakerPath, { force: true }).catch(() => undefined);
    }
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function buildCatalogReadModel(snapshot: CatalogReadModelSnapshotInput): {
  cityPartitions: Map<string, PublicSessionDto[]>;
  cityAliases: Map<string, Set<string>>;
  facetCandidates: CatalogFacetCandidate[];
} {
  const cityPartitions = new Map<string, PublicSessionDto[]>();
  const aliases = new Map<string, Set<string>>();
  const facetCandidates = snapshot.sessions.map(projectFacetCandidate);
  for (const session of snapshot.sessions) {
    const canonical = canonicalCityKey(session);
    if (!canonical) continue;
    const partition = cityPartitions.get(canonical) || [];
    partition.push(session);
    cityPartitions.set(canonical, partition);
    for (const alias of cityAliases(session)) {
      const keys = aliases.get(alias) || new Set<string>();
      keys.add(canonical);
      aliases.set(alias, keys);
    }
  }
  return { cityPartitions, cityAliases: aliases, facetCandidates };
}

/** Publish immutable files first; the single current manifest is the atomic revision switch. */
export async function publishCatalogReadModel(
  root: string,
  snapshot: CatalogReadModelSnapshotInput,
): Promise<CatalogReadModelManifest> {
  if (![1, 2, 3].includes(snapshot.version) || !Number.isFinite(snapshot.builtAt) || !Array.isArray(snapshot.sessions) || snapshot.sessions.length === 0) {
    throw new Error('Refusing to publish an empty or invalid catalog read model');
  }
  const revisionId = randomUUID();
  const stagingDir = path.join(root, 'revisions', `.${revisionId}.staging`);
  const revisionDir = path.join(root, 'revisions', revisionId);
  let manifest!: CatalogReadModelManifest;
  try {
    await fs.mkdir(path.join(stagingDir, 'cities'), { recursive: true });
    await fs.mkdir(path.join(stagingDir, 'global'), { recursive: true });
    const { cityPartitions, cityAliases, facetCandidates } = buildCatalogReadModel(snapshot);
    const partitions: CatalogReadModelManifest['partitions'] = {};

    for (const [key, sessions] of cityPartitions) {
      const file = `cities/${cityPartitionFile(key)}`;
      const written = await writeJson(path.join(stagingDir, file), sessions);
      partitions[key] = { file, ...written, itemCount: sessions.length };
    }

    const facetFile = 'global/facet-candidates.json';
    const facetsWritten = await writeJson(path.join(stagingDir, facetFile), facetCandidates);
    manifest = {
      schemaVersion: READ_MODEL_SCHEMA_VERSION,
      revisionId,
      status: 'published',
      builtAt: snapshot.builtAt,
      publishedAt: Date.now(),
      source: { snapshotVersion: snapshot.version, snapshotBuiltAt: snapshot.builtAt, sessionCount: snapshot.sessions.length },
      dependencies: { cityPartitions: 'final-grouped-sessions', facetCandidates: 'final-grouped-sessions' },
      cityAliases: Object.fromEntries([...cityAliases].map(([key, values]) => [key, [...values].sort()])),
      partitions,
      facetCandidates: { file: facetFile, ...facetsWritten, itemCount: facetCandidates.length },
      counts: { cityPartitions: Object.keys(partitions).length, sessions: snapshot.sessions.length, facetCandidates: facetCandidates.length },
    };
    await writeJson(path.join(stagingDir, 'manifest.json'), manifest);
  } catch (error) {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }

  const releaseLock = await acquireCatalogReadModelLock(root);
  let published: CatalogReadModelManifest;
  try {
    let current: CatalogReadModelManifest | null = null;
    try {
      const parsed = JSON.parse(await fs.readFile(path.join(root, 'current.json'), 'utf8')) as unknown;
      if (!isManifest(parsed)) throw new Error('Invalid current catalog read model manifest');
      current = parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    // Do not let a slower older build replace a newer revision or republish an unchanged timestamp.
    if (current && current.builtAt >= snapshot.builtAt) {
      await fs.rm(stagingDir, { recursive: true, force: true });
      published = current;
    } else {
      await fs.rename(stagingDir, revisionDir);
      const currentTemp = path.join(root, `.current.${revisionId}.tmp`);
      await fs.writeFile(currentTemp, JSON.stringify(manifest), { flag: 'wx' });
      await fs.rename(currentTemp, path.join(root, 'current.json'));
      published = manifest;
    }
  } finally {
    await releaseLock();
  }
  // Cleanup is best effort; a published revision remains valid if cleanup cannot run.
  await pruneCatalogReadModelRevisions(root, 3).catch(() => []);
  return published;
}

/** Keep the lease alive while the caller uses both city sessions and global facet candidates. */
export async function withCatalogCityPartition<T>(
  root: string,
  requestedCity: string,
  use: (lease: CatalogCityReadLease) => Promise<T> | T,
): Promise<T | null> {
  const key = cityKey(requestedCity);
  if (!key) return null;
  const releaseLock = await acquireCatalogReadModelLock(root);
  let lockHeld = true;
  let leasePath: string | null = null;
  let lease: CatalogCityReadLease | null = null;
  try {
    const current = JSON.parse(await fs.readFile(path.join(root, 'current.json'), 'utf8')) as unknown;
    if (!isManifest(current)) throw new Error('Invalid catalog read model manifest');
    const revisionDir = path.join(root, 'revisions', current.revisionId);
    const partitionKeys = current.cityAliases[key] || (current.partitions[key] ? [key] : []);
    if (!partitionKeys.length) return null;
    const leasesDir = path.join(revisionDir, 'leases');
    await fs.mkdir(leasesDir, { recursive: true });
    leasePath = path.join(leasesDir, `${process.pid}-${randomUUID()}.json`);
    await fs.writeFile(leasePath, JSON.stringify({ pid: process.pid, hostname: process.env.COMPUTERNAME || process.env.HOSTNAME || 'unknown', createdAt: Date.now() } satisfies LeaseRecord), { flag: 'wx' });
    await releaseLock();
    lockHeld = false;
    let sessions: PublicSessionDto[];
    let facetCandidates: CatalogFacetCandidate[];
    try {
      const partitionRows = await Promise.all(partitionKeys.map(async (partitionKey) => {
        const partition = current.partitions[partitionKey];
        if (!partition) throw new Error(`Catalog read model alias references missing partition: ${partitionKey}`);
        const rows = await readVerifiedJson<PublicSessionDto[]>(revisionDir, { file: partition.file, sha256: partition.sha256, bytes: partition.bytes });
        if (!Array.isArray(rows) || rows.length !== partition.itemCount) throw new Error('Catalog read model partition item count mismatch');
        return rows;
      }));
      [sessions, facetCandidates] = await Promise.all([
        Promise.resolve(partitionRows.flat().filter((session) => matchesCatalogCity(session, requestedCity))),
        readVerifiedJson<CatalogFacetCandidate[]>(revisionDir, current.facetCandidates),
      ]);
    } catch (error) {
      await fs.rm(leasePath, { force: true });
      leasePath = null;
      throw error;
    }
    if (!Array.isArray(facetCandidates) || facetCandidates.length !== current.facetCandidates.itemCount) {
      await fs.rm(leasePath, { force: true });
      leasePath = null;
      throw new Error('Catalog read model item count mismatch');
    }
    lease = { manifest: current, city: key, sessions, facetCandidates, release: async () => { if (leasePath) await fs.rm(leasePath, { force: true }); } };
  } finally {
    if (lockHeld) await releaseLock();
  }
  if (!lease) return null;
  try {
    return await use(lease);
  } finally {
    await lease.release();
  }
}

/** Atomically select a retained, fully validated revision as current. */
export async function rollbackCatalogReadModel(root: string, revisionId: string): Promise<CatalogReadModelManifest> {
  if (!/^[a-f0-9-]{36}$/.test(revisionId)) throw new Error('Invalid catalog read model revision id');
  const releaseLock = await acquireCatalogReadModelLock(root);
  try {
    const revisionDir = path.join(root, 'revisions', revisionId);
    const manifest = JSON.parse(await fs.readFile(path.join(revisionDir, 'manifest.json'), 'utf8')) as unknown;
    if (!isManifest(manifest) || manifest.revisionId !== revisionId) throw new Error('Invalid rollback revision manifest');
    await readVerifiedJson<CatalogFacetCandidate[]>(revisionDir, manifest.facetCandidates);
    for (const partition of Object.values(manifest.partitions)) {
      await readVerifiedJson<PublicSessionDto[]>(revisionDir, partition);
    }
    const currentPath = path.join(root, 'current.json');
    const currentTemp = path.join(root, `.current.${revisionId}.${randomUUID()}.tmp`);
    await fs.writeFile(currentTemp, JSON.stringify(manifest), { flag: 'wx' });
    await fs.rename(currentTemp, currentPath);
    return manifest;
  } finally {
    await releaseLock();
  }
}

/** Retain current and recent revisions; never remove a revision while a live reader lease exists. */
export async function pruneCatalogReadModelRevisions(root: string, retain = 3): Promise<string[]> {
  const keepCount = Math.max(1, Math.trunc(retain));
  const releaseLock = await acquireCatalogReadModelLock(root);
  try {
    const current = JSON.parse(await fs.readFile(path.join(root, 'current.json'), 'utf8')) as unknown;
    if (!isManifest(current)) throw new Error('Invalid catalog read model manifest');
    const revisionsRoot = path.join(root, 'revisions');
    const entries = await fs.readdir(revisionsRoot, { withFileTypes: true });
    const manifests = await Promise.all(entries.filter((entry) => entry.isDirectory() && /^[a-f0-9-]{36}$/.test(entry.name)).map(async (entry) => {
      const dir = path.join(revisionsRoot, entry.name);
      try {
        const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8')) as unknown;
        return isManifest(manifest) ? { dir, manifest } : null;
      } catch { return null; }
    }));
    const ordered = manifests.filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((left, right) => right.manifest.publishedAt - left.manifest.publishedAt);
    const retainedIds = new Set([current.revisionId, ...ordered.slice(0, keepCount).map((item) => item.manifest.revisionId)]);
    const removed: string[] = [];
    for (const item of ordered) {
      if (retainedIds.has(item.manifest.revisionId)) continue;
      const leasesDir = path.join(item.dir, 'leases');
      const leaseFiles = await fs.readdir(leasesDir).catch(() => []);
      let hasLiveReader = false;
      for (const leaseFile of leaseFiles) {
        const fullPath = path.join(leasesDir, leaseFile);
        try {
          const lease = JSON.parse(await fs.readFile(fullPath, 'utf8')) as LeaseRecord;
        const hostname = process.env.COMPUTERNAME || process.env.HOSTNAME || os.hostname();
          if (lease.hostname !== hostname || isProcessAlive(lease.pid)) hasLiveReader = true;
          else await fs.rm(fullPath, { force: true });
        } catch { hasLiveReader = true; }
      }
      if (!hasLiveReader) {
        await fs.rm(item.dir, { recursive: true, force: true });
        removed.push(item.manifest.revisionId);
      }
    }
    return removed;
  } finally {
    await releaseLock();
  }
}
