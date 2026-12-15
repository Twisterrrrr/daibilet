import { NextRequest, NextResponse } from 'next/server';
import { cityPlacesCatalogHref } from '@/lib/catalog-url';
import { cityPlacesRedirectLocation } from '@/lib/city-first-route-slugs';
import { citySlug } from '@/lib/routes';
import { findCityPlacesDestination } from '@/server/city-places-destination';

export async function GET(request: NextRequest, ctx: { params: Promise<{ city: string }> }) {
  const { city } = await ctx.params;
  const destination = await findCityPlacesDestination(city);
  if (!destination) return new NextResponse(null, { status: 404 });
  const url = cityPlacesRedirectLocation(
    cityPlacesCatalogHref(citySlug(destination)), request.nextUrl.search,
  );
  return NextResponse.redirect(url, 308);
}
