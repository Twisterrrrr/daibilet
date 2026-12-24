import type { PublicEventPageDto, PublicPdpDocumentDto } from '@daibilet/contracts/public';

type ClientEditorialPage = Pick<NonNullable<PublicEventPageDto['eventPage']>, 'slug' | 'title' | 'seoH1' | 'heroImageUrl'>;

export type EventPageClientPayload = Omit<PublicEventPageDto, 'eventPage'> & { eventPage: ClientEditorialPage | null };

/** Pass identity and purchase data to the client, not the editorial document. */
export function toEventPageClientPayload(payload: PublicEventPageDto): EventPageClientPayload {
  const page = payload.eventPage;
  // The public API response was already parsed from JSON. Reuse its plain data
  // rather than serializing and parsing the full client purchase payload again.
  return {
    generatedAt: payload.generatedAt,
    event: payload.event,
    eventPage: page ? {
      slug: page.slug,
      title: page.title,
      seoH1: page.seoH1,
      ...(page.heroImageUrl !== undefined ? { heroImageUrl: page.heroImageUrl } : {}),
    } : null,
    ...(payload.eventPageRoute !== undefined ? { eventPageRoute: payload.eventPageRoute } : {}),
    ...(payload.sessionsOffset !== undefined ? { sessionsOffset: payload.sessionsOffset } : {}),
    ...(payload.sessionsNextOffset !== undefined ? { sessionsNextOffset: payload.sessionsNextOffset } : {}),
    ...(payload.sessionsHasMore !== undefined ? { sessionsHasMore: payload.sessionsHasMore } : {}),
    requestedSessionContext: payload.requestedSessionContext ?? null,
    sessions: payload.sessions ?? [],
    offers: payload.offers ?? [],
    ticketPrices: payload.ticketPrices ?? [],
    purchaseOptions: payload.purchaseOptions ?? [],
    related: payload.related ?? [],
    peerEvents: payload.peerEvents ?? [],
    landings: payload.landings ?? [],
    stats: payload.stats ?? { sessions: 0 },
  };
}

/** EventPage renders only gallery and facts in the supplemental PDP block. */
export function toEventPageExtrasDocument(content: PublicPdpDocumentDto['content']): PublicPdpDocumentDto {
  return {
    variant: 'event',
    content: {
      gallery: content.gallery?.map(({ url, alt, caption, credit }) => ({ url, alt, caption, credit })),
      facts: content.facts?.map(({ label, value }) => ({ label, value })),
    },
  };
}
