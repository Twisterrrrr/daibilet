import {
  isEditorialStaff, parseStaffEditorialOrigin, STAFF_EDITORIAL_GATEWAY_HEADER, STAFF_EDITORIAL_GATEWAY_USER,
} from '@daibilet/contracts/admin-access';
import { z } from 'zod';
import type { IncomingMessage } from 'node:http';

import {
  actorIdFromRequest, buildAdminSessionCookie, buildClearAdminSessionCookie, createAdminActorResolver,
  loginAdminUser, readAdminSessionToken, revokeAdminSession, SESSION_ABSOLUTE_TTL_SECONDS,
} from './admin-session.js';
import { isAdminAuthConfigured, isAuthorizedAdminRequest, type AdminAuthConfig } from './auth.js';
import { createDescriptionRevisionRouteHandler, type DescriptionRevisionHandlerDependencies } from './description-revision-handler.js';
import { sendJson } from './http.js';
import { createRouteContext } from './routing.js';
import { createValidatedHandler, type AsyncRequestHandler } from './validated-handler.js';
import { parseJsonBody } from './validation.js';
import { createOwnerMfaEnrollment } from './admin-owner-mfa-enrollment.js';
import { createAdminOwnerRecovery } from './admin-owner-recovery.js';

const emailSchema = z.string().trim().toLowerCase().max(254, { abort: true }).email();
const credentials = z.object({
  email: emailSchema,
  password: z.string().min(1).max(1024),
});
const loginChallenge = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) });
const loginConfirmation = loginChallenge.extend({ code: z.string().regex(/^\d{6}$/u) });
const recoveryRequest = z.object({ email: emailSchema });
const recoveryConfirmation = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
  password: z.string().min(16).max(1024),
});

const enrollmentRequest = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
  password: z.string().min(1).max(1024),
});
const enrollmentConfirmation = enrollmentRequest.extend({ code: z.string().regex(/^\d{6}$/u) });

