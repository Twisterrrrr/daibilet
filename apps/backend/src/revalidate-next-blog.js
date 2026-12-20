/**
 * POST to Next internal revalidate for arbitrary tags/paths.
 * Optional `slug` → Next adds `event-page:{slug}` tag + `/events/{slug}` path.
 */
export async function revalidateNextPaths({ tags = [], paths = [], slug, reason = 'manual', skipIndexNow = false } = {}) {
  const secret = process.env.DAIBILET_NEXT_REVALIDATE_SECRET?.trim();
  const base = (process.env.DAIBILET_WEB_REVALIDATE_URL || 'http://127.0.0.1:3001').replace(/\/$/, '');

  if (!secret) {
    console.warn('[revalidate-next] DAIBILET_NEXT_REVALIDATE_SECRET missing - skip');
    return { ok: false, skipped: true, reason: 'missing_secret' };
  }

  const body = { tags, paths, skipIndexNow };
  const eventSlug = String(slug || '').trim();
  if (eventSlug) body.slug = eventSlug;

  const response = await fetch(`${base}/api/internal/revalidate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${secret}`,
    },
    body: JSON.stringify(body),
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.warn(`[revalidate-next] HTTP ${response.status} (${reason}):`, payload);
    return { ok: false, status: response.status, payload, reason };
  }

  console.log(`[revalidate-next] OK (${reason}):`, payload);
  return { ok: true, payload, reason };
}

/**
 * Invalidate a single public event page (DTO + ISR HTML).
 * Prefer this after admin override / price-sensitive updates.
 */
export async function revalidateNextEventPage({ slug, reason = 'event update' } = {}) {
  const eventSlug = String(slug || '').trim();
  const tags = ['event-page', 'catalog-page'];
  const paths = ['/events'];
  if (eventSlug) {
    tags.push(`event-page:${eventSlug}`);
    paths.push(`/events/${encodeURIComponent(eventSlug)}`);
  }
  return revalidateNextPaths({ tags, paths, slug: eventSlug || undefined, reason });
}

const MAX_PUBLISHED_EVENT_REVALIDATE_PATHS = 40;
const PUBLIC_EVENT_ALIAS_KINDS = new Set(['CURRENT', 'HISTORICAL']);

function normalizePublicEventRevalidatePath(raw) {
  if (typeof raw !== 'string') return null;
  const match = /^\/events\/([^/?#]+)$/.exec(raw.trim());
  if (!match) return null;
  try {
    const slug = decodeURIComponent(match[1]);
    if (!/^[\p{L}\p{N}\p{M}_.~-]+$/u.test(slug) || slug.includes('..') || slug === '.') return null;
    const path = '/events/' + encodeURIComponent(slug);
    return path.length <= 500 ? path : null;
  } catch {
    return null;
  }
}

/** Only invalidate routes that belong to the newly published EventPage. */
export function collectPublishedEventPageRevalidatePaths({ slug, canonicalPath, routes } = {}) {
  const paths = new Set();
  const add = (value) => {
    const path = normalizePublicEventRevalidatePath(value);
    if (path) paths.add(path);
  };
  if (typeof slug === 'string') add('/events/' + encodeURIComponent(slug.trim()));
  add(canonicalPath);
  for (const route of Array.isArray(routes) ? routes : []) {
    if (PUBLIC_EVENT_ALIAS_KINDS.has(route?.kind)) add(route.path);
  }
  return {
    paths: [...paths].slice(0, MAX_PUBLISHED_EVENT_REVALIDATE_PATHS),
    omitted: Math.max(0, paths.size - MAX_PUBLISHED_EVENT_REVALIDATE_PATHS),
  };
}

export async function revalidatePublishedEventPage(page, reason = 'event page published') {
  const { paths, omitted } = collectPublishedEventPageRevalidatePaths(page);
  if (omitted) console.warn('[revalidate-next] EventPage alias cap exceeded:', { omitted, reason });
  if (!paths.length) return { ok: false, skipped: true, reason: 'missing_public_event_paths' };
  // Keep catalog refresh, but do not globally drop other EventPage routes or notify aliases to IndexNow.
  const tags = ['catalog-page', ...paths.map((path) => 'event-page:' + decodeURIComponent(path.slice('/events/'.length)))];
  return revalidateNextPaths({ paths: ['/events', ...paths], tags, reason, skipIndexNow: true });
}

/** Revalidate changed published EventPages and notify IndexNow only for indexable ones. */
export async function revalidateEventPageIndexabilityChanges(changes = [], reason = 'eventpage-indexability') {
  const results = [];
  for (const isIndexable of [true, false]) {
    const pages = (changes || []).filter((page) => page?.isIndexable === isIndexable && page?.slug);
    for (let offset = 0; offset < pages.length; offset += 40) {
      const batch = pages.slice(offset, offset + 40);
      results.push(await revalidateNextPaths({
        tags: ['event-page', 'catalog-page', ...batch.map((page) => `event-page:${page.slug}`)],
        paths: ['/events', ...batch.map((page) => `/events/${encodeURIComponent(page.slug)}`)],
        skipIndexNow: !isIndexable,
        reason: `${reason}:${isIndexable ? 'index' : 'noindex'}`,
      }));
    }
  }
  const failed = results.some((result) => result?.ok === false && !result.skipped);
  return { ok: !failed, batches: results.length, results };
}

/**
 * Bust long-TTL destinations Data Cache (SiteLayout /cities) after admin city edits.
 * Tags match `getCachedDestinations` (`destinations` + `public-surfaces`).
 */
export async function revalidateNextDestinations({ reason = 'city update' } = {}) {
  return revalidateNextPaths({
    tags: ['destinations', 'public-surfaces', 'home-page'],
    paths: ['/', '/cities'],
    reason,
  });
}

export async function revalidateNextBlogArticle({
  slug,
  previousSlug,
  citySlug,
  reason = 'article update',
} = {}) {
  const paths = new Set(['/blog']);
  if (slug) paths.add(`/blog/${slug}`);
  if (previousSlug && previousSlug !== slug) paths.add(`/blog/${previousSlug}`);

  const city = String(citySlug || '').trim().toLowerCase();
  if (city === 'saint-petersburg' || city === 'sankt-peterburg') {
    paths.add('/cities/sankt-peterburg');
    paths.add('/cities/saint-petersburg');
  } else if (city === 'moscow' || city === 'moskva') {
    paths.add('/cities/moscow');
    paths.add('/cities/moskva');
  } else if (city === 'kazan') {
    paths.add('/cities/kazan');
  } else if (city) {
    paths.add(`/cities/${city}`);
  }

  return revalidateNextPaths({
    tags: ['articles', 'blog-page'],
    paths: [...paths],
    reason,
  });
}
