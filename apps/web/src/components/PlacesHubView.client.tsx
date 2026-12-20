'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { Grid3X3, List, SlidersHorizontal } from 'lucide-react';

import { CatalogPaginationLinks } from '@/components/CatalogPaginationLinks';
import { InstitutionList } from '@/components/InstitutionListRow.client';
import { LocationCard } from '@/components/LocationCard.client';
import { PlacesFiltersDialog } from '@/components/PlacesFiltersDialog.client';
import { PlacesSearch } from '@/components/PlacesSearch.client';
import { VenuesCatalogSkeleton } from '@/components/VenueCatalogSkeletons';
import { HeroLayout } from '@/components/HeroLayout';
import { useSelectedCityOptional } from '@/components/SelectedCityProvider.client';
import { placesSearchHref } from '@/lib/catalog-url';
import { pluralCities, pluralPlaces } from '@/lib/format';
import {
  buildPlacesDisplayHeading,
  buildPlacesListingCopy,
  resolvePlacesBrowserFamily,
} from '@/lib/places-seo';
import {
  catalogCityQueryValue,
  ensureCityInOptions,
  isAllCitiesQuery,
  persistSelectedCity,
  resolveSectionCityFilter,
} from '@/lib/selected-city';
import {
  applyVenueCatalogEventCounts,
  canReuseInitialVenueCatalogPage,
  fetchVenueCatalogEventCounts,
  fetchVenueCatalogPage,
  parseVenueCatalogPageParam,
  venueCatalogCacheKey,
  VENUE_CATALOG_PAGE_SIZE,
  type VenueCatalogFeedPage,
  type VenueCatalogSort,
} from '@/lib/venue-catalog-feed';
import {
  PLACES_HUB_CATEGORY_CHIPS,
  countCatalogFamilies,
  normalizeVenueKind,
  placesHubCategoryCount,
  resolvePlacesHubCategoryChip,
} from '@/lib/venue-meta';
import { venueHref } from '@/lib/routes';
import { isRegionLikeCityTitle, resolveVenuePlaceCity } from '@/lib/venue-place-city';

type ViewMode = 'cards' | 'list';

const PLACES_VIEW_MODE_KEY = 'daibilet:places-view-mode';

const SORT_OPTIONS: Array<[VenueCatalogSort, string]> = [
  ['events', 'По событиям'],
  ['mixed', 'Смешанно'],
  ['asc', 'А-Я'],
  ['desc', 'Я-А'],
];

type PlacesScope = 'all' | 'institutions' | 'locations' | 'events';

const FILTER_SCOPE_OPTIONS: Array<[PlacesScope, string]> = [
  ['all', 'Показывать все'],
  ['institutions', 'Только площадки'],
  ['locations', 'Только локации'],
  ['events', 'Площадки с событиями'],
];

function cityOptionsFromStats(cities: Record<string, number>): Array<[string, number]> {
  return [...Object.entries(cities)].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ru'));
}

/** Населённые пункты внутри региона (City.title = регион, slug = город). */
function settlementOptionsFromVenues(
  venues: VenueCatalogFeedPage['venues'],
): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const venue of venues) {
    if (!isRegionLikeCityTitle(venue.city)) continue;
    const label = resolveVenuePlaceCity(venue.city, venue.citySlug);
    if (!label || label === String(venue.city || '').trim()) continue;
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ru'));
}

function applyListPage(
  page: VenueCatalogFeedPage,
  setters: {
    setVenues: (v: VenueCatalogFeedPage['venues']) => void;
    setTotal: (n: number) => void;
    setStats: (s: VenueCatalogFeedPage['stats']) => void;
  },
) {
  setters.setVenues(page.venues);
  setters.setTotal(page.total);
  setters.setStats(page.stats);
}

