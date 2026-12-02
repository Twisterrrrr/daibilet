import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDb } from './db.js';
import {
  addAdminEventPageRoute,
  appendAdminEventPageEventsBatch,
  assignAdminEventPageTourGroup,
  createAdminEventPage,
  createAdminEventTourGroup,
  deleteAdminEventPageRoute,
  findAdminEventPageByEvent,
  getAdminEventPage,
  listAdminEventTourGroups,
  mergeAdminEventPages,
  moveAdminEventPageEvent,
  publishAdminEventPage,
  reconcileActiveRewriteIndexability,
  replaceAdminEventPageEvents,
  searchAdminEventPageEventCandidates,
  splitAdminEventPageEvent,
  updateAdminEventPage,
} from './event-pages.js';
import { PDP_VARIANTS, readPdpDocument, savePdpDocument } from './pdp-documents.js';
import {
  buildAdminSupplierPlaceRequests,
  buildSupplierPlaceWorkspace,
  applySupplierPlaceRequest,
  getAdminSupplierPlaceRequest,
  rollbackSupplierPlaceRequest,
  reviewSupplierPlaceRequest,
  submitSupplierPlaceRequest,
} from './supplier-place-requests.js';
import {
  buildAdminDashboard,
  buildAdminBuyersList,
  buildAdminCitiesList,
  buildAdminCityDetail,
  updateAdminCity,
  buildAdminEventDetail,
  buildAdminEventsList,
  buildAdminLandingDetail,
  buildAdminLandingEventCandidates,
  buildAdminOrderEventCandidates,
  buildAdminOrderDetail,
  buildAdminOrdersList,
  archiveAdminOrder,
  unarchiveAdminOrder,
  archiveAdminOrdersBulk,
  archiveStaleCancelledOrders,
  deleteAdminOrder,
  buildAdminLandingsList,
  buildAdminSources,
  buildAdminTaxonomy,
  buildAdminVenueDetail,
  buildAdminVenuesList,
  createAdminVenue,
  buildCatalogSessions,
  sessionHasCoverImage,
  spreadCatalogSessionsByCoverImage,
  buildPublicBuyerOrders,
  buildAccountPurchases,
  buildAccountOrderDetail,
  buildPublicCityPage,
  buildPublicEventPage,
  buildPublicLandingPage,
  buildPublicLandingPageManaged,
  buildPublicVenuePage,
  buildPublicVenuesCatalog,
  buildPublicHome,
  buildPublicHomePreview,
  buildPublicDestinations,
  buildPublicStats,
  buildPublicPromoBlocks,
  buildPublicLandingsCatalog,
  buildPublicArticlesList,
  buildPublicArticlePage,
  buildAdminArticlesList,
  buildAdminArticleDetail,
  upsertAdminArticle,
  deleteAdminArticle,
  publicVenueSlug,
  publicVenuePageTemplate,
  clearPublicDataCaches,
  warmPublicCatalogCache,
  runLandingAudit,
  updateAdminEventOverride,
  updateAdminEventTaxonomy,
  updateAdminEventVenueLinks,
  suggestAdminEventVenueLinks,
  applyAdminEventVenueLinks,
  upsertAdminOrderTicket,
  updateAdminLanding,
  updateAdminLandingMatch,
  updateAdminVenue,
  warmAdminGroupedEventsCache,
  invalidateAdminGroupedEventsCache,
} from './dto.js';
import { buildPublicSearchDto, buildPublicSearchResultsDto } from './public-search.dto.ts';
import { loadVenueMapTip } from './public-venue-map-tip.ts';
import { buildPublicEventFreshnessMap, publicEventFreshnessPayload } from './public-event-freshness.ts';
import {
  buildSocialPreviewForPath,
  isSocialPreviewAgent,
  renderSocialPreviewHtml,
} from './social-preview.js';
import { clearPublicArticlesDtoCache } from './public-articles.dto.js';
import { revalidateEventPageIndexabilityChanges, revalidateNextBlogArticle } from './revalidate-next-blog.js';
import {
  assertAuthRateLimit,
  authenticateAccessToken,
  buildClearRefreshCookie,
  buildRefreshCookie,
  loginSiteUser,
  logoutSiteUser,
  parseBearerToken,
  parseCookies,
  refreshSiteUserSession,
  registerSiteUser,
  requireSiteUserFromRequest,
} from './user-auth.js';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(dirname, '..', '..', '..');
let editorialRegistryRefreshTimer = null;
let editorialRegistryRefreshChild = null;
let editorialRegistryRefreshRequested = false;

