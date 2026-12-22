import Link from 'next/link';

import { EventCard } from '@/components/EventCard';
import { selectEventsCatalogSsrItems } from '@/components/EventsCatalogSsrFallback';
import { SectionPageHero } from '@/components/PageBreadcrumbs';
import { catalogIntentPath, formatIntentSeoBody, listCatalogIntents, type CatalogIntentDefinition } from '@/lib/catalog-intent-routes';
import { sanitizeEventHtml } from '@/lib/event-description-format';
import { pluralEvents } from '@/lib/format';
import { cityHref } from '@/lib/routes';
import { buildWeekendBlockHeading } from '@/lib/weekend-seo';
import type { WeekendBlock, WeekendCollection } from '@/server/weekend-collection';

/**
 * Two-block «На выходных» landing: «эти выходные» and «следующие выходные».
 * Reuses the catalog cards (real `/events/{slug}` links in SSR) and the intent
 * breadcrumbs/sibling chips; no second catalog view is introduced.
 */
export function WeekendCollectionView({
  intent,
  citySlug,
  cityName,
  catalogCity,
  collection,
  heroTitle,
  heroDescription,
  seoText,
}: {
  intent: CatalogIntentDefinition;
  /** Public URL slug (SEO path canon) for links and breadcrumbs. */
  citySlug?: string | null;
  cityName?: string | null;
  /** City key accepted by `/api/public/events?city=`. */
  catalogCity?: string | null;
  collection: WeekendCollection;
  heroTitle: string;
  heroDescription: string;
  /** Optional DB customText (HTML) below the blocks. */
  seoText?: string | null;
}) {
  const siblings = listCatalogIntents().filter((item) => item.intent !== intent.intent);
  const cityHubSlug = catalogCity || citySlug || '';
  const crumbs = [
    { label: 'Главная', href: '/' },
    { label: 'Подборки', href: '/podborki' },
    ...(citySlug && cityName
      ? [{ label: cityName, href: cityHref({ name: cityName, slug: cityHubSlug }) }]
      : []),
    { label: intent.label },
  ];
  const eventsCount = collection.current.total + collection.next.total;
  const seoBody = formatIntentSeoBody(intent, { cityName, eventsCount });
  const blocks: WeekendBlock[] = [collection.current, collection.next];
  const emptyCopy: Record<string, string> = {
    current: 'На эти выходные событий пока нет.',
    next: 'На следующие выходные события ещё не добавлены.',
  };

  return (
    <>
      <SectionPageHero breadcrumbs={crumbs} title={heroTitle} description={heroDescription}>
        {siblings.length ? (
          <div className="mt-4 flex flex-wrap gap-2">
            {siblings.map((item) => (
              <Link
                key={item.intent}
                href={catalogIntentPath(item.intent, citySlug)}
                className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:border-primary/40 hover:text-primary-700"
              >
                {item.label}
              </Link>
            ))}
          </div>
        ) : null}
      </SectionPageHero>
      <div className="container-page py-8" data-weekend-landing>
        {blocks.map((block, blockIndex) => {
          const heading = buildWeekendBlockHeading(block.window, block.window.key);
          const items = selectEventsCatalogSsrItems(block.items);
          const headingId = `weekend-block-${block.window.key}`;
          return (
            <section
              key={block.window.key}
              aria-labelledby={headingId}
              data-weekend-block={block.window.key}
              data-weekend-range={`${block.window.startDay}..${block.window.endDay}`}
              className={blockIndex ? 'mt-12 border-t border-slate-200 pt-10' : undefined}
            >
              <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase text-primary-700">
                    {block.window.key === 'current' ? 'Ближайшие выходные' : 'Следующие выходные'}
                  </p>
                  <h2 id={headingId} className="mt-1 font-display text-xl font-bold text-graphite sm:text-2xl">
                    {heading}
                  </h2>
                </div>
                <p className="text-sm text-graphite-muted">
                  {block.total > 0 ? pluralEvents(block.total) : 'пока пусто'}
                </p>
              </div>

              {items.length ? (
                <ul className="catalog-card-grid">
                  {items.map((session, index) => (
                    <li key={`${session.id}-${block.window.key}`} className="min-w-0">
                      <EventCard session={session} compact catalogDense imagePriority={blockIndex === 0 && index < 4} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p
                  data-weekend-empty={block.window.key}
                  className="rounded-lg border border-slate-200 bg-white px-5 py-8 text-center text-sm text-graphite-muted"
                >
                  {emptyCopy[block.window.key]}
                </p>
              )}

              <p className="mt-4 text-sm">
                <Link href={block.href} className="font-semibold text-primary-700 hover:underline">
                  Все события на {block.window.label}
                </Link>
              </p>
            </section>
          );
        })}

        <section className="mt-12 max-w-3xl border-t border-slate-200 pt-10">
          <h2 className="text-xl font-bold text-slate-900">О подборке</h2>
          <p className="mt-4 text-sm leading-7 text-slate-600">{seoBody}</p>
          {seoText ? (
            <div
              className="prose prose-slate mt-6 max-w-none text-sm leading-relaxed text-slate-600"
              dangerouslySetInnerHTML={{ __html: sanitizeEventHtml(seoText) }}
            />
          ) : null}
          <p className="mt-4 text-sm text-slate-500">
            Нужен другой горизонт дат?{' '}
            <Link href="/events" className="font-semibold text-primary-700 hover:underline">
              Открыть все события
            </Link>
            .
          </p>
        </section>
      </div>
    </>
  );
}