export function withStaffEditorialGateway(
  legacy: AsyncRequestHandler,
  ownerAuth: AdminAuthConfig,
  { db, invalidatePublicCaches }: Pick<DescriptionRevisionHandlerDependencies, 'db' | 'invalidatePublicCaches'>,
): AsyncRequestHandler {
  const origin = parseStaffEditorialOrigin(process.env.DAIBILET_STAFF_EDITORIAL_ORIGIN);
  const password = process.env.DAIBILET_STAFF_EDITORIAL_GATEWAY_PASSWORD ?? '';
  const adminAuth = { email: STAFF_EDITORIAL_GATEWAY_USER, password, passwordHash: '', realm: 'Staff editorial gateway', requireAuth: true };
  const gatewayAsOwner = 'Basic ' + Buffer.from(ownerAuth.email + ':' + password).toString('base64');
  const separateOwner = ownerAuth.requireAuth && isAdminAuthConfigured(ownerAuth) &&
    ownerAuth.email !== adminAuth.email &&
    !isAuthorizedAdminRequest({ headers: { authorization: gatewayAsOwner } } as IncomingMessage, ownerAuth);
  const resolveAdminActor = createAdminActorResolver(db);
  const recovery = createAdminOwnerRecovery(db, origin);
  const enrollMfa = createOwnerMfaEnrollment(db, origin);
  const editorial = createValidatedHandler((_, response) => {
    sendJson(response, { error: 'staff_permission_denied' }, { statusCode: 403 });
  }, {
    adminAuth,
    staffEditorialOnly: true,
    ...(origin ? { staffEditorialOrigin: origin.origin } : {}),
    resolveAdminActor,
    routeHandlers: [createDescriptionRevisionRouteHandler({
      db, ...(invalidatePublicCaches ? { invalidatePublicCaches } : {}),
      resolveActor: context => actorIdFromRequest(context.request),
    })],
  });
  // Adapt the donor's minute-bucket login limit. An aggregate bound also limits
  // password verification and bucket growth across distinct email addresses.
  let deadline = 0;
  let attempts = 0;
  let ownerCodeAttempts = 0;
  let recoveryAttempts = 0;
  let enrollmentAttempts = 0;
  const byEmail = new Map<string, number>();

  function refreshLimits() {
    const now = Date.now();
    if (now < deadline) return;
    deadline = now + 60_000;
    attempts = 0;
    ownerCodeAttempts = 0;
    recoveryAttempts = 0;
    enrollmentAttempts = 0;
    byEmail.clear();
  }

  return async (request, response) => {
    if (request.headers[STAFF_EDITORIAL_GATEWAY_HEADER] === undefined) return legacy(request, response);
    response.setHeader('Cache-Control', 'no-store');
    if (!origin || !separateOwner || password.length < 32 || request.headers[STAFF_EDITORIAL_GATEWAY_HEADER] !== '1' ||
        !isAuthorizedAdminRequest(request, adminAuth)) {
      sendJson(response, { error: 'staff_gateway_required' }, { statusCode: 401 });
      return;
    }
    const context = createRouteContext(request, response);
    const auth = context.pathname;
    const verifiesLogin = auth === '/api/admin/auth/mfa-login-verify';
    const cancelsLogin = auth === '/api/admin/auth/mfa-login-cancel';
    const requestsReset = auth === '/api/admin/auth/forgot-password';
    const confirmsReset = auth === '/api/admin/auth/reset-password';
    const beginsEnrollment = auth === '/api/admin/auth/mfa-enroll';
    const confirmsEnrollment = auth === '/api/admin/auth/mfa-confirm';
    if (auth !== '/api/admin/auth/login' && auth !== '/api/admin/auth/logout' && auth !== '/api/admin/auth/me' &&
        !verifiesLogin && !cancelsLogin && !requestsReset && !confirmsReset && !beginsEnrollment && !confirmsEnrollment) {
      return editorial(request, response);
    }
    if (auth === '/api/admin/auth/me' ? context.method !== 'GET' :
        context.method !== 'POST' || request.headers.origin !== origin.origin) {
      sendJson(response, { error: 'staff_origin_required' }, { statusCode: 403 });
      return;
    }
    try {
      if (verifiesLogin || cancelsLogin) {
        if (!recovery) {
          sendJson(response, { error: 'invalid_login_challenge' }, { statusCode: 401 });
          return;
        }
        if (cancelsLogin) {
          const { token } = await parseJsonBody(loginChallenge, request);
          await recovery.cancelLogin(token);
          sendJson(response, { ok: true });
          return;
        }
        refreshLimits();
        if (attempts >= 60 || ownerCodeAttempts >= 8) {
          sendJson(response, { error: 'rate_limited' }, { statusCode: 429 });
          return;
        }
        attempts++;
        ownerCodeAttempts++;
        const input = await parseJsonBody(loginConfirmation, request);
        const result = await recovery.completeLogin(input.token, input.code);
        if (result.kind !== 'verified') {
          sendJson(response, { error: result.kind }, { statusCode: result.kind === 'invalid_code' ? 400 : 401 });
          return;
        }
        response.setHeader('Set-Cookie', buildAdminSessionCookie(result.token, {
          secure: true, maxAgeSeconds: SESSION_ABSOLUTE_TTL_SECONDS,
        }));
        sendJson(response, { ok: true });
        return;
      }
      if (beginsEnrollment || confirmsEnrollment) {
        if (!enrollMfa) {
          sendJson(response, { error: 'staff_permission_denied' }, { statusCode: 403 });
          return;
        }
        refreshLimits();
        if (enrollmentAttempts >= 20) {
          sendJson(response, { error: 'rate_limited' }, { statusCode: 429 });
          return;
        }
        enrollmentAttempts++;
        const input = confirmsEnrollment ? await parseJsonBody(enrollmentConfirmation, request)
          : await parseJsonBody(enrollmentRequest, request);
        const result = await enrollMfa(input);
        sendJson(response, result ?? { error: 'invalid_enrollment' }, { statusCode: result ? 200 : 403 });
        return;
      }
      if (requestsReset || confirmsReset) {
        if (!recovery) {
          sendJson(response, { error: 'staff_permission_denied' }, { statusCode: 403 });
          return;
        }
        refreshLimits();
        if (recoveryAttempts >= 20) {
          sendJson(response, { error: 'rate_limited' }, { statusCode: 429 });
          return;
        }
        recoveryAttempts++;
        if (requestsReset) {
          const { email } = await parseJsonBody(recoveryRequest, request);
          sendJson(response, { accepted: true }, { statusCode: 202 });
          void recovery.request(email).catch(() => console.warn('[admin-owner-recovery] request unconfirmed'));
          return;
        }
        const input = await parseJsonBody(recoveryConfirmation, request);
        if (!await recovery.reset(input.token, input.password)) {
          sendJson(response, { error: 'invalid_recovery' }, { statusCode: 400 });
          return;
        }
        response.setHeader('Set-Cookie', buildClearAdminSessionCookie({ secure: true }));
        sendJson(response, { ok: true });
        return;
      }
      if (auth === '/api/admin/auth/login') {
        const input = await parseJsonBody(credentials, request);
        refreshLimits();
        const count = byEmail.get(input.email) ?? 0;
        if (attempts >= 60 || count >= 8) {
          sendJson(response, { error: 'rate_limited' }, { statusCode: 429 });
          return;
        }
        attempts++;
        byEmail.set(input.email, count + 1);
        const personalOwner = await recovery?.beginLogin(input.email, input.password);
        if (personalOwner?.ok) {
          sendJson(response, { challenge: personalOwner.challenge, expiresIn: personalOwner.expiresIn });
          return;
        }
        const session = personalOwner ?? await loginAdminUser(db, input.email, input.password, isEditorialStaff);
        if (!session.ok) {
          sendJson(response, { error: 'invalid_credentials' }, { statusCode: 401 });
          return;
        }
        response.setHeader('Set-Cookie', buildAdminSessionCookie(session.token, {
          secure: true, maxAgeSeconds: SESSION_ABSOLUTE_TTL_SECONDS,
        }));
        sendJson(response, { ok: true });
        return;
      }
      if (auth === '/api/admin/auth/logout') {
        await revokeAdminSession(db, readAdminSessionToken(request.headers.cookie));
        response.setHeader('Set-Cookie', buildClearAdminSessionCookie({ secure: true }));
        sendJson(response, { ok: true });
        return;
      }
      const actor = await resolveAdminActor(request);
      const owner = actor && recovery ? await recovery.admitsSession(actor) : false;
      if (!actor || (!owner && !isEditorialStaff(actor.roles))) {
        sendJson(response, { error: 'staff_session_required' }, { statusCode: 401 });
        return;
      }
      sendJson(response, { displayName: actor.displayName, roles: actor.roles, owner });
    } catch {
      sendJson(response, { error: 'staff_request_unavailable' }, { statusCode: 503 });
    }
  };
}
