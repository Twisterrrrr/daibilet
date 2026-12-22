import { cache } from 'react';
import { eventPagePreparedOrLegacy, readEventPagePrepared } from './eventpage-prepared-reader.mjs';

type Prepared = NonNullable<Awaited<ReturnType<typeof readEventPagePrepared>>>;

const readForRender = cache(async () => readEventPagePrepared({
  authorityPath: process.env.DAIBILET_EVENTPAGE_PREPARED_AUTHORITY,
  bundleDir: process.env.DAIBILET_EVENTPAGE_PREPARED_DIR,
}));

const readVerifiedReserve = cache(async () => readEventPagePrepared({
  authorityPath: process.env.DAIBILET_EVENTPAGE_ROOT404_RESERVE_AUTHORITY,
  bundleDir: process.env.DAIBILET_EVENTPAGE_ROOT404_RESERVE_DIR,
}));
const reserveEnabled = () => process.env.DAIBILET_EVENTPAGE_PREPARED_ROOT404_DIRECTORY === '1' &&
  process.env.DAIBILET_EVENTPAGE_PREPARED_SURFACES === '1';
const readScopedDirectory = async () =>
  (await readForRender())?.destinations ?? (await readVerifiedReserve())?.destinations ?? [];

/** Cold/missing prepared states degrade only this chrome/recovery decoration. */
export function readEventPageSurface<K extends keyof Prepared>(
  scope: 'event-page' | 'root-not-found' | undefined,
  field: K,
  legacy: () => Promise<Prepared[K]>,
): Promise<Prepared[K]> {
  if (scope === 'root-not-found') {
    if (field !== 'destinations' || !reserveEnabled()) return legacy();
    return readScopedDirectory() as Promise<Prepared[K]>;
  }
  if (scope === 'event-page' && field === 'destinations' && reserveEnabled()) return readScopedDirectory() as Promise<Prepared[K]>;
  return eventPagePreparedOrLegacy({
    enabled: process.env.DAIBILET_EVENTPAGE_PREPARED_SURFACES === '1',
    scope,
    field,
    prepared: readForRender,
    legacy,
  });
}
