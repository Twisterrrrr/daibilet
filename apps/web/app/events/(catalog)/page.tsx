import type { Metadata } from 'next';
import { EventsCatalogDocument } from '@/components/EventsCatalogDocument';
import { buildEventsCatalogMetadata } from '@/lib/seo-events-catalog-meta';

export const revalidate = 300;

export async function generateMetadata(): Promise<Metadata> {
  return buildEventsCatalogMetadata({});
}

export default function EventsCatalogPage() {
  return <EventsCatalogDocument />;
}
