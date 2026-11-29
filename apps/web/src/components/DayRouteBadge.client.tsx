'use client';

import Link from 'next/link';
import { Route } from 'lucide-react';

import { useDayRouteState } from '@/hooks/useDayRouteState';

/**
 * Sticky chrome day-route entry.
 * - Empty: icon only.
 * - Filled: icon + green count badge only (the digit lives in the badge).
 * - Mobile (below lg): icon-first, label hidden.
 */
export function DayRouteBadge({ className = '' }: { className?: string }) {
  const count = useDayRouteState().venues.length;

  return (
    <Link
      href="/my-day"
      title={count ? `Мой день · ${count}` : 'Мой день'}
      aria-label={count ? `Мой день, ${count} точек` : 'Мой день'}
      data-day-route-count={count}
      className={`relative site-header-icon-link h-10 w-10 shrink-0 ${className}`}
    >
      <Route className="h-5 w-5" strokeWidth={1.75} />
      {count > 0 ? (
        <span
          data-day-route-badge
          className="absolute -right-0.5 -top-0.5 inline-flex min-w-[1.1rem] items-center justify-center rounded-full bg-emerald-600 px-1 text-[10px] font-bold leading-4 text-white"
        >
          {count}
        </span>
      ) : null}
    </Link>
  );
}
