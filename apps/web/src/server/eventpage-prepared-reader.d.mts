import type { PublicCatalogListItemDto, PublicDestinationDto } from '@daibilet/contracts/public';

type Prepared = {
  destinations: PublicDestinationDto[];
  recommendations: PublicCatalogListItemDto[];
};
type Read = (path: string, maxBytes: number) => Promise<Buffer>;
export function parseEventPagePreparedAuthority(raw: string | Buffer): object;
export function readEventPagePrepared(options?: {
  authorityPath?: string;
  bundleDir?: string;
  now?: () => number;
  read?: Read;
}): Promise<Prepared | null>;
export function eventPagePreparedOrLegacy<K extends keyof Prepared>(input: {
  enabled: boolean;
  scope?: string;
  field: K;
  prepared: () => Promise<Prepared | null>;
  legacy: () => Promise<Prepared[K]>;
}): Promise<Prepared[K]>;