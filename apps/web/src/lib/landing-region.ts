import { citySlug } from './routes';
import { listLandingRegionNames } from './landing-city-geo';

const REGION_NAMES = listLandingRegionNames();

export function resolveLandingRegionName(regionSlug?: string | null): string | null {
  const key = String(regionSlug || '').trim().toLowerCase();
  if (!key) return null;
  return REGION_NAMES.find((name) => citySlug({ name }) === key) || null;
}
