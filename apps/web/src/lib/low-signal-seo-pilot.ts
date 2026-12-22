// One reversible pilot, not a general override. Remove after migration acceptance.
export const LOW_SIGNAL_LEGACY = 'low-signal-dubstep-night-6b25b3638b3535858bfc5f29';
export const LOW_SIGNAL_STABLE = 'low-signal-dubstep-night-sankt-peterburg';
export const LOW_SIGNAL_LEGACY_PATH = `/events/${LOW_SIGNAL_LEGACY}`;

export function lowSignalSeoPilotEnabled() {
  return process.env.DAIBILET_LOW_SIGNAL_KEEP_LEGACY_SEO === '1';
}

export function isLowSignalLegacyPair(legacy: unknown, stable: unknown) {
  return legacy === LOW_SIGNAL_LEGACY && stable === LOW_SIGNAL_STABLE;
}

export function lowSignalPilotSitemapSlug(input: {
  slug?: string | null;
  id?: string | null;
  eventPageIndexableSlug?: string | null;
  seoImportPending?: boolean | null;
}, enabled = lowSignalSeoPilotEnabled()) {
  if (enabled && input.seoImportPending !== true && isLowSignalLegacyPair(input.slug, input.eventPageIndexableSlug)) return LOW_SIGNAL_LEGACY;
  return input.eventPageIndexableSlug || input.slug || input.id;
}
