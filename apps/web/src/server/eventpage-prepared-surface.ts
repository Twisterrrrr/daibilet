import { cache } from 'react';
import { eventPagePreparedOrLegacy, readEventPagePrepared } from './eventpage-prepared-reader.mjs';

type Prepared = NonNullable<Awaited<ReturnType<typeof readEventPagePrepared>>>;

const readForRender = cache(async () => readEventPagePrepared({
  authorityPath: process.env.DAIBILET_EVENTPAGE_PREPARED_AUTHORITY,
  bundleDir: process.env.DAIBILET_EVENTPAGE_PREPARED_DIR,
}));

/** Cold/missing prepared states degrade only this chrome/recovery decoration. */
export function readEventPageSurface<K extends keyof Prepared>(
  scope: 'event-page' | undefined,
  field: K,
  legacy: () => Promise<Prepared[K]>,
): Promise<Prepared[K]> {
  return eventPagePreparedOrLegacy({
    enabled: process.env.DAIBILET_EVENTPAGE_PREPARED_SURFACES === '1',
    scope,
    field,
    prepared: readForRender,
    legacy,
  });
}