import type { IncomingMessage, ServerResponse } from 'node:http';
import { attachAdminActor, type AdminActor } from './admin-session.js';
import type { AdminAuthConfig } from './auth.js';
import { isAdminAuthConfigured, isAuthorizedAdminRequest, isProtectedPath } from './auth.js';
import { staffEditorialRouteAllowed } from '@daibilet/contracts/admin-access';
import { sendAuthRequired, sendJson } from './http.js';
import { createRouteContext, type RouteContext } from './routing.js';
import {
  adminEventsQuerySchema,
  adminOrdersQuerySchema,
  lookupQuerySchema,
  paginationQuerySchema,
  publicCatalogQuerySchema,
  searchQuerySchema,
} from './types/schemas.js';
import { isRequestValidationError, parseSearchParams } from './validation.js';

export type AsyncRequestHandler = (request: IncomingMessage, response: ServerResponse) => void | Promise<void>;
export type TypedRouteHandler = (context: RouteContext) => boolean | Promise<boolean>;

export interface ValidatedHandlerOptions {
  adminAuth?: AdminAuthConfig;
  routeHandlers?: TypedRouteHandler[];
  /**
   * Phase 1 of the staff-session rollout (docs/staff-session-plan-2026-10-20.md):
   * resolve a per-user identity ONCE per request and attach it, so handlers can
   * read it synchronously. Purely additive - when this is absent nothing changes,
   * and when it returns null the request still proceeds under shared basic auth.
   *
   * Resolving here rather than per endpoint keeps 401/403 decided in one place and
   * costs one database round trip per request instead of one per handler.
   */
  resolveAdminActor?: (request: IncomingMessage) => Promise<AdminActor | null>;
  /** Isolated candidate only. Additional restriction, never a replacement for Basic. */
  staffEditorialOnly?: boolean;
  /** Explicit trusted origin for isolated staff mutations; absent fails closed. */
  staffEditorialOrigin?: string;
}

export function createValidatedHandler(
  legacyHandler: AsyncRequestHandler,
  options: ValidatedHandlerOptions = {},
): AsyncRequestHandler {
  return async (request, response) => {
    try {
      const context = createRouteContext(request, response);
      if (options.adminAuth && isProtectedPath(context.pathname) && !isAuthorizedAdminRequest(request, options.adminAuth)) {
        sendAuthRequired(response, options.adminAuth);
        return;
      }

      // The isolated editorial restriction cannot grant access or replace Basic.
      // A missing auth configuration or missing active actor fails closed.
      if (options.staffEditorialOnly && isProtectedPath(context.pathname)) {
        if (!options.adminAuth || !isAdminAuthConfigured(options.adminAuth) ||
            !isAuthorizedAdminRequest(request, options.adminAuth)) {
          sendJson(response, { error: 'admin_auth_required' }, { statusCode: 401 });
          return;
        }
        const actor = options.resolveAdminActor ? await options.resolveAdminActor(request) : null;
        if (!actor || !actor.userId || !actor.sessionId) {
          sendJson(response, { error: 'staff_session_required' }, { statusCode: 401 });
          return;
        }
        if (!staffEditorialRouteAllowed(actor.roles, context.method, context.pathname)) {
          sendJson(response, { error: 'staff_permission_denied' }, { statusCode: 403 });
          return;
        }
        // Only the trusted origin may mutate this cookie-authenticated surface.
        // Do not derive the expected origin from an untrusted request Host.
        if (context.method !== 'GET' &&
            (!options.staffEditorialOrigin || request.headers.origin !== options.staffEditorialOrigin)) {
          sendJson(response, { error: 'staff_origin_required' }, { statusCode: 403 });
          return;
        }
        attachAdminActor(request, actor);
      } else if (options.resolveAdminActor && isProtectedPath(context.pathname)) {
        // Ordinary behavior remains unchanged outside the isolated candidate.
        const actor = await options.resolveAdminActor(request);
        if (actor) attachAdminActor(request, actor);
      }

      validateSafeRouteQuery(context);

      for (const routeHandler of options.routeHandlers || []) {
        if (await routeHandler(context)) return;
      }

      await legacyHandler(request, response);
    } catch (error) {
      if (response.writableEnded) return;

      if (isRequestValidationError(error)) {
        sendJson(response, error.toDto(), { statusCode: 400 });
        return;
      }

      if (response.headersSent) {
        response.end();
        return;
      }

      const statusCode = errorStatusCode(error);
      if (statusCode) {
        const message = error instanceof Error ? error.message : String(error);
        sendJson(response, { error: message }, { statusCode });
        return;
      }

      sendJson(
        response,
        {
          error: 'internal_error',
          message: options.staffEditorialOnly ? 'Сервис редакции временно недоступен.' :
            error instanceof Error ? error.message : String(error),
        },
        { statusCode: 500 },
      );
    }
  };
}

function errorStatusCode(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const value = (error as { statusCode?: unknown }).statusCode;
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  return value >= 400 && value <= 599 ? value : null;
}

function validateSafeRouteQuery(context: RouteContext): void {
  if (context.method !== 'GET') return;

  const route = context.route;
  if (route === 'GET /api/public/events') {
    parseSearchParams(publicCatalogQuerySchema, context.searchParams);
    return;
  }

  if (route === 'GET /api/public/orders') {
    parseSearchParams(lookupQuerySchema, context.searchParams);
    return;
  }

  if (route === 'GET /api/admin/events') {
    parseSearchParams(adminEventsQuerySchema, context.searchParams);
    return;
  }

  if (route === 'GET /api/admin/orders') {
    parseSearchParams(adminOrdersQuerySchema, context.searchParams);
    return;
  }

  if (
    route === 'GET /api/admin/venues' ||
    route === 'GET /api/admin/buyers' ||
    route === 'GET /api/admin/order-event-candidates'
  ) {
    parseSearchParams(searchQuerySchema, context.searchParams);
    return;
  }

  if (route === 'GET /api/admin/landings') {
    parseSearchParams(paginationQuerySchema, context.searchParams);
    return;
  }

  if (/^GET \/api\/admin\/landings\/[^/]+\/candidates$/.test(route)) {
    parseSearchParams(searchQuerySchema, context.searchParams);
  }
}
