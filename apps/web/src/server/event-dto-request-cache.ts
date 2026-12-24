import { cache } from 'react';

export function normalizeEventSlug(slug: string): string {
  try {
    return decodeURIComponent(String(slug || '').trim());
  } catch {
    return String(slug || '').trim();
  }
}

/** React's server dispatcher owns this cache for a render, not for the Node process. */
export function cacheEventDtoRead<T>(read: (normalizedSlug: string) => Promise<T>): (slug: string) => Promise<T> {
  const memoized = cache(read);
  return (slug: string) => memoized(normalizeEventSlug(slug));
}
