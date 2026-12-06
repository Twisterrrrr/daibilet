import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildPublicArticlePage, buildPublicArticlesList } from './dto.js';
import { createDb } from './db.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const ARTICLES_CACHE_MS = 5 * 60 * 1000;

interface CachedPayload<T> {
  expiresAt: number;
  payload: T;
}

export type PublicArticlesListOptions = {
  citySlug?: string | null;
  /** Rank city posts first, then multi/regions, then others (no hard filter). */
  rankCitySlug?: string | null;
  includeBroad?: boolean;
  excludeFeatured?: boolean;
  cursor?: string | null;
  limit?: number;
};

const listCache = new Map<string, CachedPayload<Awaited<ReturnType<typeof buildPublicArticlesList>>>>();
const pageCache = new Map<string, CachedPayload<Awaited<ReturnType<typeof buildPublicArticlePage>>>>();
const listBuilds = new Map<string, Promise<Awaited<ReturnType<typeof buildPublicArticlesList>>>>();
const pageBuilds = new Map<string, Promise<Awaited<ReturnType<typeof buildPublicArticlePage>>>>();
let cacheGeneration = 0;

let legacyDb: ReturnType<typeof createDb> | null = null;

function getLegacyDb() {
  if (!legacyDb) legacyDb = createDb(projectRoot);
  return legacyDb;
}

function listCacheKey(options: PublicArticlesListOptions = {}): string {
  const city = String(options.citySlug || '').trim().toLowerCase() || 'all';
  const rank = String(options.rankCitySlug || '').trim().toLowerCase() || 'none';
  const broad = options.includeBroad ? '1' : '0';
  const featured = options.excludeFeatured ? '0' : '1';
  const cursor = String(options.cursor || '').trim() || 'start';
  const limit = Number(options.limit) || 100;
  return `list:${city}:${rank}:${broad}:${featured}:${cursor}:${limit}`;
}

export function clearPublicArticlesDtoCache(): void {
  cacheGeneration += 1;
  listCache.clear();
  pageCache.clear();
  listBuilds.clear();
  pageBuilds.clear();
}

export async function buildPublicArticlesListDto(
  forceRefreshOrOptions: boolean | PublicArticlesListOptions = false,
  maybeOptions?: PublicArticlesListOptions,
) {
  const forceRefresh = typeof forceRefreshOrOptions === 'boolean' ? forceRefreshOrOptions : false;
  const options =
    typeof forceRefreshOrOptions === 'object' && forceRefreshOrOptions
      ? forceRefreshOrOptions
      : maybeOptions || {};
  const cacheKey = listCacheKey(options);
  const cached = listCache.get(cacheKey);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached.payload;
  if (forceRefresh) clearPublicArticlesDtoCache();
  const pending = listBuilds.get(cacheKey);
  if (pending) return pending;

  const generation = cacheGeneration;
  const build = Promise.resolve().then(() => buildPublicArticlesList(getLegacyDb(), options)).then((payload) => {
    if (generation === cacheGeneration) listCache.set(cacheKey, { expiresAt: Date.now() + ARTICLES_CACHE_MS, payload });
    return payload;
  }).finally(() => {
    if (listBuilds.get(cacheKey) === build) listBuilds.delete(cacheKey);
  });
  listBuilds.set(cacheKey, build);
  return build;
}

export async function buildPublicArticlePageDto(slug: string, forceRefresh = false) {
  const cacheKey = String(slug || '').trim();
  const cached = pageCache.get(cacheKey);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached.payload;
  if (forceRefresh) clearPublicArticlesDtoCache();
  const pending = pageBuilds.get(cacheKey);
  if (pending) return pending;

  const generation = cacheGeneration;
  const build = Promise.resolve().then(() => buildPublicArticlePage(getLegacyDb(), cacheKey)).then((payload) => {
    if (generation === cacheGeneration) pageCache.set(cacheKey, { expiresAt: Date.now() + ARTICLES_CACHE_MS, payload });
    return payload;
  }).finally(() => {
    if (pageBuilds.get(cacheKey) === build) pageBuilds.delete(cacheKey);
  });
  pageBuilds.set(cacheKey, build);
  return build;
}
