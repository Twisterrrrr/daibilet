type PublishedChoice = {
  id: string;
  offerTitle: string | null;
  offerSourceCode: string | null;
  widgetUrl: string | null;
  deeplinkUrl: string | null;
};

const OFFER_FIELDS = ['offerTitle', 'offerSourceCode', 'widgetUrl', 'deeplinkUrl'] as const;

function optionalString(row: Record<string, unknown>, key: typeof OFFER_FIELDS[number]): string | null {
  const value = row[key];
  if (value == null) return null;
  if (typeof value !== 'string') throw new Error('Invalid offer field in published catalog snapshot');
  return value;
}

/** Only the last published card/offer choices, not the full catalog, go into the SQL parameters. */
export function projectPublishedCatalogChoices(sessions: readonly unknown[]): {
  previousIds: string;
  previousOffers: string;
} {
  if (!sessions.length) throw new Error('Cannot stabilize catalog choices without a previous snapshot');
  const choices = new Map<string, PublishedChoice>();
  for (const candidate of sessions) {
    if (!candidate || typeof candidate !== 'object') throw new Error('Invalid published catalog row');
    const row = candidate as Record<string, unknown>;
    const id = row.id;
    if (typeof id !== 'string' || !id || choices.has(id)) {
      throw new Error('Invalid or duplicate card ID in published catalog snapshot');
    }
    choices.set(id, {
      id,
      offerTitle: optionalString(row, 'offerTitle'),
      offerSourceCode: optionalString(row, 'offerSourceCode'),
      widgetUrl: optionalString(row, 'widgetUrl'),
      deeplinkUrl: optionalString(row, 'deeplinkUrl'),
    });
  }
  return {
    previousIds: JSON.stringify([...choices.keys()]),
    previousOffers: JSON.stringify([...choices.values()]),
  };
}
