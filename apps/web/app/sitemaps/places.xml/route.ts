import { canonicalPlacesMapResponse } from '@/lib/canonical-places-sitemap';
import { getSiteUrl } from '@/lib/sitemap-data';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export async function GET() {
  return canonicalPlacesMapResponse(getSiteUrl());
}
