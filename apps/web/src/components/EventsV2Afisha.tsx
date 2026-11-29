import Link from 'next/link';
import type { ReactNode } from 'react';

import { ScrollRail } from '@/components/ScrollRail.client';
import { SearchAutocomplete } from '@/components/search/SearchAutocomplete.client';
import { BlogCardSafeImage, CardSafeImage, SafeImage } from '@/components/SafeImage.client';
import { EventsDateCalendar } from '@/components/EventsDateCalendar.client';
import { AfishaDiscoveryFilters } from '@/components/AfishaDiscoveryFilters.client';
import { V2EventCard } from '@/components/V2EventCard';
import { buildCatalogHref } from '@/lib/catalog-url';
import { eventHref } from '@/lib/routes';
import { fontUnbounded } from '@/lib/fonts';
import { cityToGenitive } from '@/lib/city-declension';
import { formatPriceFrom, pluralEvents } from '@/lib/format';
import { landingPreviewImage, resolveAfishaBlocks, usableAfishaImage, type ResolvedAfishaBlock } from '@/lib/events-v2-blocks';
import { canonicalLandingSlug } from '@/lib/landing-constants';
import { inCityPrepositional } from '@/lib/city-declension';
import { landingCategoryHref } from '@/lib/landing-routes';
import type { BlogCardDto } from '@/lib/blog-utils';
import type { PublicCatalogDto, PublicDestinationDto, PublicLandingDto } from '@daibilet/contracts/public';

function SectionHeading({ title, description, href }: { title: string; description?: string; href?: string }) {
  return (
    <div className="carousel__head">
      <div><h2>{title}</h2>{description ? <p>{description}</p> : null}</div>
      {href ? <Link href={href} className="link-more">Смотреть всё →</Link> : null}
    </div>
  );
}

function afishaCatalogHref(citySlug?: string | null, filters: { category?: string; tag?: string } = {}) {
  return buildCatalogHref({ ...filters, city: citySlug || undefined });
}

type AfishaPromo = { slug: string; title: string; description: string; href: string; imageUrl?: string };

function seasonalPromo({
  todayIso,
  citySlug,
  cityName,
  items,
  landings,
}: {
  todayIso: string;
  citySlug?: string | null;
  cityName?: string | null;
  items: PublicCatalogDto['items'];
  landings: PublicLandingDto[];
}): AfishaPromo | null {
  if (!citySlug) return null;
  const monthDay = todayIso.slice(5);
  const themes = [
    { slug: 'new-year', from: '11-15', to: '01-15', title: 'Отмечаем Новый год', keywords: /новогод|новый год|елк|ёлк|рождеств/i, text: 'Праздничные события, ёлки и зимние программы' },
    { slug: 'international-womens-day', from: '02-20', to: '03-08', title: 'Планы к 8 Марта', keywords: /8 марта|женск|весенн/i, text: 'Идеи для праздничного дня и вечера' },
    { slug: 'salute-9-may', from: '04-15', to: '05-09', title: 'К 9 Мая', keywords: /9 мая|побед|салют/i, text: 'Праздничные события и прогулки ко Дню Победы' },
    { slug: 'graduation', from: '05-15', to: '06-30', title: 'Идеи для выпускного', keywords: /выпускн/i, text: 'События и места для выпускного вечера' },
  ];
  const theme = themes.find((item) => item.from <= item.to
    ? monthDay >= item.from && monthDay <= item.to
    : monthDay >= item.from || monthDay <= item.to);
  if (!theme) return null;

  const landing = landings.find((item) => canonicalLandingSlug(item.slug) === theme.slug && item.strength === 'ready' && item.events > 0);
  const seasonalEvent = items.find((item) => theme.keywords.test(`${item.title} ${item.tags?.join(' ') || ''}`) && usableAfishaImage(item.imageUrl));
  const eventImage = usableAfishaImage(seasonalEvent?.imageUrl);
  if (!landing && !seasonalEvent) return null;

  const citySuffix = cityName ? ` ${inCityPrepositional(cityName)}` : '';
  return {
    slug: theme.slug,
    title: `${theme.title}${citySuffix}`,
    description: landing?.subtitle || theme.text,
    href: landingCategoryHref(theme.slug, citySlug),
    imageUrl: (landing ? landingPreviewImage(landing, items) : undefined) || eventImage,
  };
}

