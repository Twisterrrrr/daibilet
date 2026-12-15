import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';

import { EventsCatalogDocument, type EventsCatalogSearchParams } from '@/components/EventsCatalogDocument';
import { EVENTS_FILTERED_REWRITE_HEADER } from '@/lib/events-filtered-dispatch';
import { buildEventsCatalogMetadata } from '@/lib/seo-events-catalog-meta';

export async function generateMetadata(): Promise<Metadata> {
  return buildEventsCatalogMetadata({});
}

export default async function InternalEventsCatalogPage({
  searchParams,
}: {
  searchParams: Promise<EventsCatalogSearchParams>;
}) {
  if ((await headers()).get(EVENTS_FILTERED_REWRITE_HEADER) !== '1') notFound();
  return <EventsCatalogDocument queryParams={await searchParams} />;
}
