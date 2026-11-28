import { CITY_INFO } from '@/lib/cityInfo';
import { resolveLandingCityName } from '@/lib/landing-city';
import { canonicalCitySlug } from '@/lib/routes';
import type { HeaderSearchItem } from '@/lib/header-search-results';

let routeIndex: HeaderSearchItem[] | null = null;

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-z0-9а-я]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function routeCitySlug(value: string): string {
  const slug = canonicalCitySlug(value);
  if (slug === 'sankt-peterburg' || slug === 'peterburg' || slug === 'spb') return 'saint-petersburg';
  return slug;
}

function getRouteIndex(): HeaderSearchItem[] {
  if (routeIndex) return routeIndex;

  routeIndex = Object.entries(CITY_INFO).flatMap(([rawCitySlug, cityInfo]) => {
    const citySlug = routeCitySlug(rawCitySlug);
    return (cityInfo.dayRoutePresets || []).map((preset) => ({
      type: 'route' as const,
      label: preset.title,
      sublabel: `Готовый маршрут · ${resolveLandingCityName(citySlug) || 'город'} · Мой день`,
      href: `/my-day?${new URLSearchParams({ route: preset.id, city: citySlug }).toString()}`,
      imageUrl: preset.coverImageUrl || null,
    }));
  });

  routeIndex = Array.from(new Map(routeIndex.map((item) => [item.href, item])).values());

  return routeIndex;
}

/** Curated My Day presets are a small, static search index, independent of Events. */
export function searchReadyRoutes(query: string, city?: string | null): HeaderSearchItem[] {
  const normalizedQuery = normalize(query);
  if (normalizedQuery.length < 2) return [];

  const cityFilter = city ? routeCitySlug(city) : null;
  const terms = normalizedQuery.split(' ').filter((term) => term.length > 1);
  return getRouteIndex()
    .filter((item) => {
      const itemCity = new URL(item.href, 'https://daibilet.ru').searchParams.get('city');
      if (cityFilter && itemCity !== cityFilter) return false;
      const text = normalize(`${item.label} ${item.sublabel || ''} маршрут`);
      return text.includes(normalizedQuery) || terms.some((term) => text.includes(term));
    })
    .sort((a, b) => {
      const aTitle = normalize(a.label);
      const bTitle = normalize(b.label);
      return Number(bTitle.startsWith(normalizedQuery)) - Number(aTitle.startsWith(normalizedQuery));
    });
}
