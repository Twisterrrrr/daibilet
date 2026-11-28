import { NextResponse } from 'next/server';

import type { HeaderSearchItem } from '@/lib/header-search-results';
import { searchReadyRoutes } from '@/lib/public-route-search';
import { proxyPublicApiRequest } from '@/server/public-api-proxy';

export const dynamic = 'force-dynamic';
export const revalidate = 60;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const query = String(url.searchParams.get('q') || '').trim().toLowerCase();
  const city = String(url.searchParams.get('city') || '').trim() || null;
  const requestedType = String(url.searchParams.get('type') || 'all').trim().toLowerCase();
  const page = Math.min(20, Math.max(1, Number.parseInt(url.searchParams.get('page') || '1', 10) || 1));
  const pageSize = 16;
  const routes = searchReadyRoutes(query, city);

  if (requestedType === 'routes') {
    return NextResponse.json({
      generatedAt: new Date().toISOString(),
      query,
      city,
      type: 'routes',
      page,
      pageSize,
      sections: {
        routes: {
          items: routes.slice((page - 1) * pageSize, page * pageSize),
          hasMore: routes.length > page * pageSize,
        },
      },
    });
  }

  const upstream = await proxyPublicApiRequest(request, '/api/public/search/results', { timeoutMs: 5_000 });
  if (!upstream.ok) {
    if (!routes.length) return upstream;
    return NextResponse.json({
      generatedAt: new Date().toISOString(),
      query,
      city,
      type: requestedType,
      page,
      pageSize,
      sections: { routes: { items: routes.slice(0, pageSize), hasMore: routes.length > pageSize } },
    });
  }

  try {
    const payload = await upstream.json() as {
      sections?: Record<string, { items?: unknown[]; hasMore?: boolean }>;
      [key: string]: unknown;
    };
    const routeItems = routes.slice(0, 6) as HeaderSearchItem[];
    return NextResponse.json({
      ...payload,
      sections: {
        ...(payload.sections || {}),
        routes: { items: routeItems, hasMore: routes.length > routeItems.length },
      },
    });
  } catch {
    return upstream;
  }
}
