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

/** Approved delivery must not silently degrade the reviewed public cut. The
 * legacy native contract can validate only current selected manual redirect
 * URLs and requires no Media. Non-empty fields dropped by that projection
 * therefore remain HOLD pending an independently bound native contract. */
export function assertApprovedCityFirstParity(source: Record<string, any>, projected: Record<string, any>) {
  const meaningful = (v: unknown) => v !== undefined && v !== null && v !== '' && v !== false;
  const lost = (before: unknown, after: unknown) => meaningful(before) && valueHash(before) !== valueHash(after ?? null);
  for (const [i, row] of source.sessions.entries()) {
    const target = projected.sessions[i];
    if (!target || row.id !== target.id) throw new Error('APPROVED_CUT_IDENTITY_HOLD');
    if (lost(row.imageUrl, target.imageUrl)) throw new Error('CURRENT_MEDIA_AUTHORITY_HOLD');
    for (const key of ['purchaseUrl','widgetUrl','deeplinkUrl','widgetPayload','widgetProvider','purchaseReady','purchaseMode','purchaseProvider','purchaseUrlSource']) {
      if (lost(row[key], target[key])) throw new Error('COMMERCIAL_ACTION_HOLD');
    }
    for (const [j, slot] of (row.upcomingSlots ?? []).entries()) {
      if (lost(slot.purchaseUrl, target.upcomingSlots?.[j]?.purchaseUrl)) throw new Error('COMMERCIAL_ACTION_HOLD');
    }
  }
  for (const [city, slice] of Object.entries(source.placesV1.cities) as [string, {cards:any[]}][]) {
    const target = projected.placesV1.cities[city];
    for (const [i, card] of slice.cards.entries()) {
      const next = target?.cards[i];
      if (!next || card.row.id !== next.row.id) throw new Error('APPROVED_CUT_IDENTITY_HOLD');
      if (lost(card.row.heroImageUrl, next.row.heroImageUrl)) throw new Error('CURRENT_MEDIA_AUTHORITY_HOLD');
    }
  }
}