/**
 * Podborki editorial hero roles.
 * Prefer Landing.layoutVariant from DB when catalog exposes it; else slug allowlist + events fallback.
 */
import { isLandingOffSeason } from '@/lib/landing-season';

export const PODBORKI_HERO_FEATURED = 'HERO_FEATURED' as const;
export const PODBORKI_HERO_TRENDING = 'HERO_TRENDING' as const;

/**
 * Season / city pins beat DB HERO_FEATURED and national defaults.
 * Moscow City Day must win over river-cruises / museums when present and in season.
 */
export const PODBORKI_SEASON_FEATURED_SLUGS = ['new-year', 'moscow-city-day'] as const;

/** Seed / fallback featured slugs (synced with migration 20260724020000). */
export const PODBORKI_FEATURED_SLUGS = ['river-cruises', 'bridges-night'] as const;

export const PODBORKI_TRENDING_SLUGS = [
  'moscow-city-day',
  'concerts-genre',
  'family-kids',
  'standup',
  'bus-tours',
  'moscow-dinner-boat',
] as const;

/** Never auto-promote as podborki hero when a season pin is available. */
const WINTER_TOP_SLUGS = ['new-year', 'concerts-genre', 'family-kids'] as const;

const PODBORKI_HERO_DEMOTE_SLUGS = new Set(['moscow-museums']);

export type PodborkiHeroItem = {
  slug: string;
  title: string;
  subtitle?: string | null;
  events: number;
  priceFrom?: number | null;
  layoutVariant?: string | null;
};

function isSeasonFeaturedPin(slug: string, now = new Date()): boolean {
  if (!(PODBORKI_SEASON_FEATURED_SLUGS as readonly string[]).includes(slug)) return false;
  return !isLandingOffSeason(slug, now);
}

function isEligibleForTop(item: PodborkiHeroItem, now: Date): boolean {
  return item.events > 0 && !isLandingOffSeason(item.slug, now);
}
function pickWinterPriorities<T extends PodborkiHeroItem>(items: T[], now: Date): T[] {
  if (isLandingOffSeason('new-year', now)) return [];
  return WINTER_TOP_SLUGS.flatMap((slug) => {
    const item = items.find((entry) => entry.slug === slug && isEligibleForTop(entry, now));
    return item ? [item] : [];
  });
}

export function pickPodborkiFeatured(items: PodborkiHeroItem[], now = new Date()): PodborkiHeroItem | null {
  if (!items.length) return null;
  const winterPriority = pickWinterPriorities(items, now)[0];
  if (winterPriority) return winterPriority;
  const eligible = items.filter((item) => item.slug !== 'new-year' && isEligibleForTop(item, now));
  const seasonPin = eligible.find((item) => isSeasonFeaturedPin(item.slug, now));
  if (seasonPin) return seasonPin;
  const flagged = eligible.find(
    (item) =>
      item.layoutVariant === PODBORKI_HERO_FEATURED && !PODBORKI_HERO_DEMOTE_SLUGS.has(item.slug),
  );
  if (flagged) return flagged;
  const bySlug = eligible.find((item) => (PODBORKI_FEATURED_SLUGS as readonly string[]).includes(item.slug));
  if (bySlug) return bySlug;
  return (
    [...eligible]
      .filter((item) => !PODBORKI_HERO_DEMOTE_SLUGS.has(item.slug))
      .sort((a, b) => b.events - a.events)[0] ??
    [...eligible].sort((a, b) => b.events - a.events)[0] ??
    null
  );
}

export function pickPodborkiTrending(
  items: PodborkiHeroItem[],
  featuredSlug?: string | null,
  limit = 5,
  now = new Date(),
): PodborkiHeroItem[] {
  const rest = items.filter((item) =>
    item.slug !== featuredSlug &&
    isEligibleForTop(item, now),
  );
  const priorities = pickWinterPriorities(rest, now);
  const seen = new Set(priorities.map((item) => item.slug));
  const remaining = rest.filter((item) => !seen.has(item.slug));
  const flagged = remaining.filter((item) => item.layoutVariant === PODBORKI_HERO_TRENDING);
  const bySlug = remaining.filter((item) => (PODBORKI_TRENDING_SLUGS as readonly string[]).includes(item.slug));
  const ordered = [...bySlug]
      .sort((a, b) => {
        const aPin = isSeasonFeaturedPin(a.slug, now) ? 0 : 1;
        const bPin = isSeasonFeaturedPin(b.slug, now) ? 0 : 1;
        if (aPin !== bPin) return aPin - bPin;
        const aPriority = PODBORKI_TRENDING_SLUGS.indexOf(a.slug as (typeof PODBORKI_TRENDING_SLUGS)[number]);
        const bPriority = PODBORKI_TRENDING_SLUGS.indexOf(b.slug as (typeof PODBORKI_TRENDING_SLUGS)[number]);
        if (aPriority !== bPriority) return aPriority - bPriority;
        return b.events - a.events;
      })
  const fallback = flagged.length ? flagged : ordered.length ? ordered : [...remaining]
    .filter((item) => !PODBORKI_HERO_DEMOTE_SLUGS.has(item.slug))
    .sort((a, b) => b.events - a.events);
  return [...priorities, ...fallback].slice(0, limit);
}

/** The holiday is both the hero and the first numbered slot. Other heroes stay unique. */
export function pickPodborkiRankedList(
  items: PodborkiHeroItem[],
  featured: PodborkiHeroItem | null,
  limit = 5,
  now = new Date(),
): PodborkiHeroItem[] {
  if (limit <= 0) return [];
  if (featured?.slug !== 'new-year') return pickPodborkiTrending(items, featured?.slug, limit, now);
  return [featured, ...pickPodborkiTrending(items, featured.slug, limit - 1, now)];
}
