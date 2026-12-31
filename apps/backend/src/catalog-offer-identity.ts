import { createHash } from 'node:crypto';

export interface CatalogOfferSelection {
  id: string;
  eventId: string;
  sourceCode: string;
  title: string | null;
  priceRub: number | null;
  oldPriceRub: number | null;
  widgetUrl: string | null;
  deeplinkUrl: string | null;
}

export interface CatalogOfferIdentity {
  eventId: string;
  offerId: string | null;
  sha256: string | null;
}

/** The same choice is made when building and independently checking a cut. */
export function catalogOfferOrder(minimum: string, prefix = ''): string {
  return `(${prefix}"priceRub" >= ${minimum}) desc nulls last, ${prefix}"priceRub" asc nulls last, ${prefix}id collate "C" asc`;
}

/** Only the provider's exact legacy official widget origin is equivalent.
 * Keep all query bytes, tokens, event targets, prices and raw witness unchanged. */
export function canonicalTcOfferUrl(sourceCode:string,url:string|null):string|null {
  const legacy='https://ticketscloud.org/v1/widgets/common?';
  return sourceCode==='TICKETSCLOUD'&&typeof url==='string'&&url.startsWith(legacy)
    ? 'https://ticketscloud.com/v1/widgets/common?'+url.slice(legacy.length) : url;
}

export function catalogOfferIdentity(eventId: string, offer?: CatalogOfferSelection): CatalogOfferIdentity {
  return {
    eventId,
    offerId: offer?.id ?? null,
    sha256: offer ? createHash('sha256').update(JSON.stringify([
      offer.eventId, offer.id, offer.sourceCode, offer.title, offer.priceRub,
      offer.oldPriceRub, canonicalTcOfferUrl(offer.sourceCode,offer.widgetUrl), canonicalTcOfferUrl(offer.sourceCode,offer.deeplinkUrl),
    ])).digest('hex') : null,
  };
}

export async function loadCatalogOfferSelections(
  db: { $queryRawUnsafe<T>(sql: string, ...params: unknown[]): PromiseLike<T> },
  eventIds: string[],
  minimum: number,
): Promise<Map<string, CatalogOfferSelection>> {
  if (!eventIds.length) return new Map();
  const offers = await db.$queryRawUnsafe<CatalogOfferSelection[]>(`
    select distinct on ("eventId")
      id, "eventId", "sourceCode"::text as "sourceCode", title, "priceRub", "oldPriceRub", "widgetUrl", "deeplinkUrl"
    from "EventOffer"
    where active = true and "eventId" = any($1::text[])
    order by "eventId", ${catalogOfferOrder('$2')}
  `, eventIds, minimum);
  return new Map(offers.map(offer => [offer.eventId, offer]));
}

export function compareCatalogOfferIdentities(
  expected: CatalogOfferIdentity[],
  current: ReadonlyMap<string, CatalogOfferSelection>,
): { status: 'PASS' | 'HOLD'; checked: number; mismatched: number } {
  const mismatched = expected.filter(record => {
    const actual = catalogOfferIdentity(record.eventId, current.get(record.eventId));
    return record.offerId !== actual.offerId || record.sha256 !== actual.sha256;
  }).length;
  return { status: expected.length && !mismatched ? 'PASS' : 'HOLD', checked: expected.length, mismatched };
}
export interface CatalogOfferCaptureRow {
  catalogOffers?: { eventId: string; offer: CatalogOfferSelection | null }[];
}

/** Only the concrete physical events represented in the final snapshot are exported.
 * Missing capture, duplicate membership, an ambiguous offer, or malformed SQL data
 * are not interpreted as "no selected offer". Null must be an explicit SQL result. */
export function buildCatalogOfferIdentities(
  rows: readonly CatalogOfferCaptureRow[],
  sessions: readonly { id: string; groupEventIds?: string[] }[],
): CatalogOfferIdentity[] {
  const publishedIds = new Set<string>();
  for (const { id, groupEventIds } of sessions) {
    const members = groupEventIds === undefined ? [id] : groupEventIds;
    if (typeof id !== 'string' || !id.trim() || !Array.isArray(members) || !members.includes(id))
      throw new Error('CATALOG_OFFER_GROUP_REPRESENTATIVE');
    for (const member of members) {
      if (typeof member !== 'string' || !member.trim() || publishedIds.has(member))
        throw new Error('CATALOG_OFFER_GROUP_MEMBERSHIP');
      publishedIds.add(member);
    }
  }
  const identities = new Map<string, CatalogOfferIdentity>();
  for (const row of rows) {
    if (!Array.isArray(row.catalogOffers)) throw new Error('CATALOG_OFFER_CAPTURE_MISSING');
    for (const { eventId, offer } of row.catalogOffers) {
      if (!publishedIds.has(eventId)) continue;
      if (identities.has(eventId)) throw new Error('CATALOG_OFFER_CAPTURE_DUPLICATE');
      if (offer !== null && (!offer || offer.eventId !== eventId || !offer.id || !offer.sourceCode ||
          ![offer.title, offer.widgetUrl, offer.deeplinkUrl].every(v => v === null || typeof v === 'string') ||
          ![offer.priceRub, offer.oldPriceRub].every(v => v === null || Number.isSafeInteger(v)))) {
        throw new Error('CATALOG_OFFER_CAPTURE_INVALID');
      }
      identities.set(eventId, catalogOfferIdentity(eventId, offer ?? undefined));
    }
  }
  if (identities.size !== publishedIds.size) throw new Error('CATALOG_OFFER_CAPTURE_INCOMPLETE');
  return [...identities.values()].sort((a, b) => a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0);
}