function CollectionPromoBanner({ promo, fallbackImageUrl }: { promo: AfishaPromo; fallbackImageUrl?: string }) {
  return (
    <section className="section afisha-collection-promo" data-afisha-promo={promo.slug}>
      <div className="container">
        <Link href={promo.href} className="promo-banner">
          {promo.imageUrl || fallbackImageUrl ? <SafeImage src={promo.imageUrl || fallbackImageUrl} alt="" fill sizes="100vw" className="object-cover" /> : null}
          <span>
            <small className="promo-banner__eyebrow">Подборка</small>
            <strong>{promo.title}</strong>
            <span>{promo.description}</span>
            <b>Открыть подборку →</b>
          </span>
        </Link>
      </div>
    </section>
  );
}

function EditorialBlock({ block, citySlug, fallbackImageUrl }: { block: ResolvedAfishaBlock; citySlug?: string | null; fallbackImageUrl?: string }) {
  if (block.type === 'FEATURED_EVENTS') {
    return (
      <section className="section" data-afisha-block={block.type}>
        <div className="container">
          <div className="section__head"><div><h2>Стоит увидеть</h2><p>Выбор редакции</p></div><Link href={afishaCatalogHref(citySlug)} className="link-more">Вся афиша →</Link></div>
          <ScrollRail
            className="afisha-featured-rail"
            viewportClassName="featured-carousel"
            arrowAlign="center"
            hideScrollbar
            aria-label="Стоит увидеть"
          >
            {block.items.map((event) => (
              <Link key={event.id} href={eventHref(event)} className="featured-card">
                {event.imageUrl ? <SafeImage src={event.imageUrl} fallback={fallbackImageUrl && fallbackImageUrl !== event.imageUrl ? <SafeImage src={fallbackImageUrl} alt="" fill sizes="(max-width: 720px) 84vw, 40vw" className="object-cover" /> : null} alt="" fill sizes="(max-width: 720px) 84vw, 40vw" className="object-cover" /> : null}
                <div className="featured-card__body">
                  <span className="featured-card__tag">{event.catalogSubcategory?.title || event.category}</span>
                  <h3>{event.title}</h3>
                  {event.dateLabel ? <p>{event.dateLabel}</p> : null}
                  <div className="featured-card__foot">
                    {event.priceFrom != null ? <span className="featured-card__price"><small>Билеты</small>{formatPriceFrom(event.priceFrom)}</span> : <span />}
                    <span className="featured-card__cta">Билеты <span aria-hidden="true">→</span></span>
                  </div>
                </div>
              </Link>
            ))}
          </ScrollRail>
        </div>
      </section>
    );
  }

  if (block.type === 'EVENT_RAIL') {
    return (
      <section className="section carousel" data-afisha-block={block.type}>
        <div className="container">
          <SectionHeading title={block.title} description={`${pluralEvents(block.items.length)} в этой категории`} href={afishaCatalogHref(citySlug, { category: block.category })} />
          <div className="scroller">{block.items.map((item) => <V2EventCard key={item.id} item={item} fallbackImageUrl={fallbackImageUrl} />)}</div>
        </div>
      </section>
    );
  }

  if (block.type === 'ARTICLE_RAIL' || block.type === 'ARTICLE') {
    const articles = block.type === 'ARTICLE' ? [block.item] : block.items;
    return (
      <section className="section" data-afisha-block={block.type}>
        <div className="container">
          <SectionHeading title={block.type === 'ARTICLE' ? 'Материал редакции' : 'Из блога'} href="/blog" />
          <div className="editorial-grid">
            {articles.map((article) => (
              <Link key={article.slug} href={`/blog/${article.slug}`} className="editorial-card">
                <span className="editorial-card__image">
                <BlogCardSafeImage slug={article.slug} coverImageUrl={article.coverImageUrl} alt="" fill sizes="(max-width: 720px) 88vw, 32vw" className="object-cover" fallback={fallbackImageUrl ? <SafeImage src={fallbackImageUrl} alt="" fill sizes="(max-width: 720px) 88vw, 32vw" className="object-cover" /> : <span className="editorial-card__placeholder" aria-hidden="true" />} />
                </span>
                <span className="editorial-card__body"><span className="editorial-card__tag">{article.tag || 'Статья'}</span><strong>{article.title}</strong>{article.excerpt ? <span>{article.excerpt}</span> : null}</span>
              </Link>
            ))}
          </div>
        </div>
      </section>
    );
  }

  if (block.type === 'COLLECTION') {
    return (
      <section className="section" data-afisha-block={block.type}>
        <div className="container">
          <SectionHeading title="Подборки" href="/podborki" />
          <div className="editorial-grid">
            {block.items.map((landing) => (
              <Link key={landing.slug} href={`/podborki/${landing.slug}`} className="collection-card">
                {landing.previewImageUrl ? <SafeImage src={landing.previewImageUrl} fallback={fallbackImageUrl && fallbackImageUrl !== landing.previewImageUrl ? <SafeImage src={fallbackImageUrl} alt="" fill sizes="(max-width: 720px) 88vw, 32vw" className="object-cover" /> : null} alt="" fill sizes="(max-width: 720px) 88vw, 32vw" className="object-cover" /> : fallbackImageUrl ? <SafeImage src={fallbackImageUrl} alt="" fill sizes="(max-width: 720px) 88vw, 32vw" className="object-cover" /> : null}
                <span className="collection-card__body"><strong>{landing.title}</strong><span>{landing.events} событий</span></span>
              </Link>
            ))}
          </div>
        </div>
      </section>
    );
  }

  if (block.type === 'CITY_HUB') {
    return (
      <section className="section" data-afisha-block={block.type}>
        <div className="container">
          <SectionHeading title="Афиша по городам" href="/cities" />
          <div className="city-hub-grid">{block.items.map((city) => <Link key={city.href} href={city.href} className="city-hub-link">
            {city.previewImageUrl ? <SafeImage src={city.previewImageUrl} alt="" fill sizes="(max-width: 800px) 50vw, 30vw" className="object-cover" /> : null}
            <span className="city-hub-link__body"><strong>{city.name}</strong><span>Городской гид и события →</span></span>
          </Link>)}</div>
        </div>
      </section>
    );
  }

  if (block.type === 'PROMO_BANNER') {
    return (
      <section className="section" data-afisha-block={block.type}>
        <div className="container">
          <Link href={block.href} className="promo-banner">
            {block.imageUrl ? <SafeImage src={block.imageUrl} fallback={fallbackImageUrl ? <SafeImage src={fallbackImageUrl} alt="" fill sizes="100vw" className="object-cover" /> : null} alt="" fill sizes="100vw" className="object-cover" /> : fallbackImageUrl ? <SafeImage src={fallbackImageUrl} alt="" fill sizes="100vw" className="object-cover" /> : null}
            <span><strong>{block.title}</strong><span>{block.description}</span><b>Подробнее →</b></span>
          </Link>
        </div>
      </section>
    );
  }

  if (block.type === 'ROUTE') {
    return (
      <section className="section" data-afisha-block={block.type}>
        <div className="container">
          <SectionHeading title="Готовые маршруты" href="/my-day" />
          <div className="route-grid">
            {block.items.map((route) => (
              <Link key={route.href} href={route.href} className="route-card">
                <span className="route-card__image">
                {route.imageUrl?.startsWith('/images/blog/') ? (
                  <BlogCardSafeImage slug={route.blogSlug} coverImageUrl={route.imageUrl} alt="" fill sizes="(max-width: 540px) 100vw, (max-width: 800px) 50vw, 33vw" className="object-cover" fallback={fallbackImageUrl ? <SafeImage src={fallbackImageUrl} alt="" fill sizes="(max-width: 540px) 100vw, (max-width: 800px) 50vw, 33vw" className="object-cover" /> : null} />
                  ) : route.imageUrl?.startsWith('/images/venues/') ? (
                    <CardSafeImage src={route.imageUrl} alt="" fill sizes="(max-width: 540px) 100vw, (max-width: 800px) 50vw, 33vw" className="object-cover" fallback={fallbackImageUrl ? <SafeImage src={fallbackImageUrl} alt="" fill sizes="(max-width: 540px) 100vw, (max-width: 800px) 50vw, 33vw" className="object-cover" /> : null} />
                  ) : route.imageUrl ? (
                    <SafeImage src={route.imageUrl} fallback={fallbackImageUrl && fallbackImageUrl !== route.imageUrl ? <SafeImage src={fallbackImageUrl} alt="" fill sizes="(max-width: 540px) 100vw, (max-width: 800px) 50vw, 33vw" className="object-cover" /> : null} alt="" fill sizes="(max-width: 540px) 100vw, (max-width: 800px) 50vw, 33vw" className="object-cover" />
                  ) : null}
                  {route.imageCredit ? <small className="route-card__credit">Фото: {route.imageCredit.author} · {route.imageCredit.license}</small> : null}
                </span>
                <span className="route-card__body">
                  <span className="route-card__eyebrow">Маршрут по городу</span>
                  <strong>{route.title}</strong>
                  <b>Открыть маршрут <span aria-hidden="true">→</span></b>
                </span>
              </Link>
            ))}
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="section bottom-cta" data-afisha-block={block.type}>
      <div className="container"><div className="bottom-cta__inner"><div><h2>{block.title}</h2><p>{block.description}</p></div>{block.href ? <Link href={block.href === '/events' ? afishaCatalogHref(citySlug) : block.href} className="btn btn--white btn--lg">Перейти к поиску →</Link> : null}</div></div>
    </section>
  );
}

type Props = {
  catalog: PublicCatalogDto;
  landings?: PublicLandingDto[];
  articles?: BlogCardDto[];
  destinations?: PublicDestinationDto[];
  citySlug?: string | null;
  cityName?: string | null;
  routes?: Array<{
    id: string;
    title: string;
    blogSlug?: string;
    coverImageUrl?: string;
    coverImageCredit?: { author: string; sourceUrl?: string; license: string; licenseUrl?: string };
  }>;
  catalogUnavailable?: boolean;
  todayIso: string;
};

export function EventsV2Afisha({ catalog, landings = [], articles = [], destinations = [], citySlug = null, cityName = null, routes = [], catalogUnavailable = false, todayIso }: Props) {
  const items = catalog?.items ?? [];
  const blocks = resolveAfishaBlocks({ catalog, landings, articles, citySlug, routes });
  const cityNameGenitive = cityName ? cityToGenitive(cityName) : null;
  const fallbackImageUrl = items.find((item) => usableAfishaImage(item.imageUrl))?.imageUrl || undefined;
  const seasonal = seasonalPromo({ todayIso, citySlug, cityName, items, landings });
  const promoLandings = landings
    .filter((landing) => landing.strength === 'ready' && landing.events > 0)
    .filter((landing) => !seasonal || canonicalLandingSlug(landing.slug) !== seasonal.slug)
    .map((landing) => ({
      slug: landing.slug,
      title: landing.title,
      description: landing.subtitle || `${landing.events} событий и впечатлений`,
      href: landingCategoryHref(landing.slug, citySlug),
      imageUrl: landingPreviewImage(landing, items),
    }));
  const sectionPromoCount = Math.floor(blocks.length / 2);
  const collectionPromos: AfishaPromo[] = promoLandings.slice(0, sectionPromoCount);
  const availableImages = Array.from(new Set(items.map((item) => usableAfishaImage(item.imageUrl)).filter((image): image is string => Boolean(image))));
  const cityCollectionsHref = citySlug ? `/podborki/c/${citySlug}` : '/podborki';
  const genericCollectionPromos = [
    { title: 'Подборки для прогулок', description: 'Идеи для знакомства с городом и его событиями' },
    { title: 'Планы на выходные', description: 'Выберите впечатление под настроение и компанию' },
    { title: 'Больше интересных идей', description: 'События, места и готовые сценарии в одном разделе' },
  ];
  for (let index = collectionPromos.length; index < sectionPromoCount; index += 1) {
    const copy = genericCollectionPromos[(index - promoLandings.length) % genericCollectionPromos.length];
    collectionPromos.push({
      slug: `all-collections-${index}`,
      title: copy.title,
      description: copy.description,
      href: cityCollectionsHref,
      imageUrl: availableImages[index % Math.max(availableImages.length, 1)],
    });
  }
  const promotedSlugs = new Set(collectionPromos.slice(0, promoLandings.length).map((promo) => promo.slug));
  const blockNodes: ReactNode[] = [];
  let sectionCount = 0;
  let promoIndex = 0;
  for (const block of blocks) {
    const visibleBlock = block.type === 'COLLECTION'
      ? { ...block, items: block.items.filter((landing) => !promotedSlugs.has(landing.slug)) }
      : block;
    if (visibleBlock.type === 'COLLECTION' && visibleBlock.items.length === 0) continue;
    blockNodes.push(<EditorialBlock key={block.key} block={visibleBlock} citySlug={citySlug} fallbackImageUrl={fallbackImageUrl} />);
    sectionCount += 1;
    const promo = sectionCount % 2 === 0 ? collectionPromos[promoIndex] : undefined;
    if (promo) {
      blockNodes.push(<CollectionPromoBanner key={`collection-promo-${promo.slug}`} promo={promo} fallbackImageUrl={fallbackImageUrl} />);
      promoIndex += 1;
    }
  }

  return (
    <div className={`v2 ${fontUnbounded.variable}`}>
      <div className="showcase">
        <div className="container">
          <div className="page-head">
            <nav className="breadcrumbs"><Link href="/">Главная</Link><span>/</span><span>Афиша</span></nav>
            <div className="page-head__row">
              <div>
                <h1>{cityNameGenitive ? `Афиша ${cityNameGenitive}` : 'Афиша России'}</h1>
                <p className="page-head__meta">{pluralEvents(catalog?.total ?? items.length).trim()} · выбор редакции</p>
              </div>
              <SearchAutocomplete
                context="events"
                className="search-compact"
                inputClassName="h-10 min-w-0 flex-1 bg-transparent text-sm text-graphite outline-none placeholder:text-graphite-muted"
                cityFilter={citySlug || undefined}
                catalogFilters={{ city: citySlug || undefined }}
                catalogPath="/events"
              />
            </div>
          </div>

          <EventsDateCalendar items={items} citySlug={citySlug} todayIso={todayIso} />

          {catalogUnavailable ? <p role="status" className="catalog-unavailable">Не удалось загрузить события. Попробуйте обновить страницу позже.</p> : null}

          <AfishaDiscoveryFilters
            destinations={destinations}
            categories={catalog?.facets?.categories ?? []}
            catalogLists={catalog?.facets?.catalogLists ?? []}
            citySlug={citySlug}
            cityName={cityName}
          />

          {seasonal ? <CollectionPromoBanner promo={seasonal} fallbackImageUrl={fallbackImageUrl} /> : null}
          {blockNodes}
        </div>
      </div>
    </div>
  );
}
