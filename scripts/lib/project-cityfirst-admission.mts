import { valueHash, assertPlacesListExtension } from '../../apps/backend/src/places-list-admission.mjs';

/**
 * The reviewed bytes establish the cut, but cannot establish current Media
 * rights or a session-scoped widget binding for this publication.
 */
export function projectCityFirstWithoutUnverifiedActions(dto: Record<string, any>) {
  const sessions = dto.sessions.map(({
    imageUrl, widgetPayload, widgetProvider, upcomingSlots, ...session
  }: Record<string, any>) => {
    const actions = session.offerSourceCode === 'MANUAL' && session.purchaseMode === 'redirect' ? {} : {
      purchaseUrl: null, widgetUrl: null, deeplinkUrl: null, purchaseReady: false,
      purchaseMode: null, purchaseProvider: null, purchaseUrlSource: null,
    };
    return {
      ...session,
      ...actions,
      imageUrl: null,
      ...(upcomingSlots && { upcomingSlots: upcomingSlots.map(({ purchaseUrl, ...slot }: Record<string, any>) => slot) }),
    };
  });
  const cities = Object.fromEntries(Object.entries(dto.placesV1.cities).map(([city, raw]) => {
    const slice = raw as { cards: Array<{ ordinal: number; row: Record<string, unknown> }>; membership: Record<string, unknown> };
    const cards = slice.cards.map(({ ordinal, row }) => ({ ordinal, row: { ...row, heroImageUrl: null } }));
    return [city, { ...slice, cards, membership: { ...slice.membership, orderedRowsSha256: valueHash(cards.map(card => card.row)) } }];
  }));
  const placesV1 = { ...dto.placesV1, cities };
  assertPlacesListExtension(placesV1, dto.builtAt);
  return { ...dto, sessions, placesV1, localAdmissionV1: 'current-offers-without-media' };
}
