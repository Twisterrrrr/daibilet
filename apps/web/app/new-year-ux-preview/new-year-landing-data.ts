import { LANDING_CITY_SLUGS } from '@/lib/landing-city';
import { citySlug as cityToSlug } from '@/lib/routes';
import { normalizeKnownCitySlug } from '@/lib/landing-routes';
import { resolveLandingRegionName } from '@/lib/landing-region';
import { cache } from 'react';
import { buildNewYearPreviewData, buildPreparedThematicPreviewData, prepareThematicPreviewSource } from './preview-data';

type PreviewData = Awaited<ReturnType<typeof buildNewYearPreviewData>>;

export type NewYearLandingGeo = { city: string | null; region: string | null };

export const loadNewYearLandingData = cache(async (geoSlug?: string | null): Promise<{
  allData: PreviewData;
  data: PreviewData;
  geo: NewYearLandingGeo;
} | null> => {
  const source = await prepareThematicPreviewSource('new-year');
  const allData = buildPreparedThematicPreviewData(source);
  if (!geoSlug) return { allData, data: allData, geo: { city: null, region: null } };

  const normalizedGeoSlug = normalizeKnownCitySlug(geoSlug);
  if (!normalizedGeoSlug) return null;

  const city = allData.facets.cities.find((item) =>
    item.name && item.name !== 'Вся Россия' && normalizeKnownCitySlug(cityToSlug({ name: item.name })) === normalizedGeoSlug,
  );
  const knownCityName = city?.name || Object.entries(LANDING_CITY_SLUGS).find(([slug]) =>
    normalizeKnownCitySlug(slug) === normalizedGeoSlug,
  )?.[1] || null;
  if (knownCityName) {
    return {
      allData,
      data: buildPreparedThematicPreviewData(source, { city: knownCityName }),
      geo: { city: knownCityName, region: null },
    };
  }

  const regionFacet = allData.facets.regions.find((item) =>
    item.name && normalizeKnownCitySlug(cityToSlug({ name: item.name })) === normalizedGeoSlug,
  );
  const knownRegionName = regionFacet?.name || resolveLandingRegionName(normalizedGeoSlug);
  if (knownRegionName) {
    return {
      allData,
      data: buildPreparedThematicPreviewData(source, { region: knownRegionName }),
      geo: { city: null, region: knownRegionName },
    };
  }
  return null;
});
