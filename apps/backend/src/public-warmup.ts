export interface PublicWarmupFlags {
  catalog: boolean;
  city: boolean;
  event: boolean;
  venue: boolean;
}

export interface PublicWarmupDependencies {
  flags: PublicWarmupFlags;
  buildCatalog: () => Promise<unknown>;
  buildDestinations: () => Promise<unknown>;
  buildVenues: () => Promise<unknown>;
}

export interface PublicWarmupResult {
  reason: string;
  elapsedMs: number;
  events: number;
  catalogWarmed: boolean;
  destinationsWarmed: boolean;
  venuesWarmed: boolean;
}

export function createPublicReadStackWarmer(
  deps: PublicWarmupDependencies,
): (reason: string) => Promise<PublicWarmupResult | null> {
  return async (reason: string) => {
    const startedAt = Date.now();
    // These list routes are always typed, independent of the PDP feature flags.
    const catalog = await deps.buildCatalog();
    await deps.buildVenues();
    if (deps.flags.city) await deps.buildDestinations();
    const events = catalog && typeof catalog === 'object' && 'total' in catalog
      ? Number((catalog as { total?: unknown }).total) || 0
      : 0;
    return {
      reason,
      elapsedMs: Date.now() - startedAt,
      events,
      catalogWarmed: true,
      destinationsWarmed: deps.flags.city,
      venuesWarmed: true,
    };
  };
}
