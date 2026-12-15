import { NextRequest, NextResponse } from 'next/server';
import { citySlug } from '@/lib/routes';
import { findCityPlacesDestination } from '@/server/city-places-destination';
import { buildPodborkiCityCanonicalPath, resolvePodborkiCityMetaPilot } from '@/lib/podborki-city-seo';

export async function GET(request: NextRequest, ctx: { params: Promise<{ city: string }> }) {
  const { city } = await ctx.params;
  const url = request.nextUrl.clone();
  const pilot = resolvePodborkiCityMetaPilot(city);
  if (pilot) {
    url.pathname = buildPodborkiCityCanonicalPath(pilot.citySlug);
    return NextResponse.redirect(url, 308);
  }

  const knownCity = await findCityPlacesDestination(city);
  if (!knownCity) return new NextResponse(null, { status: 404 });
  url.pathname = '/podborki';
  url.searchParams.set('city', citySlug(knownCity));
  return NextResponse.redirect(url, 308);
}
