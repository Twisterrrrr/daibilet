import type { Metadata } from 'next';

import { EventsV2Afisha } from '@/components/EventsV2Afisha';
import { SiteLayout } from '@/components/SiteLayout';
import { mergeBlogCards, type BlogCardDto } from '@/lib/blog-utils';
import { loadCityHubData } from '@/lib/city-hub-lazy';
import { matchDestination } from '@/lib/selected-city';
import { getHomeArticles, getHomeCatalog, getHomeCatalogForCity, getHomeDestinations, getHomeLandings } from '@/server/cached-home-data';
import type { PublicCatalogDto, PublicDestinationDto } from '@daibilet/contracts/public';
import '@/lib/env';
import '@/styles/v2-events.css';

export const metadata: Metadata = {
  title: 'Афиша: выбор редакции и события городов',
  description: 'Редакционная афиша Дайбилет: тематические события, категории, подборки, городские рекомендации и маршруты.',
  alternates: { canonical: '/afisha' },
};

const EMPTY: PublicCatalogDto = {
  items: [],
  total: 0,
  limit: 40,
  offset: 0,
  hasMore: false,
  facets: { cities: [], categories: [], subcategories: [], landings: [], priceSteps: [] },
};

function moscowDateIso(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Europe/Moscow',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function AfishaPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const requestedCity = Array.isArray(params.city) ? params.city[0] : params.city;
  const viewParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) value.forEach((entry) => viewParams.append(key, entry));
    else if (value != null) viewParams.set(key, value);
  }
  const destinationsPayload = await getHomeDestinations().catch(() => ({ destinations: [] as PublicDestinationDto[] }));
  const selectedCity = matchDestination(destinationsPayload.destinations, requestedCity);
  const citySlug = selectedCity?.slug || selectedCity?.sourceSlug || null;

  const [catalogResult, cityGuide, landingsResult, articlesResult] = await Promise.all([
    (citySlug ? getHomeCatalogForCity(citySlug) : getHomeCatalog())
      .then((data) => ({ data, unavailable: false as const }))
      .catch(() => ({ data: EMPTY, unavailable: true as const })),
    citySlug ? loadCityHubData(citySlug).catch(() => null) : Promise.resolve(null),
    getHomeLandings().catch(() => null),
    getHomeArticles().catch(() => null),
  ]);

  const articles = mergeBlogCards((articlesResult?.articles as BlogCardDto[] | null) ?? null);
  const routes = (cityGuide?.dayRoutePresets ?? []).map(({ id, title }) => ({ id, title }));

  return (
    <SiteLayout>
      <EventsV2Afisha
        catalog={catalogResult.data}
        landings={landingsResult?.items ?? []}
        articles={articles}
        destinations={destinationsPayload.destinations}
        citySlug={citySlug}
        cityName={selectedCity?.name ?? null}
        currentQuery={viewParams.toString()}
        routes={routes}
        catalogUnavailable={catalogResult.unavailable}
        todayIso={moscowDateIso()}
      />
    </SiteLayout>
  );
}
