import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { DateTimeSlot } from './types/common.js';
import type { PublicSessionDto } from './types/public.js';
import { resolveProjectRoot } from './project-root.js';

const READ_MODEL_SCHEMA_VERSION = 1 as const;
const LOCK_RETRY_MS = 25;
const LOCK_TIMEOUT_MS = 10_000;
const ORPHAN_TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000;

type IncludeOptionalUndefined<T> = {
  [Key in keyof T]: {} extends Pick<T, Key> ? T[Key] | undefined : T[Key];
};

export type CatalogFacetCandidate = IncludeOptionalUndefined<Omit<Pick<
  PublicSessionDto,
  | 'id'
  | 'slug'
  | 'groupKey'
  | 'groupEventIds'
  | 'title'
  | 'city'
  | 'citySlug'
  | 'sourceCitySlug'
  | 'destination'
  | 'venue'
  | 'venueSlug'
  | 'imageUrl'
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
>, 'upcomingSlots'>> & { upcomingSlots?: Array<Pick<DateTimeSlot, 'startsAt'>> | undefined };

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

type LeaseRecord = { pid: number; hostname: string; processStart: string | null; createdAt: number };

const partitionCacheLimit = 8;
const partitionCacheMaxBytes = 32 * 1024 * 1024;
const partitionCache = new Map<string, { rows: PublicSessionDto[]; bytes: number }>();
const partitionFlights = new Map<string, Promise<PublicSessionDto[]>>();
const facetCache = new Map<string, { rows: CatalogFacetCandidate[]; bytes: number }>();
const facetFlights = new Map<string, Promise<CatalogFacetCandidate[]>>();
const facetCacheMaxBytes = 64 * 1024 * 1024;

export function resolveCatalogReadModelRoot(moduleUrl?: string | URL): string {
  const configured = String(process.env.DAIBILET_CATALOG_READ_MODEL_PATH || '').trim();
  return path.resolve(configured || path.join(resolveProjectRoot(moduleUrl), 'var', 'cache', 'catalog-read-model'));
}

export function getCatalogReadModelCacheStats(): { partitionEntries: number; partitionBytes: number; facetEntries: number; facetBytes: number } {
  return {
    partitionEntries: partitionCache.size,
    partitionBytes: [...partitionCache.values()].reduce((sum, item) => sum + item.bytes, 0),
    facetEntries: facetCache.size,
    facetBytes: [...facetCache.values()].reduce((sum, item) => sum + item.bytes, 0),
  };
}

function hostnameIdentity(): string {
  return os.hostname().trim().toLowerCase();
}

function processStartIdentity(pid: number): string | null {
  if (process.platform !== 'linux') return null;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const close = stat.lastIndexOf(')');
    return stat.slice(close + 2).split(' ')[19] || null;
  } catch { return null; }
}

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
  const candidate: CatalogFacetCandidate = {
    id: session.id,
    slug: session.slug,
    groupKey: session.groupKey,
    groupEventIds: session.groupEventIds,
    title: session.title,
    city: session.city,
    citySlug: session.citySlug,
    sourceCitySlug: session.sourceCitySlug,
    destination: session.destination,
    venue: session.venue,
    venueSlug: session.venueSlug,
    imageUrl: session.imageUrl,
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
    ...(session.upcomingSlots ? { upcomingSlots: session.upcomingSlots.map((slot) => ({ startsAt: slot.startsAt })) } : {}),
  };
  return candidate;
}