function scheduleEditorialRegistryRefresh(reason) {
  let databaseName = '';
  try {
    const connectionString = process.env.EVENT_MAP_DATABASE_URL || process.env.DATABASE_URL || '';
    databaseName = decodeURIComponent(new URL(connectionString).pathname.replace(/^\//u, ''));
  } catch {
    // Do not run a production-only export against a local baseline database.
  }
  if (databaseName !== 'daibilet') return;

  editorialRegistryRefreshRequested = true;
  if (editorialRegistryRefreshTimer) clearTimeout(editorialRegistryRefreshTimer);
  editorialRegistryRefreshTimer = setTimeout(() => {
    editorialRegistryRefreshTimer = null;
    if (editorialRegistryRefreshChild) {
      scheduleEditorialRegistryRefresh(reason);
      return;
    }
    editorialRegistryRefreshRequested = false;
    const script = path.join(rootDir, 'scripts', 'build-active-rewrites-register.mjs');
    const child = spawn(process.execPath, [script], {
      cwd: rootDir,
      env: process.env,
      stdio: 'ignore',
      windowsHide: true,
    });
    editorialRegistryRefreshChild = child;
    child.once('error', (error) => {
      console.warn(`[editorial-register] unable to start rebuild after ${reason}:`, error.message);
      editorialRegistryRefreshChild = null;
      if (editorialRegistryRefreshRequested) scheduleEditorialRegistryRefresh(reason);
    });
    child.once('close', (code) => {
      if (code !== 0) console.warn(`[editorial-register] rebuild failed after ${reason}; run the generator manually`);
      editorialRegistryRefreshChild = null;
      if (editorialRegistryRefreshRequested) scheduleEditorialRegistryRefresh(reason);
    });
    child.unref();
  }, 8000);
  editorialRegistryRefreshTimer.unref?.();
}
loadRootEnv(rootDir);
const port = Number(process.env.PORT || 4000);
export const db = createDb(rootDir);
const adminAuth = {
  email: process.env.ADMIN_EMAIL || process.env.ADMIN_USER || '',
  password: process.env.ADMIN_PASSWORD || '',
  passwordHash: process.env.ADMIN_PASSWORD_SHA256 || process.env.ADMIN_PASSWORD_HASH || '',
  realm: process.env.ADMIN_AUTH_REALM || 'Daibilet admin',
};

// Default 12h (was 6h) to reduce CPU/RAM peaks on 3.8Gi hosts; override via env.
// Prefer out-of-process worker (apps/worker + deploy/cron/*-sync.sh) on small hosts: set TEP_AUTO_SYNC_ENABLED=0.
// Admin Sources POST still spawns the same root scripts/* as worker jobs (compatible pipeline).
const TEP_AUTO_SYNC_ENABLED = !['0', 'false', 'off', 'no'].includes(
  String(process.env.TEP_AUTO_SYNC_ENABLED ?? '1').trim().toLowerCase(),
);
const TEP_AUTO_SYNC_INTERVAL_MS = Number(process.env.TEP_AUTO_SYNC_INTERVAL_MS || 12 * 60 * 60 * 1000);
const TEP_AUTO_SYNC_WARM_DELAY_MS = Number(process.env.TEP_AUTO_SYNC_WARM_DELAY_MS || 15 * 60 * 1000);
// Default 45min startup delay; skip startup sync when last SUCCESS catalog sync is fresher than SKIP_IF_FRESH.
const TEP_AUTO_SYNC_STARTUP_DELAY_MS = Number(
  process.env.TEP_AUTO_SYNC_STARTUP_DELAY_MS || Math.min(45 * 60 * 1000, TEP_AUTO_SYNC_INTERVAL_MS),
);
const TEP_AUTO_SYNC_SKIP_IF_FRESH_MS = Number(
  process.env.TEP_AUTO_SYNC_SKIP_IF_FRESH_MS || 6 * 60 * 60 * 1000,
);
// Full public warm on every API restart + post-sync warm stacks CPU; default off (post-sync delayed warm only).
const DAIBILET_PUBLIC_STARTUP_WARM = ['1', 'true', 'yes', 'on'].includes(
  String(process.env.DAIBILET_PUBLIC_STARTUP_WARM ?? '0').trim().toLowerCase(),
);
let tepAutoSyncInFlight = false;
let tepAutoSyncWarmTimer = null;

const jsonCache = new Map();
const PUBLIC_RESPONSE_CACHE_MS = 5 * 60 * 1000;
const PUBLIC_HTTP_CACHE_CONTROL = 'public, max-age=60, s-maxage=300, stale-while-revalidate=600';
const MAX_PUBLIC_RESPONSE_CACHE_ENTRIES = 80;
const publicResponseCache = new Map();
/** @type {Map<string, Promise<unknown>>} */
const publicResponseCacheBuilds = new Map();
const publicCacheInvalidators = new Set();
const publicCacheWarmers = new Set();
let activeCorsRequest = null;

function getAllowedOrigins() {
  const raw =
    process.env.PUBLIC_CORS_ORIGINS ||
    'https://daibilet.ru,https://www.daibilet.ru,https://admin.daibilet.ru,http://localhost:5173,http://127.0.0.1:5173,http://localhost:5176,http://127.0.0.1:5176';
  return raw
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
}

function routeNeedsCredentials(request) {
  if (!request?.url) return false;
  const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
  return pathname.startsWith('/api/auth/') || pathname.startsWith('/api/account/') || pathname.startsWith('/api/user/auth/');
}

function isCorsProtectedPath(pathname) {
  return (
    pathname.startsWith('/api/admin') ||
    pathname.startsWith('/api/v1/tc') ||
    pathname.startsWith('/api/v1/tep') ||
    pathname === '/api/db/stats' ||
    pathname === '/api/db/events'
  );
}

function buildCorsHeaders(request, { credentials = false } = {}) {
  const origin = String(request?.headers?.origin || '').trim();
  const allowed = getAllowedOrigins();
  const pathname = request?.url ? new URL(request.url, 'http://127.0.0.1').pathname : '';
  const protectedPath = isCorsProtectedPath(pathname);
  const base = {
    'access-control-allow-methods': 'GET, PATCH, POST, OPTIONS',
    'access-control-allow-headers': 'content-type, authorization',
  };

  if (credentials && origin && allowed.includes(origin)) {
    return {
      ...base,
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      vary: 'Origin',
    };
  }

  if (origin && allowed.includes(origin)) {
    return {
      ...base,
      'access-control-allow-origin': origin,
      vary: 'Origin',
    };
  }

  // Never reflect * for admin/sync/db: cross-origin callers must be allowlisted.
  if (protectedPath) {
    return {
      ...base,
      vary: 'Origin',
    };
  }

  return {
    ...base,
    'access-control-allow-origin': '*',
  };
}

function loadRootEnv(projectRoot) {
  try {
    const source = readFileSync(path.join(projectRoot, '.env'), 'utf8');
    for (const line of source.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const separatorIndex = trimmed.indexOf('=');
      if (separatorIndex <= 0) continue;
      const key = trimmed.slice(0, separatorIndex).trim();
      const value = trimmed.slice(separatorIndex + 1).trim().replace(/^['"]|['"]$/g, '');
      if (key && process.env[key] == null) process.env[key] = value;
    }
  } catch {
    // Local development can also pass env vars through the process.
  }
}

export async function handleRequest(request, response) {
  activeCorsRequest = request;
  try {
    if (request.method === 'OPTIONS') {
      sendEmpty(response, 204);
      return;
    }

    const url = new URL(request.url || '/', `http://${request.headers.host || '127.0.0.1'}`);
    const route = `${request.method} ${url.pathname}`;

    if (isProtectedPath(url.pathname) && !isAuthorizedAdminRequest(request)) {
      sendAuthRequired(response);
      return;
    }

    if (route === 'GET /api/health') {
      try {
        const { logCatalogDiskStalenessIfNeeded } = await import('./public-catalog-disk-cache.js');
        logCatalogDiskStalenessIfNeeded();
      } catch {
        /* ignore health side-checks */
      }
      sendJson(response, {
        ok: true,
        service: 'daibilet-backend',
        brand: 'Дайбилет',
        db: 'configured',
        generatedAt: new Date().toISOString(),
      });
      return;
    }

    if (route === 'POST /api/internal/public-cache') {
      const secret = String(process.env.DAIBILET_NEXT_REVALIDATE_SECRET || '').trim();
      const auth = String(request.headers.authorization || '');
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      if (!secret || token !== secret) {
        sendJson(response, { error: 'unauthorized' }, 401);
        return;
      }
      const body = await readJsonBody(request).catch(() => ({}));
      const warmRaw = String(body?.warm ?? body?.mode ?? 'light').toLowerCase();
      const warm = warmRaw === 'full' || warmRaw === 'true' || warmRaw === '1'
        ? 'full'
        : warmRaw === 'false' || warmRaw === '0' || warmRaw === 'none'
          ? false
          : 'light';
      const reason = String(body?.reason || 'internal public-cache').slice(0, 120);
      invalidatePublicCaches(reason, { warm });
      sendJson(response, { ok: true, warm: warm || 'none', reason });
      return;
    }

    if (route === 'GET /api/db/stats') {
      sendJson(response, await db.stats());
      return;
    }

    if (route === 'GET /api/db/events') {
      sendJson(response, {
        items: await db.recentEvents(clampNumber(url.searchParams.get('limit'), 1, 100, 20)),
      });
      return;
    }

    if (route === 'GET /api/public/home') {
      if (url.searchParams.get('refresh') === '1') {
        invalidatePublicCaches('public home refresh');
        sendPublicJson(
          response,
          await withDataFallback(() => buildPublicHome(db), 'apps/public/data.js', 'PUBLIC_DATA'),
        );
        return;
      }
      sendPublicJson(
        response,
        await withPublicResponseCache('home', () =>
          withDataFallback(() => buildPublicHome(db), 'apps/public/data.js', 'PUBLIC_DATA'),
        ),
      );
      return;
    }

    if (route === 'GET /api/public/stats') {
      if (url.searchParams.get('refresh') === '1') invalidatePublicCaches('public stats refresh');
      sendPublicJson(response, await withPublicResponseCache('stats', () => buildPublicStats(db)));
      return;
    }

    if (route === 'GET /api/public/social-preview') {
      const previewPath = String(url.searchParams.get('path') || '').trim();
      const meta = await buildSocialPreviewForPath(db, previewPath, {
        buildPublicVenuePage,
        buildPublicEventPage,
        buildPublicArticlePage,
        buildPublicCityPage,
        publicVenueSlug,
        publicVenuePageTemplate,
      });
      const html = renderSocialPreviewHtml(meta || undefined, {
        redirectPath: meta?.redirectPath || meta?.url || previewPath,
      });
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'public, max-age=300, stale-while-revalidate=600',
        ...buildCorsHeaders(request),
      });
      response.end(html);
      return;
    }

    if (route === 'GET /api/public/articles') {
      const citySlug = url.searchParams.get('citySlug') || undefined;
      const includeBroad = url.searchParams.get('includeBroad') === '1';
      const limitRaw = Number(url.searchParams.get('limit') || 0);
      const cacheKey = `articles:list:${citySlug || 'all'}:${includeBroad ? 1 : 0}:${limitRaw || 100}`;
      sendPublicJson(
        response,
        await withPublicResponseCache(cacheKey, () =>
          buildPublicArticlesList(db, {
            citySlug,
            includeBroad,
            limit: limitRaw > 0 ? limitRaw : undefined,
          }),
        ),
      );
      return;
    }

    const publicArticleMatch = request.method === 'GET' ? url.pathname.match(/^\/api\/public\/articles\/([^/]+)$/) : null;
    if (publicArticleMatch) {
      const articleSlug = decodeURIComponent(publicArticleMatch[1]);
      const payload = await withPublicResponseCache(`articles:${articleSlug}`, () => buildPublicArticlePage(db, articleSlug));
      sendPublicJson(response, payload || { error: 'article_not_found' }, payload ? 200 : 404);
      return;
    }

    if (route === 'GET /api/public/destinations') {
      if (url.searchParams.get('refresh') === '1') invalidatePublicCaches('public destinations refresh');
      sendPublicJson(response, await withPublicResponseCache('destinations', () => buildPublicDestinations(db)));
      return;
    }

    if (route === 'GET /api/public/venues') {
      if (url.searchParams.get('refresh') === '1') invalidatePublicCaches('public venues refresh');
      sendPublicJson(
        response,
        await withPublicResponseCache(`venues:${canonicalSearchParams(url.searchParams)}`, () => buildPublicVenuesCatalog(db, url.searchParams)),
      );
      return;
    }

    if (route === 'GET /api/public/home/preview') {
      if (url.searchParams.get('refresh') === '1') invalidatePublicCaches('public home preview refresh');
      sendPublicJson(response, await withPublicResponseCache('home:preview', () => buildPublicHomePreview(db)));
      return;
    }

    if (route === 'GET /api/public/events/freshness') {
      sendPublicJson(response, publicEventFreshnessPayload(await buildPublicEventFreshnessMap()));
      return;
    }

    if (route === 'GET /api/public/events') {
      if (url.searchParams.get('refresh') === '1') {
        publicResponseCache.clear();
        clearPublicDataCaches();
      }
      const catalogCacheKey = `events:${canonicalSearchParams(url.searchParams, ['refresh'])}`;
      const catalogPayload =
        url.searchParams.get('refresh') === '1'
          ? await withDataFallback(() => buildCatalogSessions(db, url.searchParams), 'apps/public/data.js', 'PUBLIC_DATA', (payload) => filterSessions(payload.sessions || [], url.searchParams))
          : await withPublicResponseCache(catalogCacheKey, () =>
              withDataFallback(() => buildCatalogSessions(db, url.searchParams), 'apps/public/data.js', 'PUBLIC_DATA', (payload) => filterSessions(payload.sessions || [], url.searchParams)),
            );
      if (url.searchParams.get('refresh') === '1') sendJson(response, catalogPayload);
      else sendPublicJson(response, catalogPayload);
      return;
    }

    if (route === 'GET /api/public/search') {
      sendPublicJson(
        response,
        await withPublicResponseCache(`search-trgm:${canonicalSearchParams(url.searchParams)}`, () =>
          buildPublicSearchDto(url.searchParams),
        ),
      );
      return;
    }

    if (route === 'GET /api/public/search/results') {
      sendPublicJson(
        response,
        await withPublicResponseCache(`search-results:${canonicalSearchParams(url.searchParams)}`, () =>
          buildPublicSearchResultsDto(url.searchParams),
        ),
      );
      return;
    }

    if (route === 'GET /api/public/promo-blocks') {
      sendPublicJson(response, await withPublicResponseCache(`promo-blocks:${canonicalSearchParams(url.searchParams)}`, () => buildPublicPromoBlocks(db, url.searchParams)));
      return;
    }

    if (route === 'GET /api/public/landings-catalog') {
      sendPublicJson(response, await withPublicResponseCache(`landings-catalog:${canonicalSearchParams(url.searchParams)}`, () => buildPublicLandingsCatalog(db, url.searchParams)));
      return;
    }

    if (route === 'GET /api/public/orders') {
      sendJson(response, await buildPublicBuyerOrders(db, url.searchParams));
      return;
    }

    if (route === 'POST /api/user/auth/register') {
      try {
        const clientIp = String(request.headers['x-real-ip'] || request.socket.remoteAddress || 'unknown');
        assertAuthRateLimit(`register:${clientIp}`, 10);
        const body = await readJsonBody(request);
        const tokens = await registerSiteUser(db, body);
        sendJson(response, { accessToken: tokens.accessToken }, 201, {
          'Set-Cookie': buildRefreshCookie(tokens.refreshToken),
        });
      } catch (error) {
        sendJson(response, { error: error.message || 'register_failed' }, error.statusCode || 400);
      }
      return;
    }

    if (route === 'POST /api/user/auth/login') {
      try {
        const clientIp = String(request.headers['x-real-ip'] || request.socket.remoteAddress || 'unknown');
        assertAuthRateLimit(`login:${clientIp}`, 20);
        const body = await readJsonBody(request);
        const tokens = await loginSiteUser(db, body?.email, body?.password);
        sendJson(response, { accessToken: tokens.accessToken }, 200, {
          'Set-Cookie': buildRefreshCookie(tokens.refreshToken),
        });
      } catch (error) {
        sendJson(response, { error: error.message || 'login_failed' }, error.statusCode || 401);
      }
      return;
    }

    if (route === 'POST /api/user/auth/refresh') {
      try {
        const cookies = parseCookies(request);
        const refreshToken = cookies.user_refresh_token || (await readJsonBody(request))?.refreshToken;
        if (!refreshToken) {
          sendJson(response, { accessToken: null }, 200);
          return;
        }
        const tokens = await refreshSiteUserSession(db, refreshToken);
        sendJson(response, { accessToken: tokens.accessToken }, 200, {
          'Set-Cookie': buildRefreshCookie(tokens.refreshToken),
        });
      } catch (error) {
        sendJson(response, { error: error.message || 'refresh_failed', accessToken: null }, error.statusCode || 401, {
          'Set-Cookie': buildClearRefreshCookie(),
        });
      }
      return;
    }

    if (route === 'POST /api/user/auth/logout') {
      try {
        const token = parseBearerToken(request);
        const payload = token ? authenticateAccessToken(token) : null;
        if (payload?.sub) await logoutSiteUser(db, payload.sub);
        sendJson(response, { ok: true }, 200, { 'Set-Cookie': buildClearRefreshCookie() });
      } catch {
        sendJson(response, { ok: true }, 200, { 'Set-Cookie': buildClearRefreshCookie() });
      }
      return;
    }

    if (route === 'GET /api/user/auth/me') {
      try {
        const user = await requireSiteUserFromRequest(db, request);
        sendJson(response, user);
      } catch (error) {
        sendJson(response, { error: error.message || 'unauthorized' }, error.statusCode || 401);
      }
      return;
    }

    if (route === 'GET /api/account/purchases') {
      try {
        const user = await requireSiteUserFromRequest(db, request);
        sendJson(response, await buildAccountPurchases(db, user.email, url.searchParams));
      } catch (error) {
        sendJson(response, { error: error.message || 'unauthorized' }, error.statusCode || 401);
      }
      return;
    }

    if (route === 'GET /api/supplier/places') {
      try {
        const user = await requireSiteUserFromRequest(db, request);
        sendJson(response, await buildSupplierPlaceWorkspace(db, user.id));
      } catch (error) {
        sendJson(response, { error: error.message || 'unauthorized' }, error.statusCode || 401);
      }
      return;
    }

    if (route === 'POST /api/supplier/place-requests') {
      try {
        const user = await requireSiteUserFromRequest(db, request);
        const result = await submitSupplierPlaceRequest(db, user.id, await readJsonBody(request));
        sendJson(response, result, 201);
      } catch (error) {
        const message = error.message || 'place_request_failed';
        const status = /access denied|cannot submit/i.test(message) ? 403 : 400;
        sendJson(response, { error: message }, status);
      }
      return;
    }

    const accountOrderMatch = request.method === 'GET' ? url.pathname.match(/^\/api\/account\/orders\/([^/]+)$/) : null;
    if (accountOrderMatch) {
      try {
        const user = await requireSiteUserFromRequest(db, request);
        const detail = await buildAccountOrderDetail(db, user.email, decodeURIComponent(accountOrderMatch[1]));
        sendJson(response, detail || { error: 'order_not_found' }, detail ? 200 : 404);
      } catch (error) {
        sendJson(response, { error: error.message || 'unauthorized' }, error.statusCode || 401);
      }
      return;
    }

    if (route === 'GET /api/public/venues/map-tip') {
      const tipId = String(url.searchParams.get('id') || url.searchParams.get('slug') || '').trim();
      const tip = await loadVenueMapTip(tipId);
      if (!tip) {
        sendPublicJson(response, { error: 'not_found' }, { statusCode: 404 });
        return;
      }
      sendPublicJson(response, { tip });
      return;
    }

    const publicVenueMatch = request.method === 'GET' ? url.pathname.match(/^\/api\/public\/venues\/([^/]+)$/) : null;
    if (publicVenueMatch) {
      const venueSlug = decodeURIComponent(publicVenueMatch[1]);
      const payload = await withPublicResponseCache(`venue:${venueSlug}`, () => buildPublicVenuePage(db, venueSlug));
      sendPublicJson(response, payload || { error: 'venue_not_found' }, payload ? 200 : 404);
      return;
    }

    const publicCityMatch = request.method === 'GET' ? url.pathname.match(/^\/api\/public\/cities\/([^/]+)$/) : null;
    if (publicCityMatch) {
      const citySlug = decodeURIComponent(publicCityMatch[1]);
      const payload = await withPublicResponseCache(`city:${citySlug}`, () => buildPublicCityPage(db, citySlug));
      // Never 200+null: web generateMetadata treats miss as HTTP 500.
      sendPublicJson(response, payload || { error: 'city_not_found' }, payload ? 200 : 404);
      return;
    }

    const publicLandingMatch = request.method === 'GET' ? url.pathname.match(/^\/api\/public\/landings\/([^/]+)$/) : null;
    if (publicLandingMatch) {
      const landingSlug = decodeURIComponent(publicLandingMatch[1]);
      const cityFilter = String(url.searchParams.get('city') || '').trim().toLowerCase();
      const cacheKey = cityFilter && cityFilter !== 'all' ? `landing:${landingSlug}:${cityFilter}` : `landing:${landingSlug}`;
      sendPublicJson(
        response,
        await withPublicResponseCache(cacheKey, () => buildPublicLandingPageWithFallback(db, landingSlug, cityFilter)),
      );
      return;
    }

    const publicEventMatch = request.method === 'GET' ? url.pathname.match(/^\/api\/public\/events\/([^/]+)$/) : null;
    if (publicEventMatch) {
      const eventSlug = decodeURIComponent(publicEventMatch[1]);
      const sessionsOffset = Number(url.searchParams.get('sessionsOffset') || 0);
      const sessionsLimit = Number(url.searchParams.get('sessionsLimit') || 32);
      const cacheKey = `event:${eventSlug}:sessions:${sessionsOffset}:${sessionsLimit}`;
      const payload = await withPublicResponseCache(cacheKey, () =>
        buildPublicEventPage(db, eventSlug, { sessionsOffset, sessionsLimit }),
      );
      // Catalog syncs happen in a separate process. Do not keep a 404/miss in
      // this process cache: a newly imported EventPage must resolve immediately.
      if (!payload) publicResponseCache.delete(cacheKey);
      // Never 200+null: web generateMetadata treats miss as HTTP 500.
      sendPublicJson(response, payload || { error: 'event_not_found' }, payload ? 200 : 404);
      return;
    }

    if (route === 'GET /api/admin/dashboard') {
      sendJson(response, await withDataFallback(() => buildAdminDashboard(db), 'apps/admin/data.js', 'ADMIN_DATA'));
      return;
    }

    if (route === 'GET /api/admin/sources') {
      sendJson(response, await buildAdminSources(db));
      return;
    }

    if (route === 'POST /api/v1/tep/sync') {
      const result = await runTeplohodSync();
      const indexability = await reconcileActiveRewriteIndexability(db);
      if (indexability.changed.length) {
        await revalidateEventPageIndexabilityChanges(indexability.changed, 'teplohod-sync-indexability');
        invalidatePublicCaches('rewrite indexability reconciled', { warm: false });
      }
      invalidatePublicCaches('teplohod sync', { warm: true });
      const landingAudit = await runLandingAudit(db, rootDir);
      sendJson(response, { ...result, indexability: summarizeIndexability(indexability), landingAudit });
      return;
    }

    if (route === 'POST /api/v1/tc/sync' || route === 'POST /api/admin/sources/ticketscloud/sync') {
      const result = await runTicketscloudCatalogSync(url.searchParams);
      // ID sync uses scripts/tc-sync.js (which already reconciles); full API sync
      // imports in-process, so re-running is cheap and safely idempotent.
      const indexability = await reconcileActiveRewriteIndexability(db);
      if (indexability.changed.length) {
        await revalidateEventPageIndexabilityChanges(indexability.changed, 'ticketscloud-sync-indexability');
        invalidatePublicCaches('rewrite indexability reconciled', { warm: false });
      }
      // Light warm by default — full warm stacks CPU with import; nightly cron can request full.
      const warmMode = ['1', 'true', 'full'].includes(String(url.searchParams.get('fullWarm') || '').toLowerCase())
        ? 'full'
        : 'light';
      invalidatePublicCaches('ticketscloud catalog sync', { warm: warmMode });
      sendJson(response, { ...result, indexability: summarizeIndexability(indexability) });
      return;
    }

    if (route === 'POST /api/v1/tc/orders/sync' || route === 'POST /api/admin/orders/sync') {
      const result = await runTicketscloudOrdersSync(url.searchParams);
      sendJson(response, result);
      return;
    }

    if (route === 'POST /api/v1/tep/orders/sync' || route === 'POST /api/admin/orders/tep/sync') {
      const result = await runTeplohodOrdersSync(url.searchParams);
      sendJson(response, result);
      return;
    }

    if (route === 'GET /api/admin/events') {
      sendJson(response, await buildAdminEventsList(db, url.searchParams));
      return;
    }

    if (route === 'GET /api/admin/order-event-candidates') {
      sendJson(response, await buildAdminOrderEventCandidates(db, url.searchParams));
      return;
    }

    if (route === 'GET /api/admin/orders' || route === 'GET /api/admin/external-orders') {
      sendJson(response, await buildAdminOrdersList(db, url.searchParams));
      return;
    }

    if (route === 'POST /api/admin/orders/archive') {
      try {
        sendJson(response, await archiveAdminOrdersBulk(db, await readJsonBody(request)));
      } catch (error) {
        sendJson(response, { error: error.message || 'archive_failed' }, error.statusCode || 400);
      }
      return;
    }

    const orderArchiveMatch = request.method === 'POST' ? url.pathname.match(/^\/api\/admin\/orders\/([^/]+)\/archive$/) : null;
    if (orderArchiveMatch) {
      try {
        sendJson(response, await archiveAdminOrder(db, decodeURIComponent(orderArchiveMatch[1])));
      } catch (error) {
        sendJson(response, { error: error.message || 'archive_failed' }, error.statusCode || 400);
      }
      return;
    }

    const orderUnarchiveMatch = request.method === 'POST' ? url.pathname.match(/^\/api\/admin\/orders\/([^/]+)\/unarchive$/) : null;
    if (orderUnarchiveMatch) {
      try {
        sendJson(response, await unarchiveAdminOrder(db, decodeURIComponent(orderUnarchiveMatch[1])));
      } catch (error) {
        sendJson(response, { error: error.message || 'unarchive_failed' }, error.statusCode || 400);
      }
      return;
    }

    const orderDeleteMatch = request.method === 'DELETE' ? url.pathname.match(/^\/api\/admin\/orders\/([^/]+)$/) : null;
    if (orderDeleteMatch) {
      try {
        sendJson(response, await deleteAdminOrder(db, decodeURIComponent(orderDeleteMatch[1])));
      } catch (error) {
        sendJson(response, { error: error.message || 'delete_failed' }, error.statusCode || 400);
      }
      return;
    }

    if (route === 'GET /api/admin/buyers') {
      sendJson(response, await buildAdminBuyersList(db, url.searchParams));
      return;
    }

    const orderDetailMatch = request.method === 'GET' ? url.pathname.match(/^\/api\/admin\/orders\/([^/]+)$/) : null;
    if (orderDetailMatch) {
      const detail = await buildAdminOrderDetail(db, decodeURIComponent(orderDetailMatch[1]));
      sendJson(response, detail || { error: 'order_not_found' }, detail ? 200 : 404);
      return;
    }

    const orderTicketUpsertMatch = request.method === 'POST' ? url.pathname.match(/^\/api\/admin\/orders\/([^/]+)\/tickets$/) : null;
    if (orderTicketUpsertMatch) {
      sendJson(response, await upsertAdminOrderTicket(db, decodeURIComponent(orderTicketUpsertMatch[1]), await readJsonBody(request)));
      return;
    }

    if (route === 'GET /api/admin/landings') {
      sendJson(response, await buildAdminLandingsList(db, url.searchParams));
      return;
    }

    if (route === 'GET /api/admin/cities') {
      sendJson(response, await buildAdminCitiesList(db, url.searchParams));
      return;
    }

    const cityDetailMatch = request.method === 'GET' ? url.pathname.match(/^\/api\/admin\/cities\/([^/]+)$/) : null;
    if (cityDetailMatch) {
      const detail = await buildAdminCityDetail(db, decodeURIComponent(cityDetailMatch[1]));
      sendJson(response, detail || { error: 'city_not_found' }, detail ? 200 : 404);
      return;
    }

    const cityUpdateMatch = request.method === 'PATCH' ? url.pathname.match(/^\/api\/admin\/cities\/([^/]+)$/) : null;
    if (cityUpdateMatch) {
      try {
        const result = await updateAdminCity(db, decodeURIComponent(cityUpdateMatch[1]), await readJsonBody(request));
        invalidatePublicCaches('city update');
        sendJson(response, result);
      } catch (error) {
        sendJson(response, { error: error.message || 'city_update_failed' }, error.statusCode || 500);
      }
      return;
    }

    const landingCandidatesMatch = request.method === 'GET' ? url.pathname.match(/^\/api\/admin\/landings\/([^/]+)\/candidates$/) : null;
    if (landingCandidatesMatch) {
      sendJson(response, await buildAdminLandingEventCandidates(db, decodeURIComponent(landingCandidatesMatch[1]), url.searchParams));
      return;
    }

    const landingDetailMatch = request.method === 'GET' ? url.pathname.match(/^\/api\/admin\/landings\/([^/]+)$/) : null;
    if (landingDetailMatch) {
      sendJson(response, await buildAdminLandingDetail(db, decodeURIComponent(landingDetailMatch[1]), url.searchParams));
      return;
    }

    const landingUpdateMatch = request.method === 'PATCH' ? url.pathname.match(/^\/api\/admin\/landings\/([^/]+)$/) : null;
    if (landingUpdateMatch) {
      const result = await updateAdminLanding(db, decodeURIComponent(landingUpdateMatch[1]), await readJsonBody(request));
      invalidatePublicCaches('landing update');
      sendJson(response, result);
      return;
    }

    const landingMatchUpdateMatch = request.method === 'PATCH' ? url.pathname.match(/^\/api\/admin\/landings\/([^/]+)\/matches\/([^/]+)$/) : null;
    if (landingMatchUpdateMatch) {
      const result = await updateAdminLandingMatch(
        db,
        decodeURIComponent(landingMatchUpdateMatch[1]),
        decodeURIComponent(landingMatchUpdateMatch[2]),
        await readJsonBody(request),
      );
      invalidatePublicCaches('landing match update');
      sendJson(response, result);
      return;
    }

    if (route === 'GET /api/admin/venues') {
      sendJson(response, await buildAdminVenuesList(db, url.searchParams));
      return;
    }

    if (route === 'POST /api/admin/venues') {
      try {
        const result = await createAdminVenue(db, await readJsonBody(request));
        invalidatePublicCaches('venue create');
        sendJson(response, result, 201);
      } catch (error) {
        sendJson(response, { error: error.message || 'venue_create_failed' }, 400);
      }
      return;
    }

    if (route === 'GET /api/admin/supplier-place-requests') {
      const status = String(url.searchParams.get('status') || '').trim().toUpperCase();
      try {
        sendJson(response, await buildAdminSupplierPlaceRequests(db, status));
      } catch (error) {
        sendJson(response, { error: error.message || 'place_requests_failed' }, 400);
      }
      return;
    }

    const supplierPlaceRequestMatch = url.pathname.match(/^\/api\/admin\/supplier-place-requests\/([^/]+)$/);
    if (supplierPlaceRequestMatch && request.method === 'GET') {
      const result = await getAdminSupplierPlaceRequest(db, decodeURIComponent(supplierPlaceRequestMatch[1]));
      sendJson(response, result || { error: 'place_request_not_found' }, result ? 200 : 404);
      return;
    }

    if (supplierPlaceRequestMatch && request.method === 'PATCH') {
      try {
        const requestId = decodeURIComponent(supplierPlaceRequestMatch[1]);
        const input = await readJsonBody(request);
        const action = String(input.action || '').toUpperCase();
        const result = action === 'APPLY'
          ? await applySupplierPlaceRequest(db, requestId, input)
          : action === 'ROLLBACK'
            ? await rollbackSupplierPlaceRequest(db, requestId, input)
            : await reviewSupplierPlaceRequest(db, requestId, input);
        if (result?.status === 'APPLIED' || result?.rolledBack) invalidatePublicCaches('supplier place request updated');
        sendJson(response, result || { error: 'place_request_not_found' }, result ? 200 : 404);
      } catch (error) {
        sendJson(response, { error: error.message || 'place_request_review_failed' }, 400);
      }
      return;
    }

    if (route === 'GET /api/admin/pdp/variants') {
      sendJson(response, PDP_VARIANTS);
      return;
    }

    if (route === 'POST /api/admin/event-pages') {
      try {
        const result = await createAdminEventPage(db, await readJsonBody(request));
        if (result) {
          invalidatePublicCaches('event page links created');
          scheduleEditorialRegistryRefresh('EventPage created');
        }
        sendJson(response, result, 201);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'invalid_event_page';
        const status = /unique|duplicate/i.test(message) ? 409 : 400;
        sendJson(response, { error: message }, status);
      }
      return;
    }

    const eventPageBatchAppendMatch = request.method === 'POST'
      ? url.pathname.match(/^\/api\/admin\/event-pages\/([^/]+)\/events\/batch$/)
      : null;
    if (eventPageBatchAppendMatch) {
      try {
        const result = await appendAdminEventPageEventsBatch(
          db,
          decodeURIComponent(eventPageBatchAppendMatch[1]),
          await readJsonBody(request),
        );
        if (result?.addedCount) {
          invalidatePublicCaches('event page event batch appended');
          scheduleEditorialRegistryRefresh('EventPage event links appended');
        }
        sendJson(response, result || { error: 'event_page_not_found' }, result ? 200 : 404);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'invalid_event_page_batch';
        const status = /already belong|published|unique|duplicate/i.test(message) ? 409 : 400;
        sendJson(response, { error: message }, status);
      }
      return;
    }

    const eventPageMergeMatch = request.method === 'POST'
      ? url.pathname.match(/^\/api\/admin\/event-pages\/([^/]+)\/merge$/)
      : null;
    if (eventPageMergeMatch) {
      try {
        const body = await readJsonBody(request);
        const result = await mergeAdminEventPages(
          db,
          decodeURIComponent(eventPageMergeMatch[1]),
          body?.sourcePageIds,
          body?.mergeGroupKey,
        );
        if (result) {
          invalidatePublicCaches('event pages consolidated');
          scheduleEditorialRegistryRefresh('EventPages merged');
        }
        sendJson(response, result || { error: 'event_page_not_found' }, result ? 200 : 404);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'event_page_merge_failed';
        const status = /already owned|different mergeGroupKey|conflict|different TourGroups/i.test(message) ? 409 : 400;
        sendJson(response, { error: message }, status);
      }
      return;
    }

    if (route === 'GET /api/admin/event-page-event-candidates') {
      const q = url.searchParams.get('q') || '';
      sendJson(response, await searchAdminEventPageEventCandidates(db, q));
      return;
    }

    if (route === 'GET /api/admin/event-tour-groups') {
      sendJson(response, await listAdminEventTourGroups(db));
      return;
    }

    if (route === 'POST /api/admin/event-tour-groups') {
      try {
        sendJson(response, await createAdminEventTourGroup(db, await readJsonBody(request)), 201);
      } catch (error) {
        sendJson(response, { error: error instanceof Error ? error.message : 'tour_group_create_failed' }, 400);
      }
      return;
    }

    const eventPageByEventMatch = request.method === 'GET'
      ? url.pathname.match(/^\/api\/admin\/event-pages\/by-event\/([^/]+)$/)
      : null;
    if (eventPageByEventMatch) {
      const result = await findAdminEventPageByEvent(db, decodeURIComponent(eventPageByEventMatch[1]));
      sendJson(response, result, result ? 200 : 404);
      return;
    }

    const eventPageEventsMatch = request.method === 'PUT'
      ? url.pathname.match(/^\/api\/admin\/event-pages\/([^/]+)\/events$/)
      : null;
    if (eventPageEventsMatch) {
      const id = decodeURIComponent(eventPageEventsMatch[1]);
      try {
        const result = await replaceAdminEventPageEvents(db, id, await readJsonBody(request));
        if (result) {
          invalidatePublicCaches('event page links updated');
          scheduleEditorialRegistryRefresh('EventPage event links updated');
        }
        sendJson(response, result, result ? 200 : 404);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'invalid_event_page_events';
        const status = /unique|duplicate/i.test(message) ? 409 : 400;
        sendJson(response, { error: message }, status);
      }
      return;
    }

    const eventPageTourGroupMatch = request.method === 'PUT'
      ? url.pathname.match(/^\/api\/admin\/event-pages\/([^/]+)\/tour-group$/)
      : null;
    if (eventPageTourGroupMatch) {
      try {
        const body = await readJsonBody(request);
        const result = await assignAdminEventPageTourGroup(
          db,
          decodeURIComponent(eventPageTourGroupMatch[1]),
          body?.tourGroupId ?? null,
        );
        if (result) invalidatePublicCaches('event page tour group updated');
        sendJson(response, result || { error: 'event_page_not_found' }, result ? 200 : 404);
      } catch (error) {
        sendJson(response, { error: error instanceof Error ? error.message : 'tour_group_assign_failed' }, 400);
      }
      return;
    }

    const eventPageMoveMatch = request.method === 'POST'
      ? url.pathname.match(/^\/api\/admin\/event-pages\/([^/]+)\/events\/move$/)
      : null;
    if (eventPageMoveMatch) {
      try {
        const body = await readJsonBody(request);
        const result = await moveAdminEventPageEvent(db, decodeURIComponent(eventPageMoveMatch[1]), body.eventId);
        if (result) {
          invalidatePublicCaches('event page links moved');
          scheduleEditorialRegistryRefresh('EventPage event moved');
        }
        sendJson(response, result, result ? 200 : 404);
      } catch (error) {
        sendJson(response, { error: error instanceof Error ? error.message : 'event_move_failed' }, 409);
      }
      return;
    }

    const eventPageSplitMatch = request.method === 'POST'
      ? url.pathname.match(/^\/api\/admin\/event-pages\/([^/]+)\/events\/split$/)
      : null;
    if (eventPageSplitMatch) {
      try {
        const body = await readJsonBody(request);
        const result = await splitAdminEventPageEvent(db, decodeURIComponent(eventPageSplitMatch[1]), body.eventId);
        if (result) {
          invalidatePublicCaches('event page links split');
          scheduleEditorialRegistryRefresh('EventPage event split');
        }
        sendJson(response, result, result ? 200 : 404);
      } catch (error) {
        sendJson(response, { error: error instanceof Error ? error.message : 'event_split_failed' }, 409);
      }
      return;
    }

    const eventPageRoutesMatch = request.method === 'POST'
      ? url.pathname.match(/^\/api\/admin\/event-pages\/([^/]+)\/routes$/)
      : null;
    if (eventPageRoutesMatch) {
      try {
        const result = await addAdminEventPageRoute(db, decodeURIComponent(eventPageRoutesMatch[1]), await readJsonBody(request));
        if (result) invalidatePublicCaches('event page route added');
        sendJson(response, result, result ? 201 : 404);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'invalid_event_page_route';
        const status = /unique|duplicate/i.test(message) ? 409 : 400;
        sendJson(response, { error: message }, status);
      }
      return;
    }

    const eventPagePublishMatch = request.method === 'POST'
      ? url.pathname.match(/^\/api\/admin\/event-pages\/([^/]+)\/publish$/)
      : null;
    if (eventPagePublishMatch) {
      try {
        const result = await publishAdminEventPage(db, decodeURIComponent(eventPagePublishMatch[1]));
        if (result) {
          invalidatePublicCaches('event page published');
          scheduleEditorialRegistryRefresh('EventPage published');
        }
        sendJson(response, result, result ? 200 : 404);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'event_page_publish_failed';
        sendJson(response, { error: message }, 400);
      }
      return;
    }

    const eventPageRouteMatch = request.method === 'DELETE'
      ? url.pathname.match(/^\/api\/admin\/event-pages\/([^/]+)\/routes\/([^/]+)$/)
      : null;
    if (eventPageRouteMatch) {
      const deleted = await deleteAdminEventPageRoute(db, decodeURIComponent(eventPageRouteMatch[1]), decodeURIComponent(eventPageRouteMatch[2]));
      if (deleted) invalidatePublicCaches('event page route deleted');
      sendJson(response, { deleted }, deleted ? 200 : 404);
      return;
    }

    const eventPageMatch = url.pathname.match(/^\/api\/admin\/event-pages\/([^/]+)$/);
    if (eventPageMatch && (request.method === 'GET' || request.method === 'PUT')) {
      const id = decodeURIComponent(eventPageMatch[1]);
      try {
        const result = request.method === 'GET'
          ? await getAdminEventPage(db, id)
          : await updateAdminEventPage(db, id, await readJsonBody(request));
        if (request.method === 'PUT' && result) {
          invalidatePublicCaches('event page content updated');
          scheduleEditorialRegistryRefresh('EventPage content imported or edited');
        }
        sendJson(response, result, result ? 200 : 404);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'invalid_event_page';
        const status = /unique|duplicate/i.test(message) ? 409 : 400;
        sendJson(response, { error: message }, status);
      }
      return;
    }

    const pdpMatch = url.pathname.match(/^\/api\/admin\/pdp\/(venues|events)\/([^/]+)$/);
    if (pdpMatch && (request.method === 'GET' || request.method === 'PUT')) {
      const entity = pdpMatch[1];
      const id = decodeURIComponent(pdpMatch[2]);
      try {
        const result = request.method === 'GET'
          ? await readPdpDocument(db, entity, id)
          : await savePdpDocument(db, entity, id, await readJsonBody(request));
        if (request.method === 'PUT' && result) invalidatePublicCaches('pdp document update');
        sendJson(response, result, result || request.method === 'GET' ? 200 : 404);
      } catch (error) {
        sendJson(response, { error: error instanceof Error ? error.message : 'invalid_pdp_document' }, 400);
      }
      return;
    }

    if (route === 'GET /api/admin/taxonomy') {
      sendJson(response, await buildAdminTaxonomy(db));
      return;
    }

    const venueDetailMatch = request.method === 'GET' ? url.pathname.match(/^\/api\/admin\/venues\/([^/]+)$/) : null;
    if (venueDetailMatch) {
      sendJson(response, await buildAdminVenueDetail(db, decodeURIComponent(venueDetailMatch[1])));
      return;
    }

    const venueUpdateMatch = request.method === 'PATCH' ? url.pathname.match(/^\/api\/admin\/venues\/([^/]+)$/) : null;
    if (venueUpdateMatch) {
      const result = await updateAdminVenue(db, decodeURIComponent(venueUpdateMatch[1]), await readJsonBody(request));
      invalidatePublicCaches('venue update');
      sendJson(response, result);
      return;
    }

    if (route === 'GET /api/admin/articles') {
      sendJson(response, await buildAdminArticlesList(db));
      return;
    }

    if (route === 'POST /api/admin/articles') {
      const result = await upsertAdminArticle(db, null, await readJsonBody(request));
      invalidatePublicCaches('article create');
      void revalidateNextBlogArticle({
        slug: result?.slug,
        citySlug: result?.citySlug,
        reason: 'article create',
      });
      sendJson(response, result, 201);
      return;
    }

    const articleDetailMatch = request.method === 'GET' ? url.pathname.match(/^\/api\/admin\/articles\/([^/]+)$/) : null;
    if (articleDetailMatch) {
      const detail = await buildAdminArticleDetail(db, decodeURIComponent(articleDetailMatch[1]));
      sendJson(response, detail || { error: 'article_not_found' }, detail ? 200 : 404);
      return;
    }

    const articleUpdateMatch = request.method === 'PATCH' ? url.pathname.match(/^\/api\/admin\/articles\/([^/]+)$/) : null;
    if (articleUpdateMatch) {
      const articleId = decodeURIComponent(articleUpdateMatch[1]);
      const before = await buildAdminArticleDetail(db, articleId);
      const result = await upsertAdminArticle(db, articleId, await readJsonBody(request));
      invalidatePublicCaches('article update');
      void revalidateNextBlogArticle({
        slug: result?.slug,
        previousSlug: before?.slug,
        citySlug: result?.citySlug || before?.citySlug,
        reason: 'article update',
      });
      sendJson(response, result);
      return;
    }

    const articleDeleteMatch = request.method === 'DELETE' ? url.pathname.match(/^\/api\/admin\/articles\/([^/]+)$/) : null;
    if (articleDeleteMatch) {
      const deleted = await deleteAdminArticle(db, decodeURIComponent(articleDeleteMatch[1]));
      if (!deleted) {
        sendJson(response, { error: 'article_not_found' }, 404);
        return;
      }
      invalidatePublicCaches('article delete');
      void revalidateNextBlogArticle({
        slug: deleted.slug,
        citySlug: deleted.citySlug,
        reason: 'article delete',
      });
      sendJson(response, { ok: true, deleted });
      return;
    }

    const eventDetailMatch = request.method === 'GET' ? url.pathname.match(/^\/api\/admin\/events\/([^/]+)$/) : null;
    if (eventDetailMatch) {
      sendJson(response, await buildAdminEventDetail(db, decodeURIComponent(eventDetailMatch[1])));
      return;
    }

    const eventOverrideMatch = request.method === 'PATCH' ? url.pathname.match(/^\/api\/admin\/events\/([^/]+)\/override$/) : null;
    if (eventOverrideMatch) {
      const eventId = decodeURIComponent(eventOverrideMatch[1]);
      const result = await updateAdminEventOverride(db, eventId, await readJsonBody(request));
      const slugRow = await db.query('select slug from "Event" where id = $1 limit 1', [eventId]).catch(() => null);
      invalidatePublicCaches('event override update', { slug: slugRow?.rows?.[0]?.slug });
      sendJson(response, result);
      return;
    }

    const eventModerationMatch = request.method === 'PATCH' ? url.pathname.match(/^\/api\/admin\/events\/([^/]+)\/moderation$/) : null;
    if (eventModerationMatch) {
      const eventId = decodeURIComponent(eventModerationMatch[1]);
      const body = await readJsonBody(request);
      const result = await updateAdminEventOverride(db, eventId, { editorStatus: body.editorStatus });
      const slugRow = await db.query('select slug from "Event" where id = $1 limit 1', [eventId]).catch(() => null);
      invalidatePublicCaches('event moderation update', { slug: slugRow?.rows?.[0]?.slug });
      sendJson(response, result);
      return;
    }

    const eventTaxonomyMatch = request.method === 'PATCH' ? url.pathname.match(/^\/api\/admin\/events\/([^/]+)\/taxonomy$/) : null;
    if (eventTaxonomyMatch) {
      const eventId = decodeURIComponent(eventTaxonomyMatch[1]);
      const result = await updateAdminEventTaxonomy(db, eventId, await readJsonBody(request));
      const slugRow = await db.query('select slug from "Event" where id = $1 limit 1', [eventId]).catch(() => null);
      invalidatePublicCaches('event taxonomy update', { slug: slugRow?.rows?.[0]?.slug });
      sendJson(response, result);
      return;
    }

    const eventVenueLinkSuggestionsMatch =
      request.method === 'GET'
        ? url.pathname.match(/^\/api\/admin\/events\/([^/]+)\/venue-link-suggestions$/)
        : null;
    if (eventVenueLinkSuggestionsMatch) {
      const result = await suggestAdminEventVenueLinks(
        db,
        decodeURIComponent(eventVenueLinkSuggestionsMatch[1]),
        { radiusM: url.searchParams.get('radiusM') },
      );
      if (!result) {
        sendJson(response, { error: 'not_found' }, 404);
        return;
      }
      sendJson(response, result);
      return;
    }

    const eventVenueLinksApplyMatch =
      request.method === 'POST'
        ? url.pathname.match(/^\/api\/admin\/events\/([^/]+)\/venue-links:apply$/)
        : null;
    if (eventVenueLinksApplyMatch) {
      const result = await applyAdminEventVenueLinks(
        db,
        decodeURIComponent(eventVenueLinksApplyMatch[1]),
        await readJsonBody(request),
      );
      if (!result) {
        sendJson(response, { error: 'not_found' }, 404);
        return;
      }
      if (result.error) {
        sendJson(response, result, 400);
        return;
      }
      invalidatePublicCaches('event venue links merge apply');
      sendJson(response, result);
      return;
    }

    const eventVenueLinksMatch =
      request.method === 'PATCH' || request.method === 'PUT'
        ? url.pathname.match(/^\/api\/admin\/events\/([^/]+)\/venue-links$/)
        : null;
    if (eventVenueLinksMatch) {
      const result = await updateAdminEventVenueLinks(
        db,
        decodeURIComponent(eventVenueLinksMatch[1]),
        await readJsonBody(request),
      );
      if (!result) {
        sendJson(response, { error: 'not_found' }, 404);
        return;
      }
      invalidatePublicCaches('event venue links update');
      sendJson(response, result);
      return;
    }

    if (route === 'GET /api/catalog/sessions') {
      sendJson(response, await withDataFallback(() => buildCatalogSessions(db, url.searchParams), 'apps/public/data.js', 'PUBLIC_DATA', (payload) => filterSessions(payload.sessions || [], url.searchParams)));
      return;
    }

    if (route === 'GET /api/sources/ticketscloud/summary') {
      sendJson(response, await readJson('data/ticketscloud/summary.public.json'));
      return;
    }

    sendJson(response, { error: 'not_found', path: url.pathname }, 404);
  } catch (error) {
    sendJson(
      response,
      {
        error: 'internal_error',
        message: error instanceof Error ? error.message : String(error),
      },
      500,
    );
  } finally {
    activeCorsRequest = null;
  }
}

export function startServer(options = {}) {
  const host = options.host || '127.0.0.1';
  const serverPort = Number(options.port || port);
  const requestHandler = options.handler || handleRequest;
  const server = createServer(requestHandler);
  const listen = () => server.listen(serverPort, host, () => {
    console.log(`Daibilet backend listening on http://${host}:${serverPort}`);
    // Avoid double full warm (startup + post-sync). Opt-in via DAIBILET_PUBLIC_STARTUP_WARM=1.
    if (!options.prewarmBeforeListen && (options.warmPublicOnStartup ?? DAIBILET_PUBLIC_STARTUP_WARM)) {
      void warmPublicCaches('startup');
    }
    // Admin Events/Dashboard use SQL read-model (no full catalog in RAM).
    // Full grouped warm remains opt-in for Landings SWR: DAIBILET_ADMIN_STARTUP_WARM=1.
    const adminStartupWarm =
      options.warmAdminOnStartup ??
      ['1', 'true', 'yes', 'on'].includes(String(process.env.DAIBILET_ADMIN_STARTUP_WARM || '').toLowerCase());
    if (adminStartupWarm) {
      void warmAdminGroupedEventsCache(db, 'startup')
        .then(async () => {
          await Promise.all([
            buildAdminLandingsList(db, new URLSearchParams()),
            buildAdminSources(db),
          ]);
        })
        .catch((error) => {
          console.warn(`Admin cache warm failed: ${error instanceof Error ? error.message : String(error)}`);
        });
    } else {
      console.log('Admin full-catalog startup warm skipped (DAIBILET_ADMIN_STARTUP_WARM off; Events uses SQL read-model)');
      void buildAdminSources(db).catch((error) => {
        console.warn(`Admin sources warm failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
    scheduleTeplohodAutoSync();
    scheduleStaleOrderArchive();
  });
  if (options.prewarmBeforeListen) {
    console.log('Warming public caches before listen...');
    void warmPublicCaches('startup').finally(listen);
  } else {
    if (!(options.warmPublicOnStartup ?? DAIBILET_PUBLIC_STARTUP_WARM)) {
      console.log('Public startup warm skipped (DAIBILET_PUBLIC_STARTUP_WARM off; post-sync delayed warm remains)');
    }
    listen();
  }
  return server;
}

if (isMainModule()) {
  startServer();
}

function isMainModule() {
  const entry = process.argv[1];
  return Boolean(entry && import.meta.url === pathToFileURL(entry).href);
}

async function getTeplohodLastCatalogSuccessMs() {
  try {
    const result = await db.query(
      `
        select ssr."finishedAt", ssr."startedAt"
        from "SourceSyncRun" ssr
        join "Source" s on s.id = ssr."sourceId"
        where s.code::text = 'TEPLOHOD'
          and ssr.status::text = 'SUCCESS'
          and coalesce(ssr.mode, '') !~* 'orders|order|polling'
        order by coalesce(ssr."finishedAt", ssr."startedAt") desc
        limit 1
      `,
    );
    const row = result.rows?.[0];
    if (!row) return null;
    const at = row.finishedAt || row.startedAt;
    const ms = at ? new Date(at).getTime() : NaN;
    return Number.isFinite(ms) ? ms : null;
  } catch (error) {
    console.warn(
      `Teplohod last-sync lookup failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

function scheduleTeplohodAutoSync() {
  if (!TEP_AUTO_SYNC_ENABLED) {
    console.log('Teplohod in-process auto-sync disabled (TEP_AUTO_SYNC_ENABLED=0; use cron/systemd tep-catalog-sync)');
    return;
  }
  if (!Number.isFinite(TEP_AUTO_SYNC_INTERVAL_MS) || TEP_AUTO_SYNC_INTERVAL_MS < 60_000) {
    return;
  }

  const run = async (reason) => {
    if (tepAutoSyncInFlight) {
      console.log(`Teplohod auto-sync skipped (${reason}): previous run still active`);
      return;
    }

    if (
      reason === 'startup-delay' &&
      Number.isFinite(TEP_AUTO_SYNC_SKIP_IF_FRESH_MS) &&
      TEP_AUTO_SYNC_SKIP_IF_FRESH_MS > 0
    ) {
      const lastMs = await getTeplohodLastCatalogSuccessMs();
      if (lastMs != null && Date.now() - lastMs < TEP_AUTO_SYNC_SKIP_IF_FRESH_MS) {
        const ageMin = Math.round((Date.now() - lastMs) / 60000);
        console.log(
          `Teplohod auto-sync skipped (startup-delay): last SUCCESS ${ageMin} min ago (< ${Math.round(TEP_AUTO_SYNC_SKIP_IF_FRESH_MS / 60000)} min fresh window)`,
        );
        return;
      }
    }

    tepAutoSyncInFlight = true;
    const startedAt = Date.now();
    try {
      console.log(`Teplohod auto-sync started (${reason})`);
      const result = await runTeplohodSync();
      const indexability = await reconcileActiveRewriteIndexability(db);
      if (indexability.changed.length) {
        await revalidateEventPageIndexabilityChanges(indexability.changed, 'teplohod-auto-sync-indexability');
        console.log(`EventPage indexability reconciled: changed=${indexability.changed.length}`);
      }
      // Invalidate immediately; defer warm/revalidate to avoid stacking with import peak.
      invalidatePublicCaches('teplohod auto-sync', { warm: false });
      if (tepAutoSyncWarmTimer) clearTimeout(tepAutoSyncWarmTimer);
      const warmDelay = Number.isFinite(TEP_AUTO_SYNC_WARM_DELAY_MS) ? Math.max(0, TEP_AUTO_SYNC_WARM_DELAY_MS) : 0;
      if (warmDelay > 0) {
        console.log(`Teplohod cache warm scheduled in ${Math.round(warmDelay / 1000)}s`);
        tepAutoSyncWarmTimer = setTimeout(() => {
          tepAutoSyncWarmTimer = null;
          invalidatePublicCaches('teplohod auto-sync delayed-warm', { warm: true });
        }, warmDelay);
      } else {
        invalidatePublicCaches('teplohod auto-sync', { warm: true });
      }
      const landingAudit = await runLandingAudit(db, rootDir);
      const elapsed = Date.now() - startedAt;
      console.log(
        `Teplohod auto-sync finished in ${elapsed}ms: imported=${result.stats?.importedEvents ?? '?'}, sessions=${result.stats?.sessions ?? '?'}, openDate=${result.stats?.openDateEvents ?? '?'}, indexabilityChanged=${indexability.changed.length}, audit=${landingAudit?.summary?.failed ?? 0} failed`,
      );
    } catch (error) {
      console.warn(
        `Teplohod auto-sync failed (${reason}): ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      tepAutoSyncInFlight = false;
    }
  };

  const firstDelayMs = Number.isFinite(TEP_AUTO_SYNC_STARTUP_DELAY_MS)
    ? Math.max(60_000, TEP_AUTO_SYNC_STARTUP_DELAY_MS)
    : Math.min(120_000, TEP_AUTO_SYNC_INTERVAL_MS);
  setTimeout(() => {
    void run('startup-delay');
  }, firstDelayMs);
  setInterval(() => {
    void run('interval');
  }, TEP_AUTO_SYNC_INTERVAL_MS);
  console.log(
    `Teplohod auto-sync enabled: every ${Math.round(TEP_AUTO_SYNC_INTERVAL_MS / 60000)} min, first run in ${Math.round(firstDelayMs / 1000)}s, warm delay ${Math.round((Number.isFinite(TEP_AUTO_SYNC_WARM_DELAY_MS) ? TEP_AUTO_SYNC_WARM_DELAY_MS : 0) / 1000)}s, skip-if-fresh ${Math.round((Number.isFinite(TEP_AUTO_SYNC_SKIP_IF_FRESH_MS) ? TEP_AUTO_SYNC_SKIP_IF_FRESH_MS : 0) / 60000)} min`,
  );
}

const STALE_ORDER_ARCHIVE_INTERVAL_MS = 6 * 60 * 60 * 1000; // every 6 hours

function scheduleStaleOrderArchive() {
  const run = async (reason) => {
    try {
      const result = await archiveStaleCancelledOrders(db);
      if (result.archived > 0) {
        console.log(`Stale order archive (${reason}): moved ${result.archived} cancelled/deleted orders older than ${result.olderThanDays}d`);
      }
    } catch (error) {
      console.warn(`Stale order archive failed (${reason}): ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  setTimeout(() => {
    void run('startup');
  }, 45_000);
  setInterval(() => {
    void run('interval');
  }, STALE_ORDER_ARCHIVE_INTERVAL_MS);
  console.log('Stale cancelled-order archive enabled: every 6h, threshold 30d');
}

async function buildPublicLandingPageWithFallback(db, landingSlug, cityFilter = '') {
  const city = String(cityFilter || '').trim().toLowerCase();
  const cityArg = city && city !== 'all' ? city : '';
  const managed = await buildPublicLandingPageManaged(db, landingSlug, cityArg);
  if (managed) return managed;
  return buildPublicLandingPage(db, landingSlug, cityArg);
}

export async function warmPublicCaches(reason) {
  const startedAt = Date.now();
  try {
    const [[destinations, preview, stats], typed] = await Promise.all([
      Promise.all([
        buildPublicDestinations(db),
        buildPublicHomePreview(db),
        buildPublicStats(db),
        warmPublicCatalogCache(db),
      ]),
      Promise.all([...publicCacheWarmers].map((warmer) => Promise.resolve().then(() => warmer(reason)))),
    ]);
    await Promise.all([
      withPublicResponseCache('venues:family=institution&limit=36', () =>
        buildPublicVenuesCatalog(db, new URLSearchParams({ family: 'institution', limit: '36' })),
      ),
      withPublicResponseCache('venues:family=location&limit=36', () =>
        buildPublicVenuesCatalog(db, new URLSearchParams({ family: 'location', limit: '36' })),
      ),
      // Key SSR routes: top cities + landings after deploy/sync.
      withPublicResponseCache('city:sankt-peterburg', () => buildPublicCityPage(db, 'sankt-peterburg').catch(() => null)),
      withPublicResponseCache('city:moscow', () => buildPublicCityPage(db, 'moscow').catch(() => null)),
      withPublicResponseCache('landing:river-cruises', () => buildPublicLandingPageWithFallback(db, 'river-cruises').catch(() => null)),
      withPublicResponseCache('landing:bus-tours', () => buildPublicLandingPageWithFallback(db, 'bus-tours').catch(() => null)),
      withPublicResponseCache('events:limit=50', () =>
        buildCatalogSessions(db, new URLSearchParams({ limit: '50', sort: 'time' })).catch(() => null),
      ),
    ]);
    const elapsed = Date.now() - startedAt;
    const typedSummary = typed.filter(Boolean).map((item) =>
      `${item.events || 0} typed events in ${item.elapsedMs || elapsed}ms`).join(', ');
    console.log(
      `Public cache warmed after ${reason}: ${stats?.stats?.events || preview?.sessions?.length || 0} events, ${destinations?.destinations?.length || 0} destinations in ${elapsed}ms${typedSummary ? `; ${typedSummary}` : ''}`,
    );
    // Keep admin Events/Dashboard/Landings cold-start off the critical switch path.
    void warmAdminGroupedEventsCache(db, `after:${reason}`).catch((error) => {
      console.warn(`Admin cache warm failed after ${reason}: ${error instanceof Error ? error.message : String(error)}`);
    });
    return { elapsedMs: elapsed, typed, mode: 'full' };
  } catch (error) {
    console.warn(`Public cache warm failed after ${reason}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/** Light warm after catalog sync: core home/catalog only (no venues/cities/landings/admin full rebuild). */
export async function warmPublicCachesLight(reason) {
  const startedAt = Date.now();
  try {
    const [destinations, preview, stats] = await Promise.all([
      buildPublicDestinations(db),
      buildPublicHomePreview(db),
      buildPublicStats(db),
    ]);
    await warmPublicCatalogCache(db);
    await withPublicResponseCache('events:limit=50', () =>
      buildCatalogSessions(db, new URLSearchParams({ limit: '50', sort: 'time' })).catch(() => null),
    );
    const elapsed = Date.now() - startedAt;
    console.log(
      `Public cache light-warmed after ${reason}: ${stats?.stats?.events || preview?.sessions?.length || 0} events, ${destinations?.destinations?.length || 0} destinations in ${elapsed}ms`,
    );
    return { elapsedMs: elapsed, mode: 'light' };
  } catch (error) {
    console.warn(`Public cache light warm failed after ${reason}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

export function invalidatePublicCaches(reason, options = {}) {
  publicResponseCache.clear();
  clearPublicDataCaches();
  for (const invalidator of publicCacheInvalidators) {
    try {
      invalidator(reason, options);
    } catch (error) {
      console.warn(`Public cache invalidator failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const warmMode = resolveWarmMode(options);
  if (warmMode === 'full') {
    invalidateAdminGroupedEventsCache(db, `public:${reason}`);
    void warmPublicCaches(reason);
  } else if (warmMode === 'light') {
    void warmPublicCachesLight(reason);
  }
}

function resolveWarmMode(options = {}) {
  if (options.warm === 'light' || options.warmMode === 'light') return 'light';
  if (options.warm === 'full' || options.warmMode === 'full') return 'full';
  if (options.warm === true) return 'full';
  return 'none';
}

function summarizeIndexability(result) {
  return {
    checked: result.checked,
    indexed: result.indexed,
    noindex: result.noindex,
    changedToIndex: result.flagChangedToIndex,
    changedToNoindex: result.flagChangedToNoindex,
    reviewRequired: result.reviewRequired.length,
  };
}

export function registerPublicCacheInvalidator(invalidator) {
  publicCacheInvalidators.add(invalidator);
  return () => publicCacheInvalidators.delete(invalidator);
}

export function registerPublicCacheWarmer(warmer) {
  publicCacheWarmers.add(warmer);
  return () => publicCacheWarmers.delete(warmer);
}

registerPublicCacheInvalidator((reason, options = {}) => {
  clearPublicArticlesDtoCache();
  const reasonText = String(reason || '');
  const isEventUpdate = /event\s+(override|moderation|taxonomy|venue|change|page)/i.test(reasonText);
  // Admin city PATCH: always bust Next destinations Data Cache (TTL 86400), not only on warm.
  const isCityOrDestinationsUpdate =
    /city\s+update|destinations?\s+refresh/i.test(reasonText);
  // Catalog sync / warm: full home revalidate. Event admin edits: always bust Next event ISR
  // (even without warm) so price/schedule changes are not stuck for EVENT_PAGE_REVALIDATE=7200.
  if (isEventUpdate) {
    const eventSlug = String(options?.slug || '').trim() || undefined;
    import('./revalidate-next-blog.js')
      .then(({ revalidateNextEventPage }) =>
        revalidateNextEventPage({ slug: eventSlug, reason: reasonText }),
      )
      .catch((error) => {
        console.warn(`Next event revalidate failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    return;
  }
  if (isCityOrDestinationsUpdate) {
    import('./revalidate-next-blog.js')
      .then(({ revalidateNextDestinations }) =>
        revalidateNextDestinations({ reason: reasonText }),
      )
      .catch((error) => {
        console.warn(
          `Next destinations revalidate failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    return;
  }
  if (!options?.warm) return;
  import('./revalidate-next-home.js')
    .then(({ revalidateNextHome }) => revalidateNextHome(reason))
    .catch((error) => {
      console.warn(`Next home revalidate failed: ${error instanceof Error ? error.message : String(error)}`);
    });
});

async function readJson(relativePath) {
  const absolutePath = path.join(rootDir, relativePath);
  const cached = jsonCache.get(absolutePath);
  if (cached) return cached;
  const payload = JSON.parse(await readFile(absolutePath, 'utf8'));
  jsonCache.set(absolutePath, payload);
  return payload;
}

async function readWindowData(relativePath, variableName) {
  const absolutePath = path.join(rootDir, relativePath);
  const cached = jsonCache.get(absolutePath);
  if (cached) return cached;

  const source = await readFile(absolutePath, 'utf8');
  const prefix = `window.${variableName} = `;
  if (!source.startsWith(prefix)) {
    throw new Error(`Unexpected data file format: ${relativePath}`);
  }

  const jsonText = source.slice(prefix.length).replace(/;\s*$/, '');
  const payload = JSON.parse(jsonText);
  jsonCache.set(absolutePath, payload);
  return payload;
}

async function withDataFallback(factory, relativePath, variableName, fallbackMapper = (payload) => payload) {
  try {
    return await factory();
  } catch (error) {
    console.warn(`Falling back to ${relativePath}: ${error instanceof Error ? error.message : String(error)}`);
    return fallbackMapper(await readWindowData(relativePath, variableName));
  }
}

async function withPublicResponseCache(key, factory) {
  const now = Date.now();
  const cached = publicResponseCache.get(key);
  if (cached && cached.expiresAt > now) return cached.payload;

  const inflight = publicResponseCacheBuilds.get(key);
  if (inflight) return inflight;

  const build = Promise.resolve()
    .then(() => factory())
    .then((payload) => {
      publicResponseCache.set(key, {
        expiresAt: Date.now() + PUBLIC_RESPONSE_CACHE_MS,
        payload,
      });
      trimPublicResponseCache();
      return payload;
    })
    .finally(() => {
      if (publicResponseCacheBuilds.get(key) === build) publicResponseCacheBuilds.delete(key);
    });

  publicResponseCacheBuilds.set(key, build);
  return build;
}

function trimPublicResponseCache() {
  if (publicResponseCache.size <= MAX_PUBLIC_RESPONSE_CACHE_ENTRIES) return;
  const overflow = publicResponseCache.size - MAX_PUBLIC_RESPONSE_CACHE_ENTRIES;
  for (const key of Array.from(publicResponseCache.keys()).slice(0, overflow)) {
    publicResponseCache.delete(key);
  }
}

async function readJsonBody(request) {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function filterSessions(sessions, searchParams) {
  const limit = clampNumber(searchParams.get('limit'), 1, 300, 100);
  const offset = clampNumber(searchParams.get('offset'), 0, 100000, 0);
  const query = String(searchParams.get('q') || '').trim().toLowerCase();
  const destination = searchParams.get('destination');
  const city = searchParams.get('city');
  const category = searchParams.get('category');
  const landing = searchParams.get('landing');
  const excludeLandingSet = new Set(
    [
      ...searchParams.getAll('excludeLanding'),
      ...String(searchParams.get('excludeLanding') || '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
    ]
      .map((slug) => String(slug || '').trim().toLowerCase())
      .filter(Boolean),
  );
  const date = searchParams.get('date');
  const sort = searchParams.get('sort') || 'time';
  const maxPrice = Number(searchParams.get('maxPrice'));
  const minPrice = Number(searchParams.get('minPrice'));
  const dateFrom = String(searchParams.get('dateFrom') || '').trim();
  const dateTo = String(searchParams.get('dateTo') || '').trim();
  const ageMax = Number(searchParams.get('ageMax'));
  const facets = buildFallbackFacets(sessions);

  const rows = sessions.filter((session) => {
    if (!sessionHasCoverImage(session)) return false;
    if (destination && destination !== 'all' && session.destination !== destination) return false;
    if (city && city !== 'all' && session.city !== city && session.destination !== city) return false;
    if (category && category !== 'all' && session.category !== category && !(session.tags || []).includes(category)) return false;
    if (landing && landing !== 'all' && !(session.landingSlugs || []).includes(landing)) return false;
    if (excludeLandingSet.size) {
      const sessionLandings = (session.landingSlugs || []).map((slug) =>
        String(slug || '').trim().toLowerCase(),
      );
      if (sessionLandings.some((slug) => excludeLandingSet.has(slug))) return false;
    }
    if (dateFrom || dateTo) {
      if (!matchesFallbackCatalogDateRange(session, dateFrom, dateTo)) return false;
    } else if (date && date !== 'all' && !matchesSessionDate(session, date)) return false;
    if (!matchesFallbackCatalogPrice(session, minPrice, maxPrice)) return false;
    if (Number.isFinite(ageMax) && ageMax >= 0 && !matchesFallbackCatalogAgeLimit(session, ageMax)) return false;
    if (!query) return true;
    const haystack = [
      session.title,
      session.city,
      session.destination,
      session.venue,
      session.category,
      ...(session.tags || []),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(query);
  });

  const sorted = sortPublicSessions(rows, sort);
  const arranged =
    sort === 'price' ||
    sort === 'price_asc' ||
    sort === 'price_desc' ||
    sort === 'time' ||
    sort === 'departing_soon'
      ? sorted
      : spreadCatalogSessionsByCoverImage(sorted);
  return {
    total: arranged.length,
    offset,
    limit,
    items: arranged.slice(offset, offset + limit),
    facets,
  };
}

function buildFallbackFacets(sessions) {
  return {
    cities: countSessionValues(sessions.map((session) => session.city || session.destination)).map(([name, events]) => ({ name, events })),
    categories: countSessionValues(sessions.map((session) => session.category)).map(([name, events]) => ({ name, events })),
    tags: countSessionValues(sessions.flatMap((session) => session.tags || []))
      .filter(([name]) => name.length <= 32)
      .slice(0, 24)
      .map(([name, events]) => ({ name, events })),
    landings: countSessionValues(sessions.flatMap((session) => session.landingSlugs || []))
      .map(([slug, events]) => ({ slug, title: humanizeSlug(slug), events })),
    priceSteps: buildFallbackPriceSteps(sessions),
  };
}

function sortPublicSessions(sessions, sort) {
  const sorted = [...sessions];
  if (sort === 'price' || sort === 'price_asc') {
    return sorted.sort((a, b) => {
      const aPrice = Number.isFinite(a.priceFrom) ? a.priceFrom : Number.POSITIVE_INFINITY;
      const bPrice = Number.isFinite(b.priceFrom) ? b.priceFrom : Number.POSITIVE_INFINITY;
      return aPrice - bPrice || comparePublicSessionTime(a, b);
    });
  }
  if (sort === 'price_desc') {
    return sorted.sort((a, b) => {
      const aPrice = Number.isFinite(a.priceFrom) ? a.priceFrom : Number.POSITIVE_INFINITY;
      const bPrice = Number.isFinite(b.priceFrom) ? b.priceFrom : Number.POSITIVE_INFINITY;
      return bPrice - aPrice || comparePublicSessionTime(a, b);
    });
  }
  if (sort === 'popular') {
    return sorted.sort((a, b) => (b.sessionCount || 1) - (a.sessionCount || 1) || comparePublicSessionTime(a, b));
  }
  return sorted.sort(comparePublicSessionTime);
}

function comparePublicSessionTime(a, b) {
  const aTime = a.startsAt ? new Date(a.startsAt).getTime() : Number.POSITIVE_INFINITY;
  const bTime = b.startsAt ? new Date(b.startsAt).getTime() : Number.POSITIVE_INFINITY;
  return aTime - bTime || String(a.title || '').localeCompare(String(b.title || ''), 'ru');
}

function countSessionValues(values) {
  const counts = new Map();
  for (const value of values) {
    if (!value) continue;
    counts.set(value, (counts.get(value) || 0) + 1);
  }
  return Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), 'ru'));
}

function buildFallbackPriceSteps(sessions) {
  const max = sessions
    .map((session) => session.priceFrom)
    .filter((price) => Number.isFinite(price) && price >= 100)
    .sort((a, b) => a - b)
    .at(-1);
  const candidates = [500, 1000, 1500, 2000, 3000, 5000].filter((price) => Number.isFinite(max) && price <= max);
  return candidates.length ? candidates : [1000, 2000, 3000];
}

function humanizeSlug(slug) {
  return String(slug || '')
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function matchesFallbackCatalogAgeLimit(session, ageMax) {
  const raw = session.ageLimit;
  if (raw == null || raw === '') return true;
  const match = String(raw).match(/\d+/);
  if (!match) return true;
  const limit = Number(match[0]);
  return Number.isFinite(limit) ? limit <= ageMax : true;
}

function matchesFallbackCatalogDateRange(session, dateFrom, dateTo) {
  const from = dateFrom ? startOfLocalDay(new Date(dateFrom)) : null;
  const to = dateTo ? startOfLocalDay(new Date(dateTo)) : null;
  if (!from && !to) return true;
  const startsAt = new Date(session.startsAt);
  if (!Number.isFinite(startsAt.getTime())) return true;
  const eventDay = startOfLocalDay(startsAt);
  if (from && eventDay < from) return false;
  if (to && eventDay > to) return false;
  return true;
}

function matchesFallbackCatalogPrice(session, minPrice, maxPrice) {
  const price = session.priceFrom;
  const min = Number(minPrice);
  const max = Number(maxPrice);
  const wantsFree = minPrice === 0 && maxPrice === 0;
  if (wantsFree) return !Number.isFinite(price) || price <= 0;
  if (Number.isFinite(min) && min > 0 && (!Number.isFinite(price) || price < min)) return false;
  if (Number.isFinite(max) && max > 0 && (!Number.isFinite(price) || price > max)) return false;
  return true;
}

function matchesSessionDate(session, dateFilter) {
  const startsAt = new Date(session.startsAt);
  if (!Number.isFinite(startsAt.getTime())) return dateFilter === 'all';

  const today = startOfLocalDay(new Date());
  const eventDay = startOfLocalDay(startsAt);
  const diffDays = Math.round((eventDay.getTime() - today.getTime()) / 86400000);

  if (dateFilter === 'today') return diffDays === 0;
  if (dateFilter === 'tomorrow') return diffDays === 1;
  if (dateFilter === 'weekend') {
    const day = startsAt.getDay();
    return day === 0 || day === 6;
  }
  if (dateFilter === 'evening') return session.timeBucket === 'evening' || session.timeBucket === 'night';

  return true;
}

function startOfLocalDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function clampNumber(value, min, max, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

function canonicalSearchParams(searchParams, excludeKeys = []) {
  const excluded = new Set(excludeKeys);
  const pairs = [];
  for (const [key, value] of searchParams.entries()) {
    if (excluded.has(key)) continue;
    pairs.push([key, value]);
  }
  pairs.sort(([aKey, aValue], [bKey, bValue]) => aKey.localeCompare(bKey) || aValue.localeCompare(bValue));
  return new URLSearchParams(pairs).toString();
}

function runTeplohodSync() {
  return new Promise((resolve, reject) => {
    const startedAt = new Date().toISOString();
    const tepScript = path.join(rootDir, 'scripts', 'tep-import-fixtures.js');
    const niceN = Number(process.env.TEP_SYNC_NICE || 15);
    const useNice = process.platform !== 'win32' && Number.isFinite(niceN) && niceN > 0;
    const child = spawn(
      useNice ? 'nice' : process.execPath,
      useNice ? ['-n', String(niceN), process.execPath, tepScript] : [tepScript],
      {
      cwd: rootDir,
      env: process.env,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        const error = new Error(stderr || stdout || `Teplohod sync failed with exit code ${code}`);
        error.statusCode = 500;
        reject(error);
        return;
      }

      let stats = null;
      try {
        const match = stdout.match(/\{[\s\S]*\}\s*$/);
        stats = match ? JSON.parse(match[0]) : null;
      } catch {
        stats = null;
      }

      resolve({
        ok: true,
        source: 'TEPLOHOD',
        mode: process.env.TEP_API_URL ? (process.env.TEP_API_URL.includes('127.0.0.1') || process.env.TEP_API_URL.includes('localhost') ? 'fixtures-bridge' : 'api-ip') : 'fixtures',
        startedAt,
        finishedAt: new Date().toISOString(),
        stats,
        output: stdout.trim(),
      });
    });
  });
}

function runTicketscloudCatalogSync(searchParams = new URLSearchParams()) {
  const idsRaw = searchParams.get('ids') || '';
  const ids = idsRaw
    .split(/[,;\s]+/)
    .map((id) => id.trim())
    .filter(Boolean);
  const dryRun = searchParams.get('dryRun') === '1' || searchParams.get('dry-run') === '1';

  if (ids.length) {
    return runTicketscloudIdsSync(ids, { dryRun });
  }

  return new Promise((resolve, reject) => {
    const startedAt = new Date().toISOString();
    const child = spawn(process.execPath, [path.join(rootDir, 'scripts', 'tc-full-sync.js')], {
      cwd: rootDir,
      env: process.env,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', async (code) => {
      if (code !== 0) {
        const error = new Error(stderr || stdout || `Ticketscloud catalog sync failed with exit code ${code}`);
        error.statusCode = 500;
        reject(error);
        return;
      }

      const fetchSummary = await readJsonFileIfExists('data/ticketscloud/summary.public.json');
      let importResult;
      try {
        importResult = await runTicketscloudCatalogImport();
      } catch (error) {
        error.statusCode = error.statusCode || 500;
        reject(error);
        return;
      }

      resolve({
        ok: true,
        source: 'TICKETSCLOUD',
        mode: 'catalog+import',
        startedAt,
        finishedAt: new Date().toISOString(),
        fetch: {
          stats: fetchSummary?.counts || parseLastJsonObject(stdout)?.counts || parseLastJsonObject(stdout),
          output: stdout.trim(),
        },
        import: importResult,
        stats: importResult.stats || fetchSummary?.counts || null,
        output: [stdout.trim(), importResult.output].filter(Boolean).join('\n\n--- import ---\n\n'),
      });
    });
  });
}

function runTicketscloudIdsSync(ids, { dryRun = false } = {}) {
  return new Promise((resolve, reject) => {
    const startedAt = new Date().toISOString();
    const args = [path.join(rootDir, 'scripts', 'tc-sync.js'), `--ids=${ids.join(',')}`];
    if (dryRun) args.push('--dry-run');
    args.push('--skip-revalidate');

    const child = spawn(process.execPath, args, {
      cwd: rootDir,
      env: process.env,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        const error = new Error(stderr || stdout || `Ticketscloud ids sync failed with exit code ${code}`);
        error.statusCode = 500;
        reject(error);
        return;
      }

      let stats = null;
      try {
        stats = parseLastJsonObject(stdout);
      } catch {
        stats = null;
      }

      resolve({
        ok: true,
        source: 'TICKETSCLOUD',
        mode: dryRun ? 'ids-dry-run' : 'ids-upsert',
        startedAt,
        finishedAt: new Date().toISOString(),
        ids,
        dryRun,
        stats,
        output: stdout.trim(),
      });
    });
  });
}

function runTicketscloudCatalogImport() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(rootDir, 'scripts', 'tc-import-catalog.js')], {
      cwd: rootDir,
      env: process.env,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        const error = new Error(stderr || stdout || `Ticketscloud catalog import failed with exit code ${code}`);
        error.statusCode = 500;
        reject(error);
        return;
      }

      let stats = null;
      try {
        stats = parseLastJsonObject(stdout);
      } catch {
        stats = null;
      }

      resolve({
        ok: true,
        stats,
        output: stdout.trim(),
      });
    });
  });
}

function runTeplohodOrdersSync(searchParams = new URLSearchParams()) {
  return new Promise((resolve, reject) => {
    const startedAt = new Date().toISOString();
    const args = [path.join(rootDir, 'scripts', 'tep-sync-orders.js')];
    appendCliArg(args, 'from', searchParams.get('from'));
    appendCliArg(args, 'to', searchParams.get('to'));
    appendCliArg(args, 'page-size', searchParams.get('pageSize'));
    appendCliArg(args, 'max-pages', searchParams.get('maxPages'));
    if (searchParams.get('dryRun') === '1' || searchParams.get('dry-run') === '1') {
      args.push('--dry-run');
    }
    if (searchParams.get('probe') === '1') {
      args.push('--probe');
    }

    const child = spawn(process.execPath, args, {
      cwd: rootDir,
      env: process.env,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      // Exit 0 with status=BLOCKED is expected until partner token is issued.
      let stats = null;
      try {
        stats = parseLastJsonObject(stdout);
      } catch {
        stats = null;
      }
      if (code !== 0) {
        const error = new Error(stderr || stdout || `Teplohod orders sync failed with exit code ${code}`);
        error.statusCode = 500;
        error.stats = stats;
        reject(error);
        return;
      }
      resolve({
        ok: true,
        blocked: stats?.status === 'BLOCKED',
        stats,
        output: stdout.trim(),
        startedAt,
        finishedAt: new Date().toISOString(),
      });
    });
  });
}

function runTicketscloudOrdersSync(searchParams = new URLSearchParams()) {
  return new Promise((resolve, reject) => {
    const startedAt = new Date().toISOString();
    const args = [path.join(rootDir, 'scripts', 'tc-sync-orders.js')];
    appendCliArg(args, 'from', searchParams.get('from'));
    appendCliArg(args, 'to', searchParams.get('to'));
    appendCliArg(args, 'status', searchParams.get('status'));
    appendCliArg(args, 'events', searchParams.get('events'));
    appendCliArg(args, 'page-size', searchParams.get('pageSize'));
    appendCliArg(args, 'max-pages', searchParams.get('maxPages'));
    appendCliArg(args, 'only-with-customer', searchParams.get('onlyWithCustomer'));

    const child = spawn(process.execPath, args, {
      cwd: rootDir,
      env: process.env,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        const error = new Error(stderr || stdout || `Ticketscloud orders sync failed with exit code ${code}`);
        error.statusCode = 500;
        reject(error);
        return;
      }

      let stats = null;
      try {
        const match = stdout.match(/\{[\s\S]*\}\s*$/);
        stats = match ? JSON.parse(match[0]) : null;
      } catch {
        stats = null;
      }

      resolve({
        ok: true,
        source: 'TICKETSCLOUD',
        mode: 'orders',
        startedAt,
        finishedAt: new Date().toISOString(),
        stats,
        output: stdout.trim(),
      });
    });
  });
}

function parseLastJsonObject(text) {
  const source = String(text || '').trim();
  if (!source) return null;
  for (let index = source.lastIndexOf('{'); index >= 0; index = source.lastIndexOf('{', index - 1)) {
    try {
      return JSON.parse(source.slice(index));
    } catch {
      // Keep scanning earlier braces in stdout; progress logs may contain text before JSON.
    }
  }
  return null;
}

async function readJsonFileIfExists(relativePath) {
  try {
    return JSON.parse(await readFile(path.join(rootDir, relativePath), 'utf8'));
  } catch {
    return null;
  }
}

function appendCliArg(args, key, value) {
  if (value == null || value === '') return;
  args.push(`--${key}=${value}`);
}

function isProtectedPath(pathname) {
  return (
    pathname === '/api/db/stats' ||
    pathname === '/api/db/events' ||
    pathname.startsWith('/api/admin') ||
    pathname.startsWith('/api/v1/tc') ||
    pathname.startsWith('/api/v1/tep')
  );
}

function isAdminAuthConfigured() {
  return Boolean(adminAuth.email && (adminAuth.password || adminAuth.passwordHash));
}

function isAdminAuthRequired() {
  return process.env.NODE_ENV === 'production' || process.env.DAIBILET_REQUIRE_ADMIN_AUTH === '1';
}

function isAuthorizedAdminRequest(request) {
  if (!isAdminAuthConfigured()) return !isAdminAuthRequired();

  const header = String(request.headers.authorization || '');
  if (!header.startsWith('Basic ')) return false;

  let decoded = '';
  try {
    decoded = Buffer.from(header.slice('Basic '.length), 'base64').toString('utf8');
  } catch {
    return false;
  }

  const separatorIndex = decoded.indexOf(':');
  if (separatorIndex <= 0) return false;

  const email = decoded.slice(0, separatorIndex);
  const password = decoded.slice(separatorIndex + 1);
  if (!safeEqualString(email, adminAuth.email)) return false;

  if (adminAuth.passwordHash) {
    const actualHash = createHash('sha256').update(password).digest('hex');
    return safeEqualString(actualHash, normalizeSha256Hash(adminAuth.passwordHash));
  }

  return safeEqualString(password, adminAuth.password);
}

function normalizeSha256Hash(value) {
  return String(value || '').trim().replace(/^sha256:/i, '').toLowerCase();
}

function safeEqualString(actual, expected) {
  const actualDigest = createHash('sha256').update(String(actual)).digest();
  const expectedDigest = createHash('sha256').update(String(expected)).digest();
  return timingSafeEqual(actualDigest, expectedDigest);
}

function sendAuthRequired(response) {
  const cors = buildCorsHeaders(activeCorsRequest, { credentials: routeNeedsCredentials(activeCorsRequest) });
  response.writeHead(401, {
    ...cors,
    'www-authenticate': `Basic realm="${adminAuth.realm}", charset="UTF-8"`,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify({ error: 'admin_auth_required' }));
}

function sendJson(response, payload, statusCode = 200, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  const cors = buildCorsHeaders(activeCorsRequest, { credentials: routeNeedsCredentials(activeCorsRequest) });
  response.writeHead(statusCode, {
    ...cors,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  response.end(body);
}

function sendPublicJson(response, payload, statusCode = 200, extraHeaders = {}) {
  sendJson(response, payload, statusCode, {
    'cache-control': PUBLIC_HTTP_CACHE_CONTROL,
    ...extraHeaders,
  });
}

function sendEmpty(response, statusCode) {
  const cors = buildCorsHeaders(activeCorsRequest, { credentials: routeNeedsCredentials(activeCorsRequest) });
  response.writeHead(statusCode, cors);
  response.end();
}
