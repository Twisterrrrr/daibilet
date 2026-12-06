import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPublicHome, buildPublicHomePreview } from './dto.js';
import { createDb } from './db.js';
import { buildPublicLandingPageDto } from './public-landing.dto.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const HOME_CACHE_MS = 5 * 60 * 1000;

interface CachedPayload<T> {
  expiresAt: number;
  payload: T;
}

const homeCache = new Map<string, CachedPayload<unknown>>();
const homeBuilds = new Map<string, Promise<unknown>>();
let legacyDb: ReturnType<typeof createDb> | null = null;
let cacheGeneration = 0;

function getLegacyDb() {
  if (!legacyDb) legacyDb = createDb(projectRoot);
  return legacyDb;
}

async function cached<T>(key: string, factory: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = homeCache.get(key);
  if (hit && hit.expiresAt > now) return hit.payload as T;
  const pending = homeBuilds.get(key);
  if (pending) return pending as Promise<T>;

  const generation = cacheGeneration;
  const build = Promise.resolve().then(factory).then((payload) => {
    if (generation === cacheGeneration) homeCache.set(key, { expiresAt: Date.now() + HOME_CACHE_MS, payload });
    return payload;
  }).finally(() => {
    if (homeBuilds.get(key) === build) homeBuilds.delete(key);
  });
  homeBuilds.set(key, build);
  return build;
}

export function clearPublicHomeDtoCache(): void {
  cacheGeneration += 1;
  homeCache.clear();
  homeBuilds.clear();
}

export function buildPublicHomeDto(forceRefresh = false) {
  if (forceRefresh) clearPublicHomeDtoCache();
  return cached('home', () => buildPublicHome(getLegacyDb()));
}

export function buildPublicHomePreviewDto(forceRefresh = false) {
  if (forceRefresh) clearPublicHomeDtoCache();
  return cached('preview', () => buildPublicHomePreview(getLegacyDb()));
}

export async function warmPublicHomeLandingDtos() {
  const startedAt = Date.now();
  const [preview] = await Promise.all([
    buildPublicHomePreviewDto(),
    buildPublicLandingPageDto('river-cruises'),
    buildPublicLandingPageDto('bus-tours'),
  ]);
  return { events: preview?.sessions?.length || 0, elapsedMs: Date.now() - startedAt };
}