async function readCityPartition(
  revisionId: string,
  revisionDir: string,
  partitionKey: string,
  partition: CatalogReadModelManifest['partitions'][string],
): Promise<PublicSessionDto[]> {
  const key = `${revisionId}:${partitionKey}`;
  const cached = partitionCache.get(key);
  if (cached) {
    partitionCache.delete(key);
    partitionCache.set(key, cached);
    return cached.rows;
  }
  const existing = partitionFlights.get(key);
  if (existing) return existing;
  const flight = readVerifiedJson<PublicSessionDto[]>(revisionDir, partition).then((rows) => {
    if (!Array.isArray(rows) || rows.length !== partition.itemCount) throw new Error('Catalog read model partition item count mismatch');
    const bytes = partition.bytes;
    if (bytes <= partitionCacheMaxBytes) {
      partitionCache.set(key, { rows, bytes });
      let total = [...partitionCache.values()].reduce((sum, item) => sum + item.bytes, 0);
      while (partitionCache.size > partitionCacheLimit || total > partitionCacheMaxBytes) {
        const oldest = partitionCache.keys().next().value as string | undefined;
        if (!oldest) break;
        const removed = partitionCache.get(oldest);
        partitionCache.delete(oldest);
        total -= removed?.bytes || 0;
      }
    }
    return rows;
  }).finally(() => partitionFlights.delete(key));
  partitionFlights.set(key, flight);
  return flight;
}

export async function readCatalogFacetCandidates(
  revisionDir: string,
  manifest: CatalogReadModelManifest,
): Promise<CatalogFacetCandidate[]> {
  const key = manifest.revisionId;
  const cached = facetCache.get(key);
  if (cached) {
    facetCache.delete(key);
    facetCache.set(key, cached);
    return cached.rows;
  }
  const existing = facetFlights.get(key);
  if (existing) return existing;
  const flight = readVerifiedJson<CatalogFacetCandidate[]>(revisionDir, manifest.facetCandidates).then((candidates) => {
    if (!Array.isArray(candidates) || candidates.length !== manifest.facetCandidates.itemCount) {
      throw new Error('Catalog read model facet candidate count mismatch');
    }
    if (manifest.facetCandidates.bytes > facetCacheMaxBytes) {
      throw new Error(`Catalog facet index exceeds bounded cache capacity (${facetCacheMaxBytes} bytes)`);
    }
    facetCache.set(key, { rows: candidates, bytes: manifest.facetCandidates.bytes });
    let total = [...facetCache.values()].reduce((sum, item) => sum + item.bytes, 0);
    while (facetCache.size > 2 || total > facetCacheMaxBytes) {
      const oldest = facetCache.keys().next().value as string | undefined;
      if (!oldest) break;
      const removed = facetCache.get(oldest);
      facetCache.delete(oldest);
      total -= removed?.bytes || 0;
    }
    return candidates;
  }).finally(() => facetFlights.delete(key));
  facetFlights.set(key, flight);
  return flight;
}

async function validateRevisionDirectory(root: string, revisionId: string): Promise<CatalogReadModelManifest | null> {
  const revisionDir = path.join(root, 'revisions', revisionId);
  try {
    const value = JSON.parse(await fs.readFile(path.join(revisionDir, 'manifest.json'), 'utf8')) as unknown;
    if (!isManifest(value) || value.revisionId !== revisionId) return null;
    const candidates = await readVerifiedJson<CatalogFacetCandidate[]>(revisionDir, value.facetCandidates);
    if (!Array.isArray(candidates) || candidates.length !== value.facetCandidates.itemCount || value.counts.facetCandidates !== candidates.length) return null;
    let sessionCount = 0;
    for (const partition of Object.values(value.partitions)) {
      const rows = await readVerifiedJson<PublicSessionDto[]>(revisionDir, partition);
      if (!Array.isArray(rows) || rows.length !== partition.itemCount) return null;
      sessionCount += rows.length;
    }
    if (sessionCount !== value.source.sessionCount || sessionCount !== value.counts.sessions) return null;
    return value;
  } catch { return null; }
}

