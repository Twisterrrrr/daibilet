/** Link only a catalogue-confirmed, indexable EventPage, never a physical slot. */
export function canonicalLandingEventHref(event: {
  eventPageSlug?: string | null;
  eventPageIndexableSlug?: string | null;
}) {
  const slug = event.eventPageIndexableSlug;
  if (!slug || slug !== event.eventPageSlug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return null;
  return `/events/${slug}`;
}

export function isNewYearLandingLinkPilot(canonicalPath: string): boolean {
  return canonicalPath === '/novyj-god/saint-petersburg' || canonicalPath === '/novyj-god/kaliningrad';
}
