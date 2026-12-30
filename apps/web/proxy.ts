import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { parseStaffEditorialOrigin } from '@daibilet/contracts/admin-access';

import {
  isAdminUiPath,
  isAuthorizedAdminBasicAuth,
  readAdminBasicAuthConfig,
} from '@/lib/admin-basic-auth';
import { isAdminHost, rewriteAdminHostPathname } from '@/lib/admin-host';
import { cyrillicCityRedirectPath, cyrillicEventRedirectPath } from '@/lib/event-slug-redirect';
import {
  EVENTS_CATALOG_CANONICAL_HINT_HEADER,
  EVENTS_CATALOG_PATH,
  EVENTS_CATALOG_ROBOTS_HINT_HEADER,
  absoluteEventsCatalogCanonical,
  evaluateEventsCatalogIndexing,
} from '@/lib/events-catalog-indexing';
import { resolveLegacyLandingRedirect } from '@/lib/landing-routes';
import { resolvePodborkiCityQueryRedirect } from '@/lib/podborki-city-seo';
import { resolveCityFirstRedirectPath } from '@/lib/city-first-route-slugs';
import { isCityFirstUrlMode } from '@/lib/routes';
import { lookupEventRedirect } from '@/server/event-redirect-index';
import { canonicalizeRegionChildCitySearch } from '../backend/src/search-geo-match.ts';

function unauthorizedAdminResponse(realm: string) {
  return new NextResponse('Authentication required', {
    status: 401,
    headers: {
      'WWW-Authenticate': `Basic realm="${realm}", charset="UTF-8"`,
      'Cache-Control': 'no-store',
    },
  });
}

