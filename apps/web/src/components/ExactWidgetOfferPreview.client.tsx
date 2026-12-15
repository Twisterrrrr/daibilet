'use client';

import * as React from 'react';
import type { PublicEventPageDto } from '@daibilet/contracts/public';
import { isSessionPurchaseBlocked, isStartedTcSession } from '@/lib/event-purchase';

type Offers = NonNullable<PublicEventPageDto['exactWidgetOffers']>;
type Sessions = PublicEventPageDto['sessions'];

export function listExactWidgetOfferChoices(sessions: Sessions, offers: Offers, sessionId: string) {
  const matching = sessions.filter((session) => session.id === sessionId);
  if (matching.length !== 1) return [];
  const session = matching[0]!;
  if (session.purchaseProvider !== 'TICKETSCLOUD' || isSessionPurchaseBlocked(session) || isStartedTcSession(session)) return [];
  const byId = new Map<string, Offers[number]>();
  const ambiguous = new Set<string>();
  for (const offer of offers) {
    if (offer.provider !== 'TICKETSCLOUD' || offer.eventId !== session.eventId || !offer.offerId) continue;
    if (byId.has(offer.offerId)) ambiguous.add(offer.offerId);
    byId.set(offer.offerId, offer);
  }
  return [...byId.values()]
    .filter((offer) => offer.active && !ambiguous.has(offer.offerId))
    .sort((left, right) => left.offerId.localeCompare(right.offerId))
    .map((offer) => ({ ...offer, sessionId }));
}

export function ExactWidgetOfferPreview({
  sessions, offers,
}: {
  sessions: Sessions;
  offers: Offers;
}) {
  const [sessionId, setSessionId] = React.useState('');
  const [offerId, setOfferId] = React.useState('');
  const choices = listExactWidgetOfferChoices(sessions, offers, sessionId);
  const selected = choices.find((choice) => choice.offerId === offerId);
  return (
    <section aria-label="Выбор точного тарифа" className="mb-4 space-y-2">
      <label className="block">
        Сеанс
        <select value={sessionId} onChange={(event) => { setSessionId(event.target.value); setOfferId(''); }}>
          <option value="">Выберите сеанс</option>
          {[...sessions].filter((s) => s.purchaseProvider === 'TICKETSCLOUD')
            .sort((a, b) => (a.startsAt || '').localeCompare(b.startsAt || '') || a.id.localeCompare(b.id))
            .map((s) => <option key={s.id} value={s.id}>{s.dateLabel} {s.timeLabel}</option>)}
        </select>
      </label>
      {choices.length ? (
        <label className="block">
          Тариф
          <select value={offerId} onChange={(event) => setOfferId(event.target.value)}>
            <option value="">Выберите тариф</option>
            {choices.map((offer, index) => (
              <option key={JSON.stringify([offer.provider, offer.sessionId, offer.offerId])} value={offer.offerId}>
                {offer.title}{offer.priceRub == null ? '' : ' · ' + offer.priceRub + ' ₽'} · вариант {index + 1}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {selected ? <ExactWidgetUnavailable /> : null}
      {sessionId && choices.length === 0 ? <p>Для выбранного сеанса точный тариф недоступен.</p> : null}
    </section>
  );
}
export function ExactWidgetUnavailable() {
  // TicketsCloud exact-open contract is not verified. Never use generic fallback on this action.
  return <button type="button" disabled>Выбор тарифа недоступен</button>;
}