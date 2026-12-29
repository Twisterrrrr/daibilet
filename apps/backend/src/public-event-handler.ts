import { sendPublicJson } from './http.js';
import { matchPath, type RouteContext } from './routing.js';
import type { PublicEventPageDto } from './types/public.js';
import type { TypedRouteHandler } from './validated-handler.js';
import { parsePublicEventPagination, type PublicEventPagination, type PublicEventSchedulePage } from './public-event-pagination.js';
import {
  isPublicEventBuildUnavailableError,
  isPublicEventRequestAbortedError,
  isTransientPublicEventStoreError,
} from './public-event-build-errors.js';

export interface PublicEventHandlerDependencies {
  snapshotResponsesNoStore?: boolean;
  buildPublicEventSchedule?: (
    slugOrId: string,
    pagination: PublicEventPagination,
    options?: { signal?: AbortSignal },
  ) => Promise<PublicEventSchedulePage | null>;
  buildPublicEvent: (
    slugOrId: string,
    forceRefresh?: boolean,
    pagination?: PublicEventPagination,
    options?: { signal?: AbortSignal },
  ) => Promise<PublicEventPageDto | null>;
}

function createRequestAbortSignal(context: RouteContext): { signal?: AbortSignal; dispose: () => void } {
  const response = context.response as unknown as {
    on?: (event: string, listener: () => void) => void;
    off?: (event: string, listener: () => void) => void;
    writableEnded?: boolean;
  };
  const request = context.request as unknown as {
    once?: (event: string, listener: () => void) => void;
    off?: (event: string, listener: () => void) => void;
  } | undefined;
  if (!response || typeof response.on !== 'function') {
    return { dispose: () => undefined };
  }
  const controller = new AbortController();
  const onClose = () => {
    if (!response.writableEnded) controller.abort();
  };
  response.on('close', onClose);
  request?.once?.('aborted', onClose);
  return {
    signal: controller.signal,
    dispose: () => {
      response.off?.('close', onClose);
      request?.off?.('aborted', onClose);
    },
  };
}

function sendTemporaryUnavailable(
  context: RouteContext,
  code: string,
  retryAfterSeconds: number,
): void {
  sendPublicJson(
    context.response,
    { error: code },
    {
      statusCode: 503,
      cacheControl: 'no-store',
      headers: { 'retry-after': String(retryAfterSeconds) },
    },
  );
}

export function createPublicEventRouteHandler(
  deps: PublicEventHandlerDependencies,
): TypedRouteHandler {
  return async (context: RouteContext) => {
    if (context.method !== 'GET') return false;
    // This collection endpoint is handled by the legacy router. Do not parse
    // "freshness" as an event slug and turn the sitemap data request into 404.
    if (context.pathname === '/api/public/events/freshness') return false;
    const match = matchPath(context.pathname, /^\/api\/public\/events\/([^/]+)$/);
    if (!match?.[0]) return false;
    const pagination = parsePublicEventPagination(context.searchParams);
    const scheduleBuilder = context.searchParams.get('view') === 'schedule-v1' ? deps.buildPublicEventSchedule : undefined;
    const abortInfo = createRequestAbortSignal(context);
    try {
      const payload = scheduleBuilder
        ? abortInfo.signal
          ? await scheduleBuilder(match[0], pagination, { signal: abortInfo.signal })
          : await scheduleBuilder(match[0], pagination)
        : abortInfo.signal
          ? await deps.buildPublicEvent(match[0], context.searchParams.get('refresh') === '1', pagination, { signal: abortInfo.signal })
          : await deps.buildPublicEvent(match[0], context.searchParams.get('refresh') === '1', pagination);
      if (!payload) {
        // Never 200+null: web generateMetadata treats thrown cache-miss as HTTP 500.
        sendPublicJson(context.response, { error: 'not_found' }, { statusCode: 404, cacheControl: 'no-store' });
        return true;
      }
      sendPublicJson(context.response, payload, scheduleBuilder || deps.snapshotResponsesNoStore
        ? { cacheControl: 'no-store' } : undefined);
      return true;
    } catch (error) {
      if (isPublicEventRequestAbortedError(error) || abortInfo.signal?.aborted) return true;
      if (isPublicEventBuildUnavailableError(error)) {
        sendTemporaryUnavailable(context, error.code, error.retryAfterSeconds);
        return true;
      }
      if (isTransientPublicEventStoreError(error)) {
        sendTemporaryUnavailable(context, 'event_store_unavailable', 1);
        return true;
      }
      throw error;
    } finally {
      abortInfo.dispose();
    }
  };
}