async function enforceAdminAuth(request: NextRequest) {
  const config = readAdminBasicAuthConfig(process.env);
  const ok = await isAuthorizedAdminBasicAuth(request.headers.get('authorization'), config);
  if (!ok) return unauthorizedAdminResponse(config.realm);
  return null;
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Static / SEO assets must skip admin host rewrite and landing redirect work.
  if (
    pathname.startsWith('/_next/static') ||
    pathname.startsWith('/_next/image') ||
    pathname === '/favicon.ico' ||
    pathname === '/robots.txt' ||
    pathname === '/sitemap.xml' ||
    pathname.startsWith('/sitemaps/') ||
    pathname.startsWith('/images/') ||
    /\.(?:ico|png|jpe?g|gif|webp|svg|css|js|map|txt|xml|woff2?|ttf|eot)$/i.test(pathname)
  ) {
    return NextResponse.next();
  }

  const host = request.headers.get('host')?.toLowerCase() || '';
  const staff = parseStaffEditorialOrigin(process.env.DAIBILET_STAFF_EDITORIAL_ORIGIN);
  if (staff?.host === host) {
    const recoveryEnabled = Boolean(process.env.DAIBILET_OWNER_RECOVERY_USER_ID?.trim());
    const loginMfaPage = recoveryEnabled && pathname === '/admin/login/mfa';
    const recoveryPage = recoveryEnabled && (pathname === '/admin/forgot-password' || pathname === '/admin/reset-password');
    const enrollmentPage = recoveryEnabled && process.env.DAIBILET_OWNER_MFA_ENROLLMENT_ENABLED === '1' &&
      pathname === '/admin/security/mfa';
    const allowed = pathname === '/admin/login' || pathname === '/admin/rewrite-queue' || pathname === '/admin/rewrite-publish' ||
      loginMfaPage || recoveryPage || enrollmentPage || (recoveryEnabled && pathname === '/admin/owner-account');
    if (!allowed || request.nextUrl.protocol !== 'https:') {
      return new NextResponse('Access denied', { status: 403, headers: { 'Cache-Control': 'no-store' } });
    }
    if (pathname !== '/admin/login' && !loginMfaPage && !recoveryPage && !enrollmentPage && !request.cookies.has('daibilet_admin_session')) {
      const target = new URL('/admin/login', staff);
      target.searchParams.set('returnUrl', pathname);
      const response = NextResponse.redirect(target, 303);
      response.headers.set('Cache-Control', 'no-store');
      return response;
    }
    const response = NextResponse.next();
    response.headers.set('Cache-Control', 'no-store');
    if (recoveryPage || enrollmentPage) response.headers.set('Referrer-Policy', 'same-origin');
    return response;
  }
  if (host === 'www.daibilet.ru' || host.startsWith('www.daibilet.ru:')) {
    const url = request.nextUrl.clone();
    url.host = 'daibilet.ru';
    url.protocol = 'https:';
    url.port = '';
    return NextResponse.redirect(url, 301);
  }

  // F4.1c: admin.daibilet.ru → rewrite SPA paths onto /admin/*
  if (isAdminHost(host)) {
    if (pathname.startsWith('/_next') || pathname.startsWith('/api')) {
      return NextResponse.next();
    }

    // F4.6: /legacy retired → rewrite to Next admin dashboard
    if (pathname === '/legacy' || pathname.startsWith('/legacy/')) {
      const denied = await enforceAdminAuth(request);
      if (denied) return denied;
      const url = request.nextUrl.clone();
      url.pathname = '/admin';
      return NextResponse.redirect(url, 302);
    }

    const denied = await enforceAdminAuth(request);
    if (denied) return denied;

    const rewritten = rewriteAdminHostPathname(pathname);
    if (!rewritten) return NextResponse.next();

    const url = request.nextUrl.clone();
    url.pathname = rewritten;
    return NextResponse.rewrite(url);
  }

  if (isAdminUiPath(pathname)) {
    const denied = await enforceAdminAuth(request);
    if (denied) return denied;
    return NextResponse.next();
  }

  const eventSlugRedirect = redirectCyrillicEventSlug(request);
  if (eventSlugRedirect) return eventSlugRedirect;

  const eventMapRedirect = redirectEventRedirectMap(request);
  if (eventMapRedirect) return eventMapRedirect;

  const citySlugRedirect = redirectCyrillicCitySlug(request);
  if (citySlugRedirect) return citySlugRedirect;

  const cityFirstRedirect = redirectLegacyCityFirstPath(request);
  if (cityFirstRedirect) return cityFirstRedirect;

  const cityQueryRedirect = redirectBrokenRegionChildCityQuery(request);
  if (cityQueryRedirect) return cityQueryRedirect;

  const podborkiCityRedirect = redirectPodborkiCityQueryToMarker(request);
  if (podborkiCityRedirect) return podborkiCityRedirect;

  const eventsCatalogResponse = handleEventsCatalogIndexing(request, host);
  if (eventsCatalogResponse) return eventsCatalogResponse;

  const redirectTarget = resolveLegacyLandingRedirect(pathname);
  if (!redirectTarget) return NextResponse.next();

  const url = request.nextUrl.clone();
  url.pathname = redirectTarget.replace(/\/+$/, '') || '/';
  return NextResponse.redirect(url, 301);
}

function handleEventsCatalogIndexing(
  request: NextRequest,
  host: string,
): NextResponse | null {
  if (request.nextUrl.pathname !== EVENTS_CATALOG_PATH) return null;
  // Only the canonical production host consumes these private response hints.
  // Staging already has a blanket noindex policy and localhost has no nginx map.
  if (host.split(':')[0] !== 'daibilet.ru') return NextResponse.next();

  const decision = evaluateEventsCatalogIndexing(request.nextUrl);
  if (decision.redirectPath) {
    const url = request.nextUrl.clone();
    url.pathname = decision.redirectPath;
    url.search = '';
    return NextResponse.redirect(url, 301);
  }

  const siteUrl =
    process.env.DAIBILET_SITE_URL ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    'https://daibilet.ru';
  const response = NextResponse.next();
  response.headers.set(
    EVENTS_CATALOG_CANONICAL_HINT_HEADER,
    absoluteEventsCatalogCanonical(decision.canonicalPath, siteUrl),
  );
  if (decision.robots) {
    response.headers.set(EVENTS_CATALOG_ROBOTS_HINT_HEADER, decision.robots);
  }
  return response;
}

function redirectCyrillicEventSlug(request: NextRequest): NextResponse | null {
  const targetPath = cyrillicEventRedirectPath(request.nextUrl.pathname);
  if (!targetPath) return null;
  const url = request.nextUrl.clone();
  url.pathname = targetPath;
  return NextResponse.redirect(url, 308);
}

