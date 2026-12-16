export type PreparedEventImage = { small: string; large: string };
export type PreparedEventImages = Record<string, PreparedEventImage>;

export function selectPreparedEventImages(
  manifest: unknown,
  cards: readonly {id: string; source: string | null}[],
): PreparedEventImages {
  const result: PreparedEventImages = {};
  if (!manifest || typeof manifest !== 'object') return result;
  const entries = manifest as Record<string, {source?: string; variants?: Record<string, unknown>}>;
  for (const {id, source} of cards.slice(0, 9)) {
    if (!source || !Object.prototype.hasOwnProperty.call(entries, id)) continue;
    const entry = entries[id];
    if (entry?.source !== source) continue;
    const small = entry.variants?.['320'];
    const large = entry.variants?.['640'];
    if (typeof small !== 'string' || typeof large !== 'string') continue;
    if (!/^\/(?:images\/events\/prepared|_next\/static\/daibilet-event-previews)\/[a-f0-9]{64}-320\.webp$/.test(small)) continue;
    if (large !== small.replace(/-320\.webp$/, '-640.webp')) continue;
    result[source] = { small, large };
  }
  return result;
}
