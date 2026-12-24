export type PublicCatalogExclusionFields = {
  title?: string | null;
  slug?: string | null;
  venue?: string | null;
  venueSlug?: string | null;
  groupKey?: string | null;
};

const HARRY_POTTER_MUSEUM_NAME_RE = /музе[йяеию]\s+гарри\s+поттер(?:а)?/iu;
const HARRY_POTTER_MUSEUM_SLUG_RE =
  /muze[ijy][-_\s]*garri[-_\s]*potter|harry[-_\s]*potter[-_\s]*museum|museum[-_\s]*(?:of[-_\s]*)?harry[-_\s]*potter/iu;

/**
 * Admission products for this museum are venue tickets, not dated events.
 * Keep their detail URLs available, but omit them from event listings and facets.
 */
export function isPublicCatalogExcludedMuseumAdmission(
  session: PublicCatalogExclusionFields,
): boolean {
  const groupParts = String(session.groupKey || '').trim().toLowerCase().split('|');
  // The merged EventPage is the single event-listing card for the Potter museum.
  // Exclude the individual admission/slot records, but keep that canonical group.
  if (groupParts[0] === 'merge' && groupParts[1] === 'harry-potter-spb') return false;

  const displayIdentity = [session.title, session.venue]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .join('\n');
  if (HARRY_POTTER_MUSEUM_NAME_RE.test(displayIdentity)) return true;

  const slugIdentity = [session.slug, session.venueSlug]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .join('\n');
  if (HARRY_POTTER_MUSEUM_SLUG_RE.test(slugIdentity)) return true;

  return String(session.groupKey || '').trim().toLowerCase() === 'harry-potter-spb';
}


/**
 * Env-free part of the temporary HP combo switch: the row matches the hidden
 * merge group. Precomputed into the generation row so a request checks one
 * boolean instead of calling `process.env` per row.
 */
export function isHpComboListingExcluded(session: PublicCatalogExclusionFields & { venueId?: string | null }): boolean {
  const [kind, key] = String(session.groupKey || '').trim().toLowerCase().split('|');
  return kind === 'merge' && key === 'harry-potter-spb' && session.venueId === 'venue_683e8e0935b8fc7a60f565d3';
}

export function isTemporaryHpComboListingExcluded(session: PublicCatalogExclusionFields & { venueId?: string | null }): boolean {
  if (process.env.DAIBILET_TEMP_HIDE_HP_COMBO !== "1") return false;
  return isHpComboListingExcluded(session);
}
