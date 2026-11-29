'use client';

import Link from 'next/link';
import { ArrowRight, Grid3X3, List, Table2 } from 'lucide-react';
import { useMemo, useRef } from 'react';

import { EventCard } from '@/components/EventCard';
import { EventCardHorizontal } from '@/components/EventCardHorizontal';
import { CatalogListRow } from '@/components/CatalogListRow.client';
import { ScrollRail } from '@/components/ScrollRail.client';
import type { PublicCatalogListItemDto } from '@daibilet/contracts/public';
import type { PublicUnifiedCatalogItemDto } from '@daibilet/contracts/catalog';
import { trackCatalogBannerClick } from '@/lib/catalog-analytics';
import { isCatalogExcludedMuseumAdmission } from '@/lib/catalog-exclusions';
import { catalogItemHasLiveSignal } from '@/lib/event-card-badges';
import { resolveEventCardFallbackImage, resolveEventCardPrimaryImage } from '@/lib/event-card-image';
import { formatMoneyRange } from '@/lib/format';
import { formatPublicTitle } from '@/lib/format-public-title';
import { formatShowcaseSessionDate, MIN_DISPLAY_PRICE_RUB } from '@/lib/event-card-meta';
import { resolveEventCardDestinationLabel } from '@/lib/event-location';
import { eventHref, sessionVenueHref } from '@/lib/routes';
import type { CatalogViewMode } from '@/lib/catalog-view-mode';
import {
  catalogInterstitialInterval,
  catalogInterstitialsForCity,
  type CatalogInterstitial,
} from '@/lib/catalog-interstitials';
import { useCatalogGridColumnCount } from '@/lib/catalog-grid-columns';
import { collapseCatalogComboFamilies } from '@/lib/home-showcase-sections';
import {
  CATALOG_IMAGE_QUALITY,
  IMAGE_SIZES,
  CardSafeImage,
  SafeImage,
} from '@/components/SafeImage.client';
import { useCatalogFiltersLayout } from '@/components/CatalogSidebarLayout.client';

/** First N catalog cards load images eagerly (LCP / perceived speed). */
const CATALOG_IMAGE_PRIORITY_COUNT = 9;

type CatalogResultsProps = {
  items: PublicUnifiedCatalogItemDto[];
  viewMode: CatalogViewMode;
  onViewModeChange: (mode: CatalogViewMode) => void;
  clearHref?: string;
  city?: string | null;
  /** Current catalog sort - used for zero-fetch «Сейчас в городе» strip. */
  sort?: string | null;
  /** Date/category/q/etc. active - keep filter-reset primary, city hubs secondary. */
  hasExtraFilters?: boolean;
};

const CATALOG_EMPTY_CITY_HUBS = [
  { slug: 'saint-petersburg', name: 'Санкт-Петербург' },
  { slug: 'kazan', name: 'Казань' },
  { slug: 'sochi', name: 'Сочи' },
] as const;

function normalizeCityKey(value: string | null | undefined): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[\s\-]+/g, ' ');
}

function isCurrentEmptyHubCity(
  city: string | null | undefined,
  hub: (typeof CATALOG_EMPTY_CITY_HUBS)[number],
): boolean {
  const key = normalizeCityKey(city);
  if (!key) return false;
  if (key === normalizeCityKey(hub.name) || key === hub.slug) return true;
  if (hub.slug === 'saint-petersburg') {
    return key.includes('петербург') || key === 'спб' || key === 'питер';
  }
  return false;
}

type CatalogGridEntry =
  | { kind: 'event'; session: PublicUnifiedCatalogItemDto }
  | { kind: 'banner'; banner: CatalogInterstitial };