/**
 * Slot/legacy/Tc-code event URL → canonical (301) or permanent-removal (410),
 * driven by the generated redirect map (`data/redirects/event-pdp-redirects.json`).
 * Runs before the event page renders so a dead URL never reaches SSR.
 */
function redirectEventRedirectMap(request: NextRequest): NextResponse | null {
  const pathname = request.nextUrl.pathname;
  if (!pathname.startsWith('/events/')) return null;
  const entry = lookupEventRedirect(pathname);
  if (!entry) return null;

  if (entry.status === 301 && entry.targetPath) {
    const url = request.nextUrl.clone();
    url.pathname = entry.targetPath;
    url.search = '';
    url.hash = '';
    return NextResponse.redirect(url, 301);
  }
  if (entry.status === 410) {
    return new NextResponse('Gone', {
      status: 410,
      headers: { 'Cache-Control': 'public, max-age=86400' },
    });
  }
  return null;
}

function redirectCyrillicCitySlug(request: NextRequest): NextResponse | null {
  const targetPath = cyrillicCityRedirectPath(request.nextUrl.pathname);
  if (!targetPath) return null;
  const url = request.nextUrl.clone();
  url.pathname = targetPath;
  return NextResponse.redirect(url, 308);
}

/**
 * City-first rollout redirects only city PDPs already present in the reviewed
 * route allowlist. Other `/cities/*` and `/places/c/*` URLs remain on the old
 * implementation until their destination pages are ready.
 */
function redirectLegacyCityFirstPath(request: NextRequest): NextResponse | null {
  const targetPath = resolveCityFirstRedirectPath(request.nextUrl.pathname, isCityFirstUrlMode());
  if (!targetPath) return null;
  const url = request.nextUrl.clone();
  url.pathname = targetPath;
  return NextResponse.redirect(url, 308);
}

/** Soft `/podborki?city=` → canonical city-scoped route for meta-pilot cities. */
function redirectPodborkiCityQueryToMarker(request: NextRequest): NextResponse | null {
  const { pathname } = request.nextUrl;
  if (pathname.replace(/\/+$/, '') !== '/podborki') return null;
  const rawCity = request.nextUrl.searchParams.get('city');
  const targetPath = resolvePodborkiCityQueryRedirect(rawCity);
  if (!targetPath) return null;
  const url = request.nextUrl.clone();
  url.pathname = targetPath;
  // Drop city= after consolidation; keep other query keys (landing, utm, …).
  url.searchParams.delete('city');
  return NextResponse.redirect(url, 301);
}

function redirectBrokenRegionChildCityQuery(request: NextRequest): NextResponse | null {
  const { pathname } = request.nextUrl;
  if (!pathname.startsWith('/cities/')) return null;
  const next = canonicalizeRegionChildCitySearch(request.nextUrl.searchParams);
  if (!next) return null;
  const url = request.nextUrl.clone();
  url.search = next.toString() ? `?${next.toString()}` : '';
  return NextResponse.redirect(url, 302);
}

// Static matcher only — Next rejects spread/dynamic arrays in config.matcher.
export const config = {
  matcher: [
    '/',
    '/admin',
    '/admin/:path*',
    '/api/admin/:path*',
    '/events',
    '/events/:path*',
    '/landings',
    '/landings/:path*',
    '/articles',
    '/articles/:path*',
    '/sources',
    '/sources/:path*',
    '/settings',
    '/settings/:path*',
    '/orders',
    '/orders/:path*',
    '/buyers',
    '/buyers/:path*',
    '/venues',
    '/venues/:path*',
    '/places/:path*',
    '/cities',
    '/cities/:path*',
    '/:city',
    '/podborki',
    '/sync-health',
    '/sync-health/:path*',
    '/reviews',
    '/reviews/:path*',
    '/change-requests',
    '/change-requests/:path*',
    '/legacy',
    '/legacy/:path*',
    '/:city/:category',
    '/river-cruises',
    '/river-cruises/:city',
    '/bus-tours',
    '/bus-tours/:city',
    '/river-party',
    '/river-party/:city',
    '/standup',
    '/standup/:city',
    '/family-kids',
    '/family-kids/:city',
    '/concerts-genre',
    '/concerts-genre/:city',
    '/active-sport',
    '/active-sport/:city',
    '/new-year',
    '/new-year/:city',
    '/salute-9-may',
    '/salute-9-may/:city',
  ],
};
