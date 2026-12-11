'use client';

import { CheckoutModalButton } from '@/components/CheckoutModal.client';
import { TcWidgetButton, getTcWidgetIds, normalizeTcPurchaseUrl } from '@/components/TcWidget.client';
import {
  getTeplohodWidgetIdsFromSession,
  resolveTeplohodCheckoutUrl,
} from '@/components/TeplohodWidget.client';
import { trackSelectTickets } from '@/lib/catalog-analytics';
import { extractTcEventIdFromSession, isSessionPurchaseBlocked } from '@/lib/event-purchase';
import { isSafeExternalPurchaseUrl, isTicketscloudProvider, isTeplohodProvider } from '@/lib/external-provider-purchase';
import type { PublicSessionDto } from '@daibilet/contracts/public';
import { createContext, useContext } from 'react';
import { eventHref } from '@/lib/routes';

export const LandingDatedScheduleContext = createContext(false);

const DEFAULT_BUTTON_CLASS =
  'relative z-[2] inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-all hover:bg-primary/90 active:scale-[0.98]';

const SOLD_OUT_CLASS =
  'inline-flex cursor-not-allowed items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-muted px-4 py-2 text-sm font-semibold text-muted-foreground';

type LandingPurchaseButtonProps = {
  session: PublicSessionDto;
  label: string;
  disabled?: boolean;
  className?: string;
  showArrow?: boolean;
};

function resolvePurchaseUrl(session: PublicSessionDto): string | null {
  return session.widgetUrl || session.purchaseUrl || session.deeplinkUrl || session.upcomingSlots?.[0]?.purchaseUrl || null;
}

export function LandingPurchaseButton({
  session,
  label,
  disabled = false,
  className = DEFAULT_BUTTON_CLASS,
  showArrow = false,
}: LandingPurchaseButtonProps) {
  const dated = useContext(LandingDatedScheduleContext);
  const purchaseUrl = resolvePurchaseUrl(session);
  const resolvedLabel = showArrow && typeof label === 'string' ? `${label} →` : label;
  const resolvedClassName =
    className === DEFAULT_BUTTON_CLASS || /\bz-\[/.test(className)
      ? className
      : `relative z-[2] ${className}`;

  // Do not open TC/TEP for closed/STAND_BY slots - TC modal «Продажи временно остановлены…».
  if (disabled || isSessionPurchaseBlocked(session)) {
    return (
      <button type="button" disabled className={SOLD_OUT_CLASS}>
        {disabled ? 'Распродано' : 'Продажи остановлены'}
      </button>
    );
  }

  const selectedEventId = session.upcomingSlots?.[0]?.eventId;
  if (dated && selectedEventId && selectedEventId !== session.id) {
    // Catalog purchase URLs belong to the representative, not to its sibling source event.
    return <a href={eventHref(session)} className={resolvedClassName}>Расписание и билеты</a>;
  }

  const teplohod = getTeplohodWidgetIdsFromSession(session);
  const teplohodCheckoutUrl =
    resolveTeplohodCheckoutUrl({
      purchaseUrl,
      tepEventId: teplohod?.tepEventId,
      tepWidgetId: teplohod?.tepWidgetId,
    });
  const isTeplohod = Boolean(teplohod) || isTeplohodProvider(session.purchaseProvider, session.offerSourceCode);

  // TEP first: extractTcEventIdFromSession can return tep numeric ids, which must not
  // steal the CTA into a broken TicketsCloud path on river/landings.
  // TEP account page → CheckoutModal iframe (full page, not a nested widget chrome).
  if (teplohod?.tepEventId && teplohodCheckoutUrl) {
    return (
      <CheckoutModalButton
        checkoutUrl={teplohodCheckoutUrl}
        label={resolvedLabel}
        className={resolvedClassName}
        onOpen={() =>
          trackSelectTickets({
            eventId: String(teplohod.tepEventId),
            provider: 'teplohod',
            source: 'landing_purchase_button',
          })
        }
      />
    );
  }

  const tcEventId = extractTcEventIdFromSession(session);
  const ticketscloud = getTcWidgetIds({
    externalId: tcEventId,
    widgetProvider: session.purchaseProvider || session.offerSourceCode,
    purchaseUrl: session.purchaseUrl,
  });
  const isTicketscloud = Boolean(ticketscloud) || isTicketscloudProvider(session.purchaseProvider, session.offerSourceCode);

  // TC: native tcwidget.js modal only - never wrap widgets/common in CheckoutModal.
  if (ticketscloud?.tcEventId && tcEventId) {
    return (
      <TcWidgetButton
        tcEventId={ticketscloud.tcEventId}
        purchaseUrl={purchaseUrl}
        label={resolvedLabel}
        className={resolvedClassName}
      />
    );
  }

  if (isTicketscloud) {
    const safeTcUrl = normalizeTcPurchaseUrl(purchaseUrl);
    if (safeTcUrl) {
      return <a href={safeTcUrl} target="_blank" rel="noopener noreferrer" className={resolvedClassName}>{resolvedLabel}</a>;
    }
    return <button type="button" disabled className={SOLD_OUT_CLASS}>Билеты у Ticketscloud недоступны</button>;
  }

  if (isTeplohod) {
    return <button type="button" disabled className={SOLD_OUT_CLASS}>Билеты у поставщика недоступны</button>;
  }

  if (isSafeExternalPurchaseUrl(purchaseUrl)) {
    return (
      <a href={purchaseUrl!} target="_blank" rel="noopener noreferrer" className={resolvedClassName}>
        {resolvedLabel}
      </a>
    );
  }

  return (
    <button type="button" disabled className={SOLD_OUT_CLASS}>
      Недоступно
    </button>
  );
}