/** Read the pointer, or recover it from the newest fully verified immutable revision. */
async function recoverCurrentCatalogReadModel(root: string): Promise<CatalogReadModelManifest | null> {
  const currentPath = path.join(root, 'current.json');
  try {
    const parsed = JSON.parse(await fs.readFile(currentPath, 'utf8')) as unknown;
    if (isManifest(parsed)) return parsed;
  } catch { /* fall through to immutable revision recovery */ }
  const revisionsRoot = path.join(root, 'revisions');
  const entries = await fs.readdir(revisionsRoot, { withFileTypes: true }).catch(() => []);
  const candidates = await Promise.all(entries
    .filter((entry) => entry.isDirectory() && /^[a-f0-9-]{36}$/.test(entry.name))
    .map((entry) => validateRevisionDirectory(root, entry.name)));
  const recovered = candidates.filter((item): item is CatalogReadModelManifest => item !== null)
    .sort((left, right) => right.publishedAt - left.publishedAt)[0];
  if (!recovered) return null;
  const currentTemp = path.join(root, `.current.recovery.${randomUUID()}.tmp`);
  await fs.writeFile(currentTemp, JSON.stringify(recovered), { flag: 'wx' });
  await fs.rename(currentTemp, currentPath);
  return recovered;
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
  const validPartitions = Object.values(value.partitions).every((partition) =>
    isObject(partition) && typeof partition.file === 'string' && typeof partition.sha256 === 'string' &&
    Number.isInteger(partition.itemCount) && Number.isInteger(partition.bytes),
  );
  const partitionCount = Object.values(value.partitions).reduce<number>((total, partition) => total + (isObject(partition) && Number.isInteger(partition.itemCount) ? Number(partition.itemCount) : 0), 0);
  return validPartitions && Object.values(value.cityAliases).every((keys) => Array.isArray(keys) && keys.every((key) => typeof key === 'string' && Object.hasOwn(partitions, key))) &&
    Number.isInteger(value.counts.cityPartitions) && value.counts.cityPartitions === Object.keys(partitions).length &&
    Number.isInteger(value.counts.sessions) && value.counts.sessions === partitionCount && value.counts.sessions === value.source.sessionCount &&
    Number.isInteger(value.counts.facetCandidates) && value.counts.facetCandidates === value.facetCandidates.itemCount;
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
      const owner: LeaseRecord = { pid: process.pid, hostname: hostnameIdentity(), processStart: processStartIdentity(process.pid), createdAt: Date.now() };
      await fs.writeFile(path.join(lockDir, 'owner.json'), JSON.stringify(owner), { flag: 'wx' });
      return async () => {
        const current = JSON.parse(await fs.readFile(path.join(lockDir, 'owner.json'), 'utf8')) as LeaseRecord;
        if (current.pid === owner.pid && current.hostname === owner.hostname && current.createdAt === owner.createdAt) {
          await fs.rm(lockDir, { recursive: true, force: true });
        }
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const lockExists = code === 'EEXIST' || ((code === 'EPERM' || code === 'EACCES') &&
        await fs.stat(lockDir).then((stat) => stat.isDirectory(), () => false));
      if (!lockExists) throw error;
      try {
        const owner = JSON.parse(await fs.readFile(path.join(lockDir, 'owner.json'), 'utf8')) as LeaseRecord;
        const stale = owner.hostname === hostnameIdentity() && Number.isInteger(owner.pid) && !isOwnerAlive(owner);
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
      if (!sameOwner || ownerNow.hostname !== hostnameIdentity() || isOwnerAlive(ownerNow)) return;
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

function isOwnerAlive(owner: LeaseRecord): boolean {
  if (!isProcessAlive(owner.pid)) return false;
  if (owner.hostname !== hostnameIdentity()) return true;
  const liveStart = processStartIdentity(owner.pid);
  // Without an OS process-start token, keep the lock rather than risk PID reuse.
  if (owner.processStart == null || liveStart == null) return true;
  return owner.processStart === liveStart;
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
    if (!canonical) throw new Error(`Catalog session is missing canonical geographic key: ${session.id}`);
    const partition = cityPartitions.get(canonical) || [];
    partition.push(session);
    cityPartitions.set(canonical, partition);
    for (const alias of cityAliases(session)) {
      const keys = aliases.get(alias) || new Set<string>();
      keys.add(canonical);
      aliases.set(alias, keys);
    }
  }
  const partitionSessionCount = [...cityPartitions.values()].reduce((total, rows) => total + rows.length, 0);
  if (partitionSessionCount !== snapshot.sessions.length) throw new Error('Catalog read model partition session total mismatch');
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
    const partitionSessionCount = [...cityPartitions.values()].reduce((total, rows) => total + rows.length, 0);
    if (partitionSessionCount !== snapshot.sessions.length) throw new Error('Catalog read model partition session total mismatch');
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
    const current = await recoverCurrentCatalogReadModel(root);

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
    const current = await recoverCurrentCatalogReadModel(root);
    if (!current) return null;
    const revisionDir = path.join(root, 'revisions', current.revisionId);
    const partitionKeys = current.cityAliases[key] || (current.partitions[key] ? [key] : []);
    if (!partitionKeys.length) return null;
    const leasesDir = path.join(revisionDir, 'leases');
    await fs.mkdir(leasesDir, { recursive: true });
    leasePath = path.join(leasesDir, `${process.pid}-${randomUUID()}.json`);
    await fs.writeFile(leasePath, JSON.stringify({ pid: process.pid, hostname: hostnameIdentity(), processStart: processStartIdentity(process.pid), createdAt: Date.now() } satisfies LeaseRecord), { flag: 'wx' });
    await releaseLock();
    lockHeld = false;
    let sessions: PublicSessionDto[];
    let facetCandidates: CatalogFacetCandidate[];
    try {
      const partitionRows = await Promise.all(partitionKeys.map(async (partitionKey) => {
        const partition = current.partitions[partitionKey];
        if (!partition) throw new Error(`Catalog read model alias references missing partition: ${partitionKey}`);
        return readCityPartition(current.revisionId, revisionDir, partitionKey, partition);
      }));
      sessions = partitionRows.flat().filter((session) => matchesCatalogCity(session, requestedCity));
      facetCandidates = await readCatalogFacetCandidates(revisionDir, current);
    } catch (error) {
      await fs.rm(leasePath, { force: true });
      leasePath = null;
      throw error;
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
    const manifest = await validateRevisionDirectory(root, revisionId);
    if (!manifest) throw new Error('Invalid rollback revision manifest or content');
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
    const current = await recoverCurrentCatalogReadModel(root);
    if (!current) return [];
    const revisionsRoot = path.join(root, 'revisions');
    const entries = await fs.readdir(revisionsRoot, { withFileTypes: true });
    const cutoff = Date.now() - ORPHAN_TEMP_MAX_AGE_MS;
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^\.[a-f0-9-]{36}\.staging$/.test(entry.name)) continue;
      const candidate = path.join(revisionsRoot, entry.name);
      const stat = await fs.stat(candidate).catch(() => null);
      if (stat && stat.mtimeMs < cutoff) await fs.rm(candidate, { recursive: true, force: true });
    }
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      if (!entry.isFile() || !/^\.current\.(?:recovery\.)?[a-f0-9-]{36}(?:\.[a-f0-9-]{36})?\.tmp$/.test(entry.name)) continue;
      const candidate = path.join(root, entry.name);
      const stat = await fs.stat(candidate).catch(() => null);
      if (stat && stat.mtimeMs < cutoff) await fs.rm(candidate, { force: true });
    }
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
          if (lease.hostname !== hostnameIdentity() || isOwnerAlive(lease)) hasLiveReader = true;
          else await fs.rm(fullPath, { force: true });
        } catch { hasLiveReader = true; }
      }
      if (!hasLiveReader) {
        await fs.rm(item.dir, { recursive: true, force: true });
        for (const key of partitionCache.keys()) if (key.startsWith(`${item.manifest.revisionId}:`)) partitionCache.delete(key);
        facetCache.delete(item.manifest.revisionId);
        removed.push(item.manifest.revisionId);
      }
    }
    return removed;
  } finally {
    await releaseLock();
  }
}
