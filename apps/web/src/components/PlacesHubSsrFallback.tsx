import Link from 'next/link';

import { VenueCatalogPageSkeleton } from '@/components/VenueCatalogSkeletons';
import type { VenueCatalogFeedPage } from '@/lib/venue-catalog-feed';
import { venueHref } from '@/lib/routes';

/** Search-param controls may client-render; keep the first venue page crawlable. */
export function PlacesHubSsrFallback({
  page,
  family = 'institution',
}: {
  page: VenueCatalogFeedPage;
  family?: 'institution' | 'location' | 'all';
}) {
  if (!page.venues.length) return <VenueCatalogPageSkeleton family={family === 'location' ? 'location' : 'institution'} />;

  const title = family === 'location' ? 'Локации' : family === 'institution' ? 'Площадки' : 'Места';
  const heading = family === 'all' ? 'Места России' : title;
  const description = family === 'all'
    ? 'Места для посещения, события и маршруты по городам России'
    : `${title}: события, билеты и маршруты`;

  return (
    <main className="container-page py-8" data-ssr-places-catalog>
      <h2 className="font-display text-3xl font-bold text-slate-950">{heading}</h2>
      <p className="mt-2 text-sm text-slate-600">{description}</p>
      <ul className="catalog-card-grid mt-8">
        {page.venues.map((venue) => (
          <li key={venue.id} className="min-w-0">
            <Link
              href={venueHref(venue)}
              className="block h-full rounded-2xl border border-slate-200 bg-white p-5 hover:border-slate-300"
            >
              <h2 className="font-semibold text-slate-950">{venue.name}</h2>
              {venue.city ? <p className="mt-2 text-sm text-slate-600">{venue.city}</p> : null}
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
