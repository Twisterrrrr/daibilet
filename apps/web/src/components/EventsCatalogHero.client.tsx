'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';

import {
  CatalogActiveFilters,
  catalogActiveDateHeadingLabel,
} from '@/components/CatalogActiveFilters';
import { SearchAutocomplete } from '@/components/search/SearchAutocomplete.client';
import { useSelectedCityOptional } from '@/components/SelectedCityProvider.client';
import { isCatalogPageSize } from '@daibilet/contracts/catalog';
import {
  buildCatalogHref,
  catalogFiltersFromQuery,
  type CatalogFilterValues,
  type CatalogSort,
} from '@/lib/catalog-url';
import { buildEventsCatalogHeading } from '@/lib/events-catalog-heading';
import { fontUnbounded } from '@/lib/fonts';

function parseOptionalInt(raw: string | null): number | undefined {
  if (raw == null || raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Catalog header: H1/subtitle + removable active-filter chips.
 * Date rail lives in catalog-main (same width as the card grid).
 */
export function EventsCatalogHero({
  cityNameOverride,
  basePath = '/events',
}: { cityNameOverride?: string; basePath?: string }) {
  const searchParams = useSearchParams();
  const selectedCity = useSelectedCityOptional();

  const filterValues = useMemo(() => {
    const limitRaw = parseOptionalInt(searchParams.get('limit'));
    return catalogFiltersFromQuery({
      q: searchParams.get('q') || undefined,
      city: searchParams.get('city') || undefined,
      product: searchParams.get('product') === 'events' || searchParams.get('product') === 'admissions'
        ? searchParams.get('product') as 'events' | 'admissions'
        : undefined,
      category: searchParams.get('category') || undefined,
      landing: searchParams.get('landing') || undefined,
      excludeLanding: searchParams.get('excludeLanding') || undefined,
      date: searchParams.get('date') || undefined,
      from: searchParams.get('from') || undefined,
      to: searchParams.get('to') || undefined,
      sort: (searchParams.get('sort') as CatalogSort) || undefined,
      limit: limitRaw != null && isCatalogPageSize(limitRaw) ? limitRaw : undefined,
      minPrice: parseOptionalInt(searchParams.get('minPrice')),
      maxPrice: parseOptionalInt(searchParams.get('maxPrice')),
      ageMax: parseOptionalInt(searchParams.get('ageMax')),
    });
  }, [searchParams]);

  const cityReady = selectedCity?.cityReady ?? true;
  const citySlug = filterValues.city || (
    selectedCity?.cityValue && selectedCity.cityValue !== 'all' ? selectedCity.cityValue : undefined
  );
  const cityName = cityNameOverride || (
    cityReady && (filterValues.city || (selectedCity && selectedCity.cityValue !== 'all'))
      ? selectedCity?.selectedDestination?.name ||
        (selectedCity?.cityLabel !== 'Все города' ? selectedCity?.cityLabel : null) ||
        filterValues.city ||
        null
      : null);

  const dateLabel = useMemo(() => catalogActiveDateHeadingLabel(filterValues), [filterValues]);

  const { title, subtitle, filtered } = useMemo(
    () =>
      buildEventsCatalogHeading({
        q: filterValues.q,
        category: filterValues.category,
        cityName,
        dateLabel,
      }),
    [filterValues.q, filterValues.category, cityName, dateLabel],
  );
  // Keep the Russian preposition with the first word of the city when the
  // mobile heading wraps, instead of leaving «в» stranded at line end.
  const mobileSafeTitle = title.replace(/\sв\s+/iu, ' в\u00a0');
  const chipValues = useMemo((): CatalogFilterValues => {
    // Prefer resolved city name slug from URL/header so "Сбросить" keeps city context.
    const city =
      filterValues.city ||
      (!cityNameOverride && selectedCity?.cityValue && selectedCity.cityValue !== 'all'
        ? selectedCity.cityValue
        : undefined);
    return { ...filterValues, city };
  }, [cityNameOverride, filterValues, selectedCity?.cityValue]);

  return (
    <div className={fontUnbounded.variable}>
      <div className="border-b border-slate-100 bg-white max-sm:border-0 max-sm:bg-transparent">
        <div className="container-page pb-3 pt-3 sm:pb-5 sm:pt-5">
          <Link
            href={citySlug ? `/afisha?${new URLSearchParams({ city: citySlug })}` : '/afisha'}
            className="mb-2 inline-flex items-center gap-1 rounded-md py-1 text-xs font-medium text-slate-500 transition hover:text-slate-900"
          >
            <span aria-hidden="true">←</span> К афише
          </Link>
          <h1 className={`${fontUnbounded.className} text-[clamp(1.35rem,3vw,1.9rem)] font-bold leading-tight tracking-[-0.03em] text-graphite`}>
              {mobileSafeTitle}
          </h1>
          <div className="events-catalog-search-row mt-2.5 max-w-[37.5rem]">
            <SearchAutocomplete
              context="events"
              className="events-catalog-search"
              inputClassName="h-10 min-w-0 flex-1 bg-transparent text-sm text-graphite outline-none placeholder:text-graphite-muted"
              placeholder="Событие, площадка, метро или город"
              initialQuery={filterValues.q || ''}
              cityFilter={citySlug}
              catalogFilters={{ ...filterValues, city: citySlug }}
              catalogPath={basePath}
              catalogHref={(values) => buildCatalogHref(values, {
                pathname: basePath,
                omitCity: Boolean(cityNameOverride),
              })}
            />
          </div>
          {!filtered && subtitle ? <p className="sr-only">{subtitle}</p> : null}
          <CatalogActiveFilters
            values={chipValues}
            buildHref={(values) => buildCatalogHref(values, {
              pathname: basePath,
              omitCity: Boolean(cityNameOverride),
            })}
            className={filtered ? 'mt-2.5' : 'mt-3'}
          />
        </div>
      </div>
    </div>
  );
}
