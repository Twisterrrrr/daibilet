import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildPublicLandingPage,
  buildPublicLandingPageManaged,
  buildPublicLandingsCatalog,
} from './dto.js';
import { createDb } from './db.js';
import { createPublicLandingsCatalogCache } from './public-landing-list-cache.js';
import type { PublicLandingPageDto } from './types/public.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PUBLIC_LANDING_CACHE_MS = 5 * 60 * 1000;

interface CachedPayload<T> {
  expiresAt: number;
  payload: T;
}

const pageCache = new Map<string, CachedPayload<PublicLandingPageDto | null>>();
const catalogCache = createPublicLandingsCatalogCache((params) => buildPublicLandingsCatalog(getLegacyDb(), params));
const pageBuilds = new Map<string, Promise<PublicLandingPageDto | null>>();
let cacheGeneration = 0;

let legacyDb: ReturnType<typeof createDb> | null = null;

function getLegacyDb() {
  if (!legacyDb) legacyDb = createDb(projectRoot);
  return legacyDb;
}

function normalizeLandingCityKey(cityFilter?: string | null): string {
  return String(cityFilter || '')
    .trim()
    .toLowerCase();
}

function landingPageCacheKey(landingSlug: string, cityFilter?: string | null): string {
  const slug = String(landingSlug || '')
    .trim()
    .toLowerCase();
  const city = normalizeLandingCityKey(cityFilter);
  return city && city !== 'all' ? `${slug}::${city}` : slug;
}

export function clearPublicLandingDtoCache(): void {
  cacheGeneration += 1;
  pageCache.clear();
  catalogCache.clear();
  pageBuilds.clear();
}

export async function buildPublicLandingPageDto(
  landingSlug: string,
  forceRefresh = false,
  cityFilter?: string | null,
  scheduleDay?: string,
): Promise<PublicLandingPageDto | null> {
  if (scheduleDay) {
    const city = normalizeLandingCityKey(cityFilter);
    const cityArg = city && city !== 'all' ? city : '';
    const db = getLegacyDb();
    const managed = await buildPublicLandingPageManaged(db, landingSlug, cityArg, scheduleDay);
    return (managed ?? await buildPublicLandingPage(db, landingSlug, cityArg, scheduleDay)) as PublicLandingPageDto | null;
  }
  const cacheKey = landingPageCacheKey(landingSlug, cityFilter);
  const cached = pageCache.get(cacheKey);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached.payload;
  if (forceRefresh) clearPublicLandingDtoCache();
  const pending = pageBuilds.get(cacheKey);
  if (pending) return pending;

  const city = normalizeLandingCityKey(cityFilter);
  const cityArg = city && city !== 'all' ? city : '';
  const db = getLegacyDb();
  const generation = cacheGeneration;
  const build = Promise.resolve().then(async () => {
    const managed = await buildPublicLandingPageManaged(db, landingSlug, cityArg);
    // An empty managed landing is authoritative (for example, all matches were manually excluded).
    const payload = (managed ?? await buildPublicLandingPage(db, landingSlug, cityArg)) as PublicLandingPageDto | null;
    if (generation === cacheGeneration) pageCache.set(cacheKey, { expiresAt: Date.now() + PUBLIC_LANDING_CACHE_MS, payload });
    return payload;
  }).finally(() => {
    if (pageBuilds.get(cacheKey) === build) pageBuilds.delete(cacheKey);
  });
  pageBuilds.set(cacheKey, build);
  return build;
}

export async function buildPublicLandingsCatalogDto(
  searchParams: URLSearchParams = new URLSearchParams(),
  forceRefresh = false,
): Promise<Awaited<ReturnType<typeof buildPublicLandingsCatalog>>> {
  if (forceRefresh) clearPublicLandingDtoCache();
  return catalogCache.read(searchParams);
}