function patchVenueEventCounts(
  prev: VenueCatalogFeedPage['venues'],
  counts: Record<string, number>,
  pageIds: Set<string>,
  stopCounts: Record<string, number> = {},
): VenueCatalogFeedPage['venues'] {
  if (!pageIds.size) return prev;
  return prev.map((venue) => {
    if (!pageIds.has(venue.id)) return venue;
    const stops = Number(stopCounts[venue.id] ?? venue.stopEventCount ?? 0) || 0;
    return {
      ...venue,
      events: counts[venue.id] ?? venue.events ?? 0,
      stopEventCount: stops > 0 ? stops : undefined,
      eventsPending: false,
    };
  });
}

function cityScopeKey(query: {
  family: string;
  city?: string;
  sort?: string;
  q?: string;
  limit?: number;
  hasEvents?: boolean;
  geoScope?: string;
}): string {
  return [
    query.family,
    query.city || 'all',
    query.sort || 'events',
    query.q || '',
    String(query.limit || ''),
    query.hasEvents ? 'events' : 'all',
    query.geoScope || '',
  ].join('|');
}

function searchParamsRecord(sp: URLSearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  sp.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

function parseHasEventsParam(raw: string | null): boolean {
  const value = String(raw || '').trim().toLowerCase();
  return value === '1' || value === 'true' || value === 'yes';
}

function parseSortParam(raw: string | null): VenueCatalogSort {
  const value = String(raw || '').trim().toLowerCase();
  if (value === 'asc' || value === 'desc' || value === 'mixed' || value === 'events') return value;
  return 'events';
}

function readStoredViewMode(): ViewMode {
  if (typeof window === 'undefined') return 'cards';
  try {
    const stored = localStorage.getItem(PLACES_VIEW_MODE_KEY);
    return stored === 'list' ? 'list' : 'cards';
  } catch {
    return 'cards';
  }
}

function venueMatchesPlacesChip(
  venueType: string | null | undefined,
  chip: ReturnType<typeof resolvePlacesHubCategoryChip>,
): boolean {
  if (!chip) return true;
  return chip.types.includes(normalizeVenueKind(venueType));
}

/**
 * Unified Places catalog chrome (same layout as `/venues` screenshot).
 * Cards keep `/venues/[slug]` and `/locations/[slug]`.
 */
export function PlacesHubView({
  initialPage,
  initialQueryKey = '',
  confirmedEmpty = false,
  fixedCity,
}: {
  initialPage: VenueCatalogFeedPage;
  initialQueryKey?: string;
  confirmedEmpty?: boolean;
  fixedCity?: { token: string; name: string };
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const selectedCity = useSelectedCityOptional();
  const [, startTransition] = useTransition();
  const [viewMode, setViewMode] = useState<ViewMode>('cards');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [venues, setVenues] = useState(initialPage.venues);
  const [total, setTotal] = useState(initialPage.total);
  const [stats, setStats] = useState(initialPage.stats);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const catalogRequestId = useRef(0);
  const cityBaseRef = useRef<{ key: string; page: VenueCatalogFeedPage } | null>(null);
  const pagingModeRef = useRef<'replace' | 'append'>('replace');
  const [loadingMore, setLoadingMore] = useState(false);

  const q = searchParams.get('q')?.trim() || '';
  const family = resolvePlacesBrowserFamily(pathname, searchParams.get('family'));
  const hasEvents = parseHasEventsParam(searchParams.get('hasEvents'));
  const sortMode = parseSortParam(searchParams.get('sort'));
  const scope: PlacesScope = hasEvents
    ? 'events'
    : family === 'institution'
      ? 'institutions'
      : family === 'location'
        ? 'locations'
        : 'all';
  const rawUrlCity = searchParams.get('city')?.trim() || '';
  const urlCityAll = isAllCitiesQuery(rawUrlCity);
  const urlCity = urlCityAll ? '' : rawUrlCity;
  const rawType = searchParams.get('type')?.trim() || '';
  const categoryChip = resolvePlacesHubCategoryChip(rawType);
  const typeFilter = categoryChip?.id || (rawType ? normalizeVenueKind(rawType) : 'all');
  const urlPage = parseVenueCatalogPageParam(searchParams.get('page'));
  const [listPage, setListPage] = useState(urlPage);
  const cityReady = selectedCity?.cityReady ?? true;
  const cityPending = !rawUrlCity && Boolean(selectedCity) && !cityReady;

  useEffect(() => {
    setListPage(urlPage);
  }, [urlPage]);

  useEffect(() => {
    const onPopState = () => {
      setListPage(parseVenueCatalogPageParam(new URLSearchParams(window.location.search).get('page')));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const cityOptions = useMemo(() => {
    const destCities = (selectedCity?.destinations || []).filter((item) => item.type === 'city');
    const counts = stats.cities || {};
    const fromDestinations = destCities.length
      ? destCities
          .map((item) => [item.name, counts[item.name] || 0] as [string, number])
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ru'))
      : cityOptionsFromStats(counts);
    const settlements = settlementOptionsFromVenues(venues);
    const headerLabel = String(selectedCity?.cityLabel || '').trim();
    const urlToken = String(urlCity || '').trim();
    const venuesInRegion =
      venues.length > 0 && venues.every((venue) => isRegionLikeCityTitle(venue.city));
    const regionScoped =
      isRegionLikeCityTitle(headerLabel) ||
      isRegionLikeCityTitle(urlToken) ||
      /bashkortostan|respublika-|область|край/i.test(urlToken) ||
      venuesInRegion;
    let options = fromDestinations;
    if (regionScoped && settlements.length > 0) {
      const regionTitle = isRegionLikeCityTitle(headerLabel)
        ? headerLabel
        : venuesInRegion
          ? String(venues[0]?.city || '').trim()
          : '';
      const stillOnRegion =
        isRegionLikeCityTitle(headerLabel) ||
        isRegionLikeCityTitle(urlToken) ||
        /bashkortostan|respublika-/i.test(urlToken);
      options =
        regionTitle && stillOnRegion
          ? ([[regionTitle, venues.length || 1] as [string, number], ...settlements])
          : settlements;
    }
    return ensureCityInOptions(options, headerLabel);
  }, [stats.cities, venues, selectedCity?.cityLabel, selectedCity?.destinations, urlCity]);

  const cityFilter = useMemo(
    () => {
      // An explicit deep-link city must win on the hydration frame. The header
      // provider resolves its own URL bridge in a layout effect and otherwise
      // briefly reports `all`, which makes this client tree disagree with SSR.
      const explicitUrlCity = Boolean(rawUrlCity);
      return resolveSectionCityFilter({
        cityReady: explicitUrlCity ? false : cityReady,
        headerCityValue: selectedCity?.cityValue,
        headerCityLabel: selectedCity?.cityLabel,
        urlCity,
        urlCityAll,
        cityOptions,
      });
    },
    [rawUrlCity, urlCity, urlCityAll, cityReady, selectedCity, cityOptions],
  );

  const cityFetchKey = useMemo(() => {
    // The explicit URL is the SSR input. A later destination label must not
    // change that request identity or start another list build on hydration.
    if (fixedCity) return fixedCity.token;
    if (rawUrlCity) return urlCity;
    if (cityFilter === 'all') return '';
    return catalogCityQueryValue(selectedCity?.destinations || [], cityFilter);
  }, [fixedCity, rawUrlCity, urlCity, cityFilter, selectedCity?.destinations]);

  useEffect(() => {
    setViewMode(readStoredViewMode());
  }, []);

  const replaceCatalogUrl = (mutate: (params: URLSearchParams) => void) => {
    const params = new URLSearchParams(searchParams.toString());
    if (family !== 'all') params.set('family', family);
    mutate(params);
    const qs = params.toString();
    startTransition(() => {
      router.replace(qs ? `/places?${qs}` : '/places', { scroll: false });
    });
  };

  const writePageToUrl = (page: number) => {
    const params = new URLSearchParams(searchParams.toString());
    if (page <= 1) params.delete('page');
    else params.set('page', String(page));
    const qs = params.toString();
    const href = qs ? `${pathname}?${qs}` : pathname;
    window.history.pushState(null, '', href);
  };

  const goToListPage = (page: number) => {
    pagingModeRef.current = 'replace';
    const next = Math.max(1, page);
    setListPage(next);
    writePageToUrl(next);
    window.scrollTo(0, 0);
  };

  const loadMoreNextPage = () => {
    if (catalogLoading || loadingMore) return;
    const totalPages = Math.max(1, Math.ceil(total / VENUE_CATALOG_PAGE_SIZE));
    if (listPage >= totalPages) return;
    pagingModeRef.current = 'append';
    const next = listPage + 1;
    setListPage(next);
    writePageToUrl(next);
  };

  const prevFiltersRef = useRef({ sort: sortMode, q, family, hasEvents });
  useEffect(() => {
    const prev = prevFiltersRef.current;
    const changed =
      prev.sort !== sortMode || prev.q !== q || prev.family !== family || prev.hasEvents !== hasEvents;
    prevFiltersRef.current = { sort: sortMode, q, family, hasEvents };
    if (!changed || listPage <= 1) return;
    pagingModeRef.current = 'replace';
    setListPage(1);
    writePageToUrl(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional filter-drift reset
  }, [sortMode, q, family, hasEvents, listPage]);

  const feedQuery = useMemo(
    () => ({
      family,
      city: cityFetchKey || undefined,
      geoScope: fixedCity ? 'city' as const : undefined,
      type: categoryChip
        ? categoryChip.types.join(',') || undefined
        : typeFilter !== 'all'
          ? typeFilter
          : undefined,
      subtype: categoryChip?.subtypes?.join(',') || undefined,
      sort: sortMode,
      q: q || undefined,
      hasEvents: hasEvents || undefined,
      page: listPage,
      limit: VENUE_CATALOG_PAGE_SIZE,
    }),
    [family, cityFetchKey, categoryChip, typeFilter, sortMode, q, hasEvents, listPage, fixedCity],
  );

  const feedQueryKey = useMemo(() => venueCatalogCacheKey(feedQuery), [feedQuery]);
  const scopeKey = useMemo(() => cityScopeKey(feedQuery), [feedQuery]);
  const allowShell = !hasEvents && (sortMode === 'asc' || sortMode === 'desc');

  useEffect(() => {
    if (!fixedCity && !cityReady && !rawUrlCity) {
      setCatalogLoading(false);
      return;
    }

    const isAllCitiesScope = !cityFetchKey && (urlCityAll || cityFilter === 'all');
    // Preserve the existing progressive count path only for the global mixed list.
    // City/family lists may skip a refetch only when SSR already has complete counts.
    const canReuseInitialPage = canReuseInitialVenueCatalogPage(
      initialPage,
      initialQueryKey,
      feedQuery,
      isAllCitiesScope && family === 'all',
      confirmedEmpty,
    );

    if (canReuseInitialPage) {
      catalogRequestId.current += 1;
      applyListPage(initialPage, { setVenues, setTotal, setStats });
      cityBaseRef.current = { key: scopeKey, page: initialPage };
      setCatalogLoading(false);
      if (initialPage.countsPending && initialPage.venues.length) {
        const requestId = catalogRequestId.current;
        const controller = new AbortController();
        void fetchVenueCatalogEventCounts(
          initialPage.venues.map((venue) => venue.id),
          { signal: controller.signal },
        )
          .then(({ counts, stopCounts }) => {
            if (requestId !== catalogRequestId.current) return;
            const enriched = applyVenueCatalogEventCounts(initialPage, counts, stopCounts);
            cityBaseRef.current = { key: scopeKey, page: enriched };
            setVenues(enriched.venues);
          })
          .catch(() => undefined);
        return () => {
          controller.abort();
        };
      }
      return;
    }

    const controller = new AbortController();
    const requestId = ++catalogRequestId.current;
    const cachedBase = cityBaseRef.current?.key === scopeKey ? cityBaseRef.current.page : null;
    const appendMode = pagingModeRef.current === 'append';

    if (!appendMode && listPage === 1 && cachedBase && typeFilter === 'all') {
      setVenues(cachedBase.venues);
      setTotal(cachedBase.total);
      setStats(cachedBase.stats);
      setCatalogLoading(false);
    } else if (appendMode) {
      setLoadingMore(true);
    } else {
      setCatalogLoading(true);
    }

    const enrichPage = (page: VenueCatalogFeedPage) => {
      if (!page.countsPending || !page.venues.length) return;
      const pageIds = new Set(page.venues.map((venue) => venue.id));
      void fetchVenueCatalogEventCounts(page.venues.map((venue) => venue.id), {
        signal: controller.signal,
      })
        .then(({ counts, stopCounts }) => {
          if (requestId !== catalogRequestId.current) return;
          setVenues((prev) => patchVenueEventCounts(prev, counts, pageIds, stopCounts));
        })
        .catch(() => undefined);
    };

    const applySliceVenues = (sliceVenues: VenueCatalogFeedPage['venues']) => {
      if (appendMode) {
        setVenues((prev) => {
          const seen = new Set(prev.map((venue) => venue.id));
          return [...prev, ...sliceVenues.filter((venue) => !seen.has(venue.id))];
        });
        return;
      }
      setVenues(sliceVenues);
    };

    const run = async () => {
      try {
        let basePage = cachedBase;
        const needsExactSlice = typeFilter !== 'all' || listPage > 1;

        if (needsExactSlice) {
          const slice = await fetchVenueCatalogPage(
            { ...feedQuery, counts: allowShell ? false : true },
            { signal: controller.signal },
          );
          if (requestId !== catalogRequestId.current) return;
          applySliceVenues(slice.venues);
          setTotal(slice.total);
          if (basePage) {
            setStats({
              ...slice.stats,
              types: basePage.stats.types,
              subtypes: basePage.stats.subtypes,
              catalogCategories: basePage.stats.catalogCategories,
              cities: basePage.stats.cities,
              venues: basePage.stats.venues,
              venuesWithEvents: basePage.stats.venuesWithEvents,
              events: basePage.stats.events,
            });
          } else {
            setStats(slice.stats);
          }
          setCatalogLoading(false);
          setLoadingMore(false);
          pagingModeRef.current = 'replace';
          enrichPage(slice);

          if (!basePage && !appendMode) {
            const shellQuery = {
              ...feedQuery,
              type: undefined,
              subtype: undefined,
              page: 1,
              counts: allowShell ? (false as const) : true,
            };
            void fetchVenueCatalogPage(shellQuery, { signal: controller.signal })
              .then((shellPage) => {
                if (requestId !== catalogRequestId.current) return;
                cityBaseRef.current = { key: scopeKey, page: shellPage };
                setStats((prev) => ({
                  ...prev,
                  types: shellPage.stats.types,
                  subtypes: shellPage.stats.subtypes,
                  catalogCategories: shellPage.stats.catalogCategories,
                  cities: shellPage.stats.cities,
                  venues: shellPage.stats.venues,
                  venuesWithEvents: shellPage.stats.venuesWithEvents,
                  events: shellPage.stats.events,
                }));
              })
              .catch(() => undefined);
          }
          return;
        }

        if (!basePage) {
          const shellQuery = {
            ...feedQuery,
            type: undefined,
            page: 1,
            counts: allowShell ? (false as const) : true,
          };
          const shellPage = await fetchVenueCatalogPage(shellQuery, { signal: controller.signal });
          if (requestId !== catalogRequestId.current) return;
          cityBaseRef.current = { key: scopeKey, page: shellPage };
          setStats(shellPage.stats);
          setVenues(shellPage.venues);
          setTotal(shellPage.total);
          setCatalogLoading(false);
          setLoadingMore(false);
          pagingModeRef.current = 'replace';
          enrichPage(shellPage);
          return;
        }

        setStats(basePage.stats);
        setVenues(basePage.venues);
        setTotal(basePage.total);
      } catch (error: unknown) {
        if (requestId !== catalogRequestId.current) return;
        if (error instanceof DOMException && error.name === 'AbortError') return;
      } finally {
        if (requestId === catalogRequestId.current) {
          setCatalogLoading(false);
          setLoadingMore(false);
          pagingModeRef.current = 'replace';
        }
      }
    };

    void run();
    return () => {
      controller.abort();
    };
  }, [
    feedQuery,
    feedQueryKey,
    scopeKey,
    cityReady,
    fixedCity,
    rawUrlCity,
    urlCityAll,
    cityFilter,
    cityFetchKey,
    typeFilter,
    family,
    hasEvents,
    q,
    sortMode,
    listPage,
    initialQueryKey,
    initialPage,
    confirmedEmpty,
    allowShell,
  ]);

  const setViewModePersisted = (value: ViewMode) => {
    setViewMode(value);
    try {
      localStorage.setItem(PLACES_VIEW_MODE_KEY, value);
    } catch {
      // ignore storage errors
    }
  };

  const setCityFilter = (next: string) => {
    pagingModeRef.current = 'replace';
    setListPage(1);
    if (selectedCity?.setCity) {
      selectedCity.setCity(next === 'all' ? 'all' : next);
      return;
    }
    persistSelectedCity(next === 'all' ? 'all' : next);
    replaceCatalogUrl((params) => {
      if (next === 'all') params.set('city', 'all');
      else params.set('city', catalogCityQueryValue([], next));
      params.delete('page');
    });
  };

  const setTypeFilter = (next: string) => {
    pagingModeRef.current = 'replace';
    setListPage(1);
    replaceCatalogUrl((params) => {
      // Category chip clears family / events scope (types already imply family).
      params.delete('family');
      params.delete('hasEvents');
      if (next === 'all') params.delete('type');
      else params.set('type', next);
      params.delete('page');
      if (urlCityAll && !params.get('city')) params.set('city', 'all');
    });
  };

  const setScope = (next: PlacesScope) => {
    pagingModeRef.current = 'replace';
    setListPage(1);
    replaceCatalogUrl((params) => {
      params.delete('family');
      params.delete('hasEvents');
      params.delete('type');
      params.delete('page');
      if (next === 'events') params.set('hasEvents', '1');
      if (next === 'institutions') params.set('family', 'institution');
      if (next === 'locations') params.set('family', 'location');
      if (urlCityAll && !params.get('city')) params.set('city', 'all');
    });
  };

  const setSortFilter = (next: VenueCatalogSort) => {
    pagingModeRef.current = 'replace';
    setListPage(1);
    replaceCatalogUrl((params) => {
      if (next === 'events') params.delete('sort');
      else params.set('sort', next);
      params.delete('page');
      if (urlCityAll && !params.get('city')) params.set('city', 'all');
    });
  };

  const listPending = (cityPending || catalogLoading) && venues.length === 0;
  const listRefreshing = (cityPending || catalogLoading) && venues.length > 0;

  const categoryChips = useMemo(() => {
    const counts = stats.types || {};
    return PLACES_HUB_CATEGORY_CHIPS.map((chip) => ({
      ...chip,
      count: placesHubCategoryCount(counts, chip, stats.subtypes, stats.catalogCategories),
    })).filter((chip) => chip.count > 0);
  }, [stats.types, stats.subtypes, stats.catalogCategories]);

  const cityCount = cityOptions.length;
  const cityName = fixedCity?.name || (cityFilter !== 'all' ? cityFilter : null);
  const citySlugForCopy =
    cityFilter !== 'all'
      ? selectedCity?.selectedDestination?.slug || cityFetchKey || cityName
      : '';
  const pageTitleText = buildPlacesDisplayHeading(cityName, citySlugForCopy);
  const families = countCatalogFamilies(stats.types);
  const placesTotal = families.institutions + families.locations;
  const placesEyebrow = cityName
    ? `${pluralPlaces(placesTotal)} • ${cityName}`
    : `${pluralPlaces(placesTotal)} • ${pluralCities(cityCount)}`;
  const hideCityOnCards = Boolean(fixedCity || cityFilter !== 'all');
  const cityQuery =
    cityFetchKey && cityFetchKey !== 'all'
      ? cityFetchKey
      : selectedCity?.selectedDestination?.slug || undefined;
  const paginationParams = useMemo(() => {
    const params = searchParamsRecord(searchParams);
    if (listPage > 1) params.page = String(listPage);
    else delete params.page;
    return params;
  }, [searchParams, listPage]);

  const filtersActiveCount = hasEvents || family !== 'all' ? 1 : 0;
  const activeFilterCount =
    filtersActiveCount + (q ? 1 : 0) + (typeFilter !== 'all' ? 1 : 0);

  const resetPlacesFilters = () => {
    pagingModeRef.current = 'replace';
    setListPage(1);
    replaceCatalogUrl((params) => {
      params.delete('family');
      params.delete('hasEvents');
      params.delete('type');
      params.delete('q');
      params.delete('page');
      if (urlCityAll && !params.get('city')) params.set('city', 'all');
    });
  };

  return (
    <>
      <HeroLayout
        variant="minimal"
        dense
        eyebrow={placesEyebrow}
        title={pageTitleText}
        tone="light"
        className=""
      />

      <div className="container-page py-5 sm:py-7">
        <h2 className="mb-4 font-display text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
          Площадки и достопримечательности по городам России
        </h2>
        <section className="places-filter-surface" aria-label="Поиск и фильтры мест">
          <div className="flex min-w-0 items-center gap-2">
            <PlacesSearch mode="hub" initialQuery={q} tone="outlined" />
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={filtersOpen}
              onClick={() => setFiltersOpen(true)}
              className={`inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl px-3.5 text-sm font-semibold transition sm:px-4 ${
                filtersOpen || activeFilterCount > 0
                  ? 'bg-slate-950 text-white hover:bg-slate-800'
                  : 'bg-[#F5F5F7] text-slate-800 hover:bg-slate-200/70'
              }`}
            >
              <SlidersHorizontal className="h-4 w-4" aria-hidden />
              <span className="hidden sm:inline">Фильтры</span>
              {activeFilterCount > 0 ? (
                <span className="grid h-5 min-w-5 place-items-center rounded-full bg-white/15 px-1 text-[11px]">
                  {activeFilterCount}
                </span>
              ) : null}
            </button>
          </div>

          <div className="places-quick-filter-row" role="group" aria-label="Быстрые фильтры мест">
            {FILTER_SCOPE_OPTIONS.map(([value, label]) => {
              const active = scope === value && typeFilter === 'all';
              const quickLabel =
                value === 'all'
                  ? 'Все'
                  : value === 'institutions'
                    ? 'Площадки'
                    : value === 'locations'
                      ? 'Локации'
                      : 'С событиями';
              return (
                <button
                  key={value}
                  type="button"
                  aria-label={label}
                  aria-pressed={active}
                  onClick={() => setScope(value)}
                  className={`catalog-chip ${active ? 'catalog-chip-on' : 'catalog-chip-idle'}`}
                >
                  {quickLabel}
                </button>
              );
            })}
            <span className="mx-0.5 hidden h-6 w-px shrink-0 bg-slate-200 sm:block" aria-hidden />
            {categoryChips.slice(0, 6).map((chip) => {
              const active = typeFilter === chip.id;
              return (
                <button
                  key={chip.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setTypeFilter(active ? 'all' : chip.id)}
                  className={`catalog-chip ${active ? 'catalog-chip-on' : 'catalog-chip-idle'}`}
                >
                  {chip.label}
                </button>
              );
            })}
          </div>
        </section>

        <div className="mt-5 sm:mt-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/70 pb-3">
            <p className="text-sm text-slate-500">
              {listPending || listRefreshing
                ? 'Обновляем список…'
                : total > 0
                  ? pluralPlaces(total)
                  : null}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={sortMode}
                onChange={(event) => setSortFilter(event.target.value as VenueCatalogSort)}
                className="rounded-xl bg-[#F5F5F7] px-3 py-2 text-sm outline-none"
                aria-label="Сортировка"
              >
                {SORT_OPTIONS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <div
                className="flex shrink-0 overflow-hidden rounded-xl bg-[#F5F5F7] p-1"
                role="radiogroup"
                aria-label="Вид каталога"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={viewMode === 'cards'}
                  aria-label="Карточки"
                  onClick={() => setViewModePersisted('cards')}
                  className={`grid h-9 w-9 place-items-center rounded-lg transition ${
                    viewMode === 'cards'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  <Grid3X3 className="h-4 w-4" strokeWidth={1.75} />
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={viewMode === 'list'}
                  aria-label="Список"
                  onClick={() => setViewModePersisted('list')}
                  className={`grid h-9 w-9 place-items-center rounded-lg transition ${
                    viewMode === 'list'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  <List className="h-4 w-4" strokeWidth={1.75} />
                </button>
              </div>
            </div>
          </div>

          {listPending ? (
            <VenuesCatalogSkeleton count={8} />
          ) : venues.length > 0 ? (
            <>
              {viewMode === 'list' ? (
                <InstitutionList venues={venues} hrefFor={venueHref} />
              ) : (
                <div className="catalog-card-grid places-card-grid">
                  {venues.map((venue, index) => (
                    <LocationCard
                      key={venue.id}
                      venue={venue}
                      href={venueHref(venue)}
                      hideCity={hideCityOnCards}
                      hideBlurb
                      priority={index < 3}
                    />
                  ))}
                </div>
              )}
              <CatalogPaginationLinks
                page={listPage}
                total={total}
                limit={VENUE_CATALOG_PAGE_SIZE}
                nextFetchPage={
                  listPage * VENUE_CATALOG_PAGE_SIZE < total ? listPage + 1 : null
                }
                searchParams={paginationParams}
                basePath="/places"
                onPageChange={goToListPage}
                onLoadMore={loadMoreNextPage}
                loadingMore={loadingMore}
                shownCount={venues.length}
              />
            </>
          ) : (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white py-16 text-center text-slate-500">
              <p className="text-lg font-semibold text-slate-700">{q ? 'Ничего не нашли' : 'Пока нет мест'}</p>
              <p className="mt-1 text-sm">
                {q ? 'Попробуйте другое название или смените город.' : 'Попробуйте убрать фильтры или сменить город.'}
              </p>
              {q ? (
                <Link
                  href={placesSearchHref({ city: cityQuery })}
                  className="mt-3 inline-block text-sm font-medium text-primary hover:underline"
                >
                  Сбросить поиск
                </Link>
              ) : null}
            </div>
          )}
        </div>
      </div>

      <PlacesFiltersDialog
        open={filtersOpen}
        activeCount={activeFilterCount}
        resultLabel={listPending || listRefreshing ? 'Обновляем список...' : `Показать ${pluralPlaces(total)}`}
        cityPending={cityPending}
        cityFilter={cityFilter}
        cityOptions={cityOptions}
        scope={scope}
        typeFilter={typeFilter}
        categoryChips={categoryChips}
        onCityChange={setCityFilter}
        onScopeChange={setScope}
        onTypeChange={setTypeFilter}
        onReset={resetPlacesFilters}
        onClose={() => setFiltersOpen(false)}
      />
    </>
  );
}