function buildCatalogGridEntries(
  items: PublicUnifiedCatalogItemDto[],
  city?: string | null,
  columnsPerRow = 4,
): CatalogGridEntry[] {
  const banners = catalogInterstitialsForCity(city);
  const every = catalogInterstitialInterval(columnsPerRow);
  if (!banners.length || items.length < every) {
    return items.map((session) => ({ kind: 'event' as const, session }));
  }

  const entries: CatalogGridEntry[] = [];
  let bannerIndex = 0;
  items.forEach((session, index) => {
    entries.push({ kind: 'event', session });
    if ((index + 1) % every === 0 && bannerIndex < banners.length) {
      entries.push({ kind: 'banner', banner: banners[bannerIndex]! });
      bannerIndex += 1;
    }
  });
  return entries;
}

export { pickCatalogZenSpotlightItems } from '@/lib/catalog-zen-spotlight';

export function CatalogZenSpotlight({ items }: { items: PublicCatalogListItemDto[] }) {
  return (
    <section className="mt-4 border-b border-slate-200 pb-5 sm:mt-7 sm:pb-8" aria-labelledby="catalog-zen-title">
      <div className="mb-3 sm:mb-5">
        <h2 id="catalog-zen-title" className="font-display text-2xl font-bold text-graphite">
          Стоит увидеть
        </h2>
      </div>

      {/* Same rail chrome as city hub affiche: swipe carousel + md+ arrows. */}
      <ScrollRail
        className="mt-1"
        hideScrollbar
        viewportClassName="flex flex-nowrap gap-2.5 snap-x snap-mandatory pb-0.5"
        aria-label="Стоит увидеть"
      >
        {items.map((session) => (
          <div
            key={`zen-${session.id}-${session.startsAt}`}
            className="w-[min(56%,12rem)] shrink-0 snap-start sm:w-[15rem] md:w-[15.5rem] lg:w-[16rem]"
            data-rail-item
            data-catalog-zen-card
          >
            <EventCard session={session} showcaseRail cityHub />
          </div>
        ))}
      </ScrollRail>
    </section>
  );
}

function CatalogInterstitialBanner({ banner }: { banner: CatalogInterstitial }) {
  return (
    <li className="col-span-full">
      <Link
        href={banner.href}
        onClick={() => trackCatalogBannerClick(banner.id)}
        className="group relative isolate flex min-h-[10.5rem] items-end overflow-hidden rounded-lg bg-slate-900 text-white shadow-sm transition hover:shadow-lg sm:min-h-[13rem]"
      >
        <SafeImage
          src={banner.imageUrl}
          alt=""
          fill
          sizes="(min-width: 1840px) 1600px, (min-width: 1024px) 1200px, 100vw"
          quality={CATALOG_IMAGE_QUALITY}
          className="object-cover transition-transform duration-500 group-hover:scale-[1.025]"
          fallback={<div className="h-full w-full bg-slate-800" />}
        />
        <span className="absolute inset-0 bg-gradient-to-r from-slate-950/90 via-slate-950/55 to-slate-950/15" aria-hidden />
        <span className="absolute inset-0 bg-gradient-to-t from-slate-950/70 via-transparent to-transparent" aria-hidden />
        <div className="relative z-[1] flex w-full items-end justify-between gap-4 p-4 sm:p-6">
          <div className="min-w-0 max-w-3xl">
            <span className="inline-flex rounded-md bg-white/15 px-2 py-1 text-[10px] font-bold uppercase text-white/85 backdrop-blur-sm sm:text-[11px]">
              {banner.eyebrow}
            </span>
            <h3 className="mt-2 line-clamp-2 font-display text-xl font-bold leading-snug sm:line-clamp-none sm:text-3xl">
              {banner.title}
            </h3>
            <p className="mt-2 line-clamp-2 max-w-2xl text-sm leading-5 text-white/75 sm:text-base sm:leading-6">
              {banner.description}
            </p>
          </div>
          <span className="inline-flex h-10 shrink-0 items-center gap-2 rounded-full bg-white px-4 text-sm font-semibold text-slate-950 transition group-hover:bg-primary-600 group-hover:text-white sm:h-11 sm:px-5">
            <span className="hidden sm:inline">{banner.cta}</span>
            <ArrowRight className="h-4 w-4" strokeWidth={1.9} aria-hidden />
          </span>
        </div>
      </Link>
    </li>
  );
}

