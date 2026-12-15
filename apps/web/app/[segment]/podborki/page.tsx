import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import '@/lib/env';
import {
  PODBORKI_HUB_SEO,
  resolvePodborkiCityMetaPilot,
} from '@/lib/podborki-city-seo';
import { buildShareMetadata, canonicalHref, ensureSeoDescription, pageTitle } from '@/lib/seo-meta';
import {
  PodborkiCatalogSurface,
  resolvePodborkiCatalogSurfaceSeo,
} from '@/server/podborki-catalog-surface';

export const revalidate = 600;

type PageProps = {
  params: Promise<{ segment: string }>;
};

async function resolveCityParam(params: PageProps['params']) {
  const { segment } = await params;
  const city = resolvePodborkiCityMetaPilot(segment);
  if (!city) notFound();
  return city;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const city = await resolveCityParam(params);
  const seo = await resolvePodborkiCatalogSurfaceSeo({ rawCity: city.citySlug });
  const title = pageTitle(seo.title);
  const description = ensureSeoDescription(seo.description, PODBORKI_HUB_SEO.description);
  return {
    title,
    description,
    alternates: { canonical: canonicalHref(seo.canonicalPath) },
    robots: seo.robots,
    ...buildShareMetadata({
      title: `${title} | Дайбилет`,
      description,
      path: seo.canonicalPath,
    }),
  };
}

export default async function CityPodborkiPage({ params }: PageProps) {
  const city = await resolveCityParam(params);
  const seo = await resolvePodborkiCatalogSurfaceSeo({ rawCity: city.citySlug });
  return <PodborkiCatalogSurface seo={seo} />;
}
