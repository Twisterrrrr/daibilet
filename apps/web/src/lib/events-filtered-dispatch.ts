export const EVENTS_FILTERED_INTERNAL_PATH = '/internal-events-catalog';
export const EVENTS_FILTERED_REWRITE_HEADER = 'x-daibilet-events-filtered';

export function isInternalEventsPath(pathname: string): boolean {
  try {
    return decodeURIComponent(pathname).replace(/\/$/, '') === EVENTS_FILTERED_INTERNAL_PATH;
  } catch {
    return false;
  }
}

const DATES = ['date', 'from', 'to', 'dateFrom', 'dateTo'];

export function shouldRenderFilteredEvents(method: string, query: URLSearchParams): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  const city = query.get('city')?.trim().toLowerCase();
  return Boolean((city && city !== 'all') || DATES.some((key) => query.get(key)?.trim()));
}
