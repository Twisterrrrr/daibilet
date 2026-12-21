import '@/lib/env';
import { loadCanonicalPlacesMap, selectPlacesSitemapIndex } from '@/lib/canonical-places-sitemap';
import {
  SITEMAP_RESPONSE_HEADERS,
  renderSitemapIndexXml,
  getSiteUrl,
} from '@/lib/sitemap-data';

export const dynamic = 'force-dynamic';
export const revalidate = 3600;

export async function GET() {
  const origin = getSiteUrl();
  const ready = await loadCanonicalPlacesMap(origin);
  return new Response(selectPlacesSitemapIndex(renderSitemapIndexXml(), origin, Boolean(ready)), {
    headers: ready ? { ...SITEMAP_RESPONSE_HEADERS,
      'Cache-Control': 'public, s-maxage=' + Math.min(300, ready.remaining) + ', must-revalidate',
    } : SITEMAP_RESPONSE_HEADERS,
  });
}
