import type { PublicDestinationDto } from '@daibilet/contracts/public';

export type PublicDestinationsPayload = {
  generatedAt?: string;
  complete?: boolean;
  destinations: PublicDestinationDto[];
};

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

export function requireUsableDestinations(payload: unknown): PublicDestinationsPayload {
  // Older API revisions return HTTP 200 + [] when the cold source times out.
  // An empty index is authoritative only if the producer says it is complete.
  if (!record(payload) || !Array.isArray(payload.destinations) ||
      (payload.complete !== undefined && typeof payload.complete !== 'boolean') ||
      payload.complete === false ||
      (payload.destinations.length === 0 && payload.complete !== true) ||
      !payload.destinations.every((row: unknown) =>
        record(row) && typeof row.name === 'string' && row.name.trim() !== '' &&
        (row.type === 'city' || row.type === 'region') &&
        [row.slug, row.sourceSlug].every((key) => key == null || typeof key === 'string'),
      )) {
    throw new Error('Destination index is temporarily unavailable or incomplete');
  }
  return payload as PublicDestinationsPayload;
}