export function CatalogResults({
  items,
  viewMode,
  onViewModeChange: _onViewModeChange,
  clearHref = '/events',
  city,
  sort,
  hasExtraFilters = false,
}: CatalogResultsProps) {
  const filtersLayout = useCatalogFiltersLayout();
  const filtersCollapsed = filtersLayout?.desktopCollapsed ?? false;
  const eventKeys = new Set(collapseCatalogComboFamilies(items.filter((item): item is Extract<PublicUnifiedCatalogItemDto, { productKind: 'EVENT' }> => item.productKind === 'EVENT'))
    .filter((item) => !isCatalogExcludedMuseumAdmission(item))
    .map((item) => `${item.id}:${item.startsAt}`));
  const catalogItems = items.filter((item) => item.productKind === 'ADMISSION' || eventKeys.has(`${item.id}:${item.startsAt}`));
  const eventItems = catalogItems.filter((item): item is Extract<PublicUnifiedCatalogItemDto, { productKind: 'EVENT' }> => item.productKind === 'EVENT');
  const liveRailItems = pickLiveRailItems(eventItems, sort);
  // Owner 2026-08-13: temporarily hide «Сейчас выбирают» / «Популярное сейчас» rail on /events.
  const SHOW_CATALOG_LIVE_RAIL = false;
  const showLiveRail = SHOW_CATALOG_LIVE_RAIL && liveRailItems.length >= 3 && viewMode === 'cards';
  // Keep «Сейчас выбирают» / «Популярное сейчас» from mirroring the first page of cards 1:1.
  const listItemsWithoutLiveRail = showLiveRail
    ? catalogItems.filter((item) => item.productKind === 'ADMISSION' || !liveRailItems.some((rail) => rail.id === item.id))
    : catalogItems;
  // «Стоит увидеть» is a duplicate city-popular rail; its events remain in the catalog below.
  const listItems = listItemsWithoutLiveRail;
  const gridRef = useRef<HTMLUListElement>(null);
  const columnsPerRow = useCatalogGridColumnCount(gridRef, filtersCollapsed, listItems.length);
  const gridEntries = useMemo(
    () => (viewMode === 'cards' ? buildCatalogGridEntries(listItems, city, columnsPerRow) : null),
    [viewMode, listItems, city, columnsPerRow],
  );
  if (!catalogItems.length) {
    const cityName = String(city || '').trim();
    const cityScoped = Boolean(cityName) && cityName.toLowerCase() !== 'all';
    const hubTiles = cityScoped
      ? CATALOG_EMPTY_CITY_HUBS.filter((hub) => !isCurrentEmptyHubCity(cityName, hub))
      : [];
    const cityEmptyPrimary = cityScoped && !hasExtraFilters;

    return (
      <div className="mt-6 rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center sm:p-10">
        {cityEmptyPrimary ? (
          <>
            <p className="text-lg font-semibold text-slate-800">
              В г. {cityName} сейчас нет активных событий. Посмотреть афишу в других городах?
            </p>
            {hubTiles.length ? (
              <div className="mt-6 grid gap-3 sm:grid-cols-3">
                {hubTiles.map((hub) => (
                  <Link
                    key={hub.slug}
                    href={`/cities/${hub.slug}`}
                    className="inline-flex min-h-[3.25rem] items-center justify-center rounded-2xl bg-primary-600 px-4 text-base font-semibold text-white transition hover:bg-primary-700"
                  >
                    {hub.name}
                  </Link>
                ))}
              </div>
            ) : null}
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              <Link
                href={clearHref}
                className="inline-flex h-10 items-center justify-center rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-700 hover:border-primary-300 hover:text-primary-700"
              >
                Сбросить фильтры
              </Link>
              <Link
                href="/podborki"
                className="inline-flex h-10 items-center justify-center rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-700 hover:border-primary-300 hover:text-primary-700"
              >
                Подборки
              </Link>
            </div>
          </>
        ) : (
          <>
            <p className="text-lg font-semibold text-slate-800">Сейчас по этим фильтрам событий нет</p>
            <p className="mt-2 text-sm leading-6 text-slate-500">
              Сбросьте поиск или посмотрите ТОП популярных - речные прогулки и подборки города.
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              <Link
                href={clearHref}
                className="inline-flex h-10 items-center justify-center rounded-xl bg-primary-600 px-4 text-sm font-semibold text-white hover:bg-primary-700"
              >
                Сбросить фильтры
              </Link>
              <Link
                href="/rechnye-progulki"
                className="inline-flex h-10 items-center justify-center rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-700 hover:border-primary-300 hover:text-primary-700"
              >
                Речные прогулки
              </Link>
              <Link
                href="/podborki"
                className="inline-flex h-10 items-center justify-center rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-700 hover:border-primary-300 hover:text-primary-700"
              >
                Подборки
              </Link>
            </div>
            {cityScoped && hubTiles.length ? (
              <div className="mt-6">
                <p className="text-sm font-medium text-slate-600">Или афиша других городов:</p>
                <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                  {hubTiles.map((hub) => (
                    <Link
                      key={hub.slug}
                      href={`/cities/${hub.slug}`}
                      className="inline-flex h-10 items-center justify-center rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-700 hover:border-primary-300 hover:text-primary-700"
                    >
                      {hub.name}
                    </Link>
                  ))}
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>
    );
  }

  return (
    <>
      {showLiveRail ? (
        <CatalogLiveRail items={liveRailItems} popularSort={sort === 'popular'} />
      ) : null}
      {viewMode === 'list' ? (
        <>
          <ul className="mt-4 space-y-2 sm:hidden">
            {listItems.map((session) => (
              <li key={unifiedCatalogItemKeyLocal(session)}>
                {session.productKind === 'ADMISSION' ? <AdmissionCatalogListRow item={session} /> : <CatalogListRow session={session} />}
              </li>
            ))}
          </ul>
          <ul className="mt-4 hidden space-y-4 sm:block sm:space-y-5">
            {listItems.map((session, index) => (
              <li key={unifiedCatalogItemKeyLocal(session)}>
                {session.productKind === 'ADMISSION' ? <AdmissionCatalogHorizontalRow item={session} /> : <EventCardHorizontal session={session} imagePriority={index < CATALOG_IMAGE_PRIORITY_COUNT} />}
              </li>
            ))}
          </ul>
        </>
      ) : viewMode === 'table' ? (
        <CatalogTable items={listItems} />
      ) : (
        <ul ref={gridRef} className="catalog-card-grid catalog-card-grid--events mt-4">
          {(() => {
            let eventOrdinal = 0;
            return gridEntries!.map((entry) => {
              if (entry.kind === 'banner') {
                return (
                  <CatalogInterstitialBanner key={`banner-${entry.banner.id}`} banner={entry.banner} />
                );
              }
              const priority = eventOrdinal < CATALOG_IMAGE_PRIORITY_COUNT;
              eventOrdinal += 1;
              return <li key={unifiedCatalogItemKeyLocal(entry.session)}>
                {entry.session.productKind === 'ADMISSION' ? <AdmissionCatalogCard item={entry.session} imagePriority={priority} /> : <EventCard session={entry.session} compact catalogDense showDayRouteAction={false} imagePriority={priority} />}
              </li>;
            });
          })()}
        </ul>
      )}
    </>
  );
}

function unifiedCatalogItemKeyLocal(item: PublicUnifiedCatalogItemDto): string {
  return item.productKind === 'ADMISSION' ? `admission-${item.id}` : `event-${item.id}-${item.startsAt}`;
}

function AdmissionCatalogCard({
  item,
  imagePriority = false,
}: {
  item: Extract<PublicUnifiedCatalogItemDto, { productKind: 'ADMISSION' }>;
  imagePriority?: boolean;
}) {
  const category = item.subcategory?.title || item.category?.title || 'Входной билет';
  return <Link href={item.href} className="group block h-full overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-md">
    <div className="relative aspect-[4/3] overflow-hidden bg-slate-100">
      <CardSafeImage src={item.imageUrl} alt="" fill sizes={IMAGE_SIZES.eventCardCatalog} quality={CATALOG_IMAGE_QUALITY} priority={imagePriority} loading={imagePriority ? undefined : 'lazy'} className="object-cover transition-transform duration-500 group-hover:scale-[1.03]" fallback={<div className="h-full w-full bg-slate-100" />} />
      <span className="absolute left-3 top-3 rounded-full bg-white/95 px-2.5 py-1 text-xs font-semibold text-slate-700">Входной билет</span>
    </div>
    <div className="p-3 sm:p-4">
      <p className="text-xs font-medium text-primary-700">{category} · {item.dateLabel}</p>
      <h3 className="mt-1 line-clamp-2 font-semibold leading-snug text-slate-950 group-hover:text-primary-700">{item.title}</h3>
      <p className="mt-1 line-clamp-1 text-sm text-slate-600">{[item.venue, item.city].filter(Boolean).join(' · ')}</p>
      {item.priceFrom != null ? <p className="mt-3 font-bold text-slate-950">от {item.priceFrom.toLocaleString('ru-RU')} ₽</p> : null}
    </div>
  </Link>;
}

function AdmissionCatalogListRow({ item }: { item: Extract<PublicUnifiedCatalogItemDto, { productKind: 'ADMISSION' }> }) {
  return <Link href={item.href} className="flex min-h-20 items-center gap-3 rounded-xl border border-slate-200 bg-white p-3">
    <div className="min-w-0 flex-1"><p className="text-xs text-primary-700">Входной билет · {item.dateLabel}</p><p className="mt-1 line-clamp-2 text-sm font-semibold text-slate-950">{item.title}</p><p className="mt-1 truncate text-xs text-slate-500">{[item.venue, item.city].filter(Boolean).join(' · ')}</p></div>
    <span className="shrink-0 text-sm font-bold">{item.priceFrom != null ? `от ${item.priceFrom.toLocaleString('ru-RU')} ₽` : ''}</span>
  </Link>;
}

function AdmissionCatalogHorizontalRow({ item }: { item: Extract<PublicUnifiedCatalogItemDto, { productKind: 'ADMISSION' }> }) {
  return <Link href={item.href} className="flex min-h-32 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
    <div className="relative hidden w-44 shrink-0 bg-slate-100 sm:block">{item.imageUrl ? <SafeImage src={item.imageUrl} alt="" fill sizes="176px" className="object-cover" /> : null}</div>
    <div className="flex min-w-0 flex-1 items-center justify-between gap-4 p-4"><div className="min-w-0"><p className="text-xs text-primary-700">Входной билет · {item.dateLabel}</p><h3 className="mt-1 line-clamp-2 font-semibold text-slate-950">{item.title}</h3><p className="mt-1 text-sm text-slate-500">{[item.venue, item.city].filter(Boolean).join(' · ')}</p></div><span className="shrink-0 text-sm font-bold">{item.priceFrom != null ? `от ${item.priceFrom.toLocaleString('ru-RU')} ₽` : ''}</span></div>
  </Link>;
}

function pickLiveRailItems(
  items: PublicCatalogListItemDto[],
  sort?: string | null,
): PublicCatalogListItemDto[] {
  if (sort === 'popular') {
    return items.slice(0, 6);
  }
  return items.filter((item) => catalogItemHasLiveSignal(item)).slice(0, 6);
}

function CatalogLiveRail({
  items,
  popularSort,
}: {
  items: PublicCatalogListItemDto[];
  popularSort: boolean;
}) {
  return (
    <section className="mt-4 w-full" aria-label={popularSort ? 'Популярное сейчас' : 'Сейчас выбирают'}>
      <div className="mb-2 flex w-full items-baseline justify-between gap-3">
        <h2 className="font-display text-sm font-bold text-graphite sm:text-base">
          {popularSort ? 'Популярное сейчас' : 'Сейчас выбирают'}
        </h2>
        <p className="text-[11px] text-graphite-muted sm:text-xs">По афише города</p>
      </div>
      <ul className="flex w-full gap-3 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:gap-3.5 md:overflow-visible">
        {items.map((session, index) => {
          const href = eventHref(session);
          const coverSrc =
            resolveEventCardPrimaryImage(session) ||
            resolveEventCardFallbackImage(session) ||
            session.imageUrl;
          const hasPrice =
            typeof session.priceFrom === 'number' && session.priceFrom >= MIN_DISPLAY_PRICE_RUB;
          return (
            <li
              key={`live-${session.id}-${session.startsAt}`}
              className="w-[9.5rem] shrink-0 snap-start sm:w-44 md:min-w-0 md:w-auto md:flex-1"
            >
              <Link
                href={href}
                className="group block h-full overflow-hidden rounded-2xl border border-slate-100 bg-white shadow-sm transition hover:border-slate-200 hover:shadow-md"
              >
                <div className="relative aspect-[16/10] overflow-hidden bg-surface-muted">
                  <CardSafeImage
                    src={coverSrc}
                    alt={formatPublicTitle(session.title)}
                    fill
                    sizes={IMAGE_SIZES.eventCardCatalog}
                    quality={CATALOG_IMAGE_QUALITY}
                    priority={index < CATALOG_IMAGE_PRIORITY_COUNT}
                    loading={index < CATALOG_IMAGE_PRIORITY_COUNT ? undefined : 'lazy'}
                    className="object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                    fallback={
                      <div className="flex h-full w-full items-center justify-center bg-surface-muted text-graphite-muted">
                        ·
                      </div>
                    }
                  />
                </div>
                <div className="space-y-1 p-2.5">
                  <p className="line-clamp-2 text-xs font-semibold leading-snug text-graphite sm:text-sm">
                    {formatPublicTitle(session.title)}
                  </p>
                  {hasPrice ? (
                    <p className="text-[11px] font-bold text-primary-700 sm:text-xs">
                      {formatMoneyRange(session.priceFrom, session.priceTo)}
                    </p>
                  ) : null}
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function ViewModeToggle({
  mode,
  onChange,
}: {
  mode: CatalogViewMode;
  onChange: (mode: CatalogViewMode) => void;
}) {
  return (
    <div
      className="inline-flex h-8 shrink-0 items-center overflow-hidden rounded-full bg-slate-100 p-0.5 ring-1 ring-slate-200/80 sm:h-10 sm:rounded-lg"
      role="radiogroup"
      aria-label="Вид каталога"
    >
      <ViewModeButton
        active={mode === 'cards'}
        label="Карточки"
        onClick={() => onChange('cards')}
        className="sm:grid"
      >
        <Grid3X3 className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden />
      </ViewModeButton>
      <ViewModeButton
        active={mode === 'list'}
        label="В линию"
        onClick={() => onChange('list')}
      >
        <List className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden />
      </ViewModeButton>
      <ViewModeButton active={mode === 'table'} label="Таблица" onClick={() => onChange('table')} className="hidden md:grid">
        <Table2 className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden />
      </ViewModeButton>
    </div>
  );
}

function ViewModeButton({
  active,
  label,
  onClick,
  className = '',
  children,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`grid h-7 w-7 place-items-center rounded-md transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 sm:h-9 sm:w-9 ${
        active
          ? 'bg-white text-slate-900 shadow-sm ring-1 ring-slate-200'
          : 'text-slate-500 hover:bg-white/70 hover:text-slate-800'
      } ${className}`}
    >
      {children}
    </button>
  );
}

function CatalogTable({ items }: { items: PublicUnifiedCatalogItemDto[] }) {
  return (
    <div className="mt-4 overflow-auto rounded-lg border border-slate-200 bg-white shadow-sm">
      <table className="w-full min-w-[980px] border-collapse text-sm">
        <thead>
          <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs uppercase text-slate-500">
            <th className="px-4 py-3 font-semibold">Событие</th>
            <th className="px-4 py-3 font-semibold">Категория</th>
            <th className="px-4 py-3 font-semibold">Город</th>
            <th className="px-4 py-3 font-semibold">Дата</th>
            <th className="px-4 py-3 font-semibold">Цена</th>
            <th className="px-4 py-3" />
          </tr>
        </thead>
        <tbody>
          {items.map((session) => {
            if (session.productKind === 'ADMISSION') {
              return <tr key={unifiedCatalogItemKeyLocal(session)} className="border-b border-slate-100 last:border-0 hover:bg-slate-50">
                <td className="min-w-[280px] px-4 py-3 align-top"><Link href={session.href} className="font-semibold text-slate-950 hover:text-primary-700">{session.title}</Link><div className="mt-1 text-xs text-slate-500">Входной билет · {session.venue}</div></td>
                <td className="px-4 py-3 align-top text-slate-600">{session.subcategory?.title || session.category?.title || 'Музеи и арт'}</td>
                <td className="px-4 py-3 align-top text-slate-600">{session.city || '—'}</td>
                <td className="whitespace-nowrap px-4 py-3 align-top text-slate-700">{session.dateLabel}</td>
                <td className="whitespace-nowrap px-4 py-3 align-top font-semibold text-slate-950">{session.priceFrom != null ? formatMoneyRange(session.priceFrom, session.priceTo) : '—'}</td>
                <td className="px-4 py-3 align-top"><Link href={session.href} className="inline-flex min-h-9 items-center justify-center rounded-full bg-primary-600 px-4 text-sm font-semibold text-white hover:bg-primary-700">Купить</Link></td>
              </tr>;
            }
            const cityLabel = resolveEventCardDestinationLabel(session);
            const venueLink = sessionVenueHref(session);
            return (
              <tr key={`${session.id}-${session.startsAt}`} className="border-b border-slate-100 last:border-0 hover:bg-slate-50">
                <td className="min-w-[280px] px-4 py-3 align-top">
                  <Link href={eventHref(session)} className="font-semibold text-slate-950 hover:text-primary-700">
                    {formatPublicTitle(session.title)}
                  </Link>
                  {session.venue ? (
                    venueLink ? (
                      <Link href={venueLink} className="mt-1 block text-xs text-slate-500 hover:text-primary-700">
                        {session.venue}
                      </Link>
                    ) : (
                      <div className="mt-1 text-xs text-slate-500">{session.venue}</div>
                    )
                  ) : null}
                </td>
                <td className="px-4 py-3 align-top text-slate-600">{session.category || '—'}</td>
                <td className="px-4 py-3 align-top text-slate-600">
                  {session.citySlug ? (
                    <Link href={`/cities/${session.citySlug}`} className="hover:text-primary-700">
                      {cityLabel}
                    </Link>
                  ) : (
                    cityLabel || '—'
                  )}
                </td>
                <td className="whitespace-nowrap px-4 py-3 align-top text-slate-700">{formatShowcaseSessionDate(session)}</td>
                <td className="whitespace-nowrap px-4 py-3 align-top font-semibold text-slate-950">
                  {typeof session.priceFrom === 'number' && session.priceFrom >= MIN_DISPLAY_PRICE_RUB
                    ? formatMoneyRange(session.priceFrom, session.priceTo)
                    : '—'}
                </td>
                <td className="px-4 py-3 align-top">
                  <Link
                    href={eventHref(session)}
                    className="inline-flex min-h-9 items-center justify-center rounded-full bg-primary-600 px-4 text-sm font-semibold text-white hover:bg-primary-700"
                  >
                    Купить
                  </Link>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
