/** Stable editorial priority for the main collections shown across the site. */
const LANDING_CATALOG_PRIORITY = ['new-year', 'concerts-genre', 'family-kids'] as const;

/** Keep the three priority themes at the start; preserve source order for everything else. */
export function orderLandingCatalogItems<T extends { slug: string }>(items: readonly T[]): T[] {
  if (items.length < 2) return [...items];

  const bySlug = new Map(items.map((item) => [item.slug, item]));
  const priority = LANDING_CATALOG_PRIORITY
    .map((slug) => bySlug.get(slug))
    .filter((item): item is T => item !== undefined);
  const prioritySlugs = new Set(priority.map((item) => item.slug));

  return [...priority, ...items.filter((item) => !prioritySlugs.has(item.slug))];
}
