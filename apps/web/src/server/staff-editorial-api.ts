import { cookies, headers } from 'next/headers';
import { cache } from 'react';
import { parseStaffEditorialOrigin, STAFF_EDITORIAL_GATEWAY_HEADER, STAFF_EDITORIAL_GATEWAY_USER } from '@daibilet/contracts/admin-access';

import { prepareStaffEditorialReadModelRequest } from '@/lib/staff-editorial-request';

const permissionDenied = () => Response.json({ error: 'staff_permission_denied' }, { status: 403 });
const unavailable = () => Response.json({ error: 'staff_request_unavailable' }, { status: 503 });
const validToken = /^[A-Za-z0-9_-]{43}$/;
export const ownerLoginChallengeCookie = '__Secure-daibilet_owner_login_challenge';

export function getStaffEditorialWebOrigin(host: string | null): URL | null {
  const origin = parseStaffEditorialOrigin(process.env.DAIBILET_STAFF_EDITORIAL_ORIGIN);
  return origin && host?.toLowerCase() === origin.host ? origin : null;
}

export function resolveAdminApiBase(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.DAIBILET_ADMIN_API_URL || env.DAIBILET_API_INTERNAL_URL || env.DAIBILET_API_URL || '';
  return fromEnv.trim() ? fromEnv.trim().replace(/\/$/, '') : 'http://127.0.0.1:4000';
}

async function staffGatewayFetch(path: string, options: RequestInit): Promise<Response> {
  const password = process.env.DAIBILET_STAFF_EDITORIAL_GATEWAY_PASSWORD ?? '';
  if (password.length < 32) return unavailable();
  const requestHeaders = new Headers(options.headers);
  requestHeaders.set(STAFF_EDITORIAL_GATEWAY_HEADER, '1');
  requestHeaders.set('Authorization', 'Basic ' + Buffer.from(STAFF_EDITORIAL_GATEWAY_USER + ':' + password).toString('base64'));
  try {
    return await fetch(resolveAdminApiBase() + path, {
      ...options, headers: requestHeaders, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8_000),
    });
  } catch {
    return unavailable();
  }
}

export function fetchStaffEditorial(
  path: string, init: RequestInit | undefined, incoming: Headers, origin: URL,
): Promise<Response> {
  const prepared = prepareStaffEditorialReadModelRequest({
    apiPath: path.split('?')[0]!,
    method: init?.method ?? 'GET',
    incomingCookie: incoming.get('cookie'),
    incomingOrigin: incoming.get('origin'),
    trustedAdminOrigin: origin.origin,
  });
  if (!prepared) return Promise.resolve(permissionDenied());
  return staffGatewayFetch(path, { ...prepared, body: init?.body });
}

export async function fetchStaffAuth(
  action: 'login' | 'logout' | 'me' | 'forgot-password' | 'reset-password' | 'mfa-enroll' | 'mfa-confirm' | 'mfa-login-verify' | 'mfa-login-cancel',
  input?: { email: string; password?: string } | { token: string; password?: string; code?: string },
  token?: string,
): Promise<Response> {
  const incoming = await headers();
  const origin = getStaffEditorialWebOrigin(incoming.get('host'));
  if (!origin || (action !== 'me' && incoming.get('origin') !== origin.origin)) return permissionDenied();
  const requestHeaders: Record<string, string> = { accept: 'application/json' };
  if (action !== 'me') requestHeaders.origin = origin.origin;
  if (token && validToken.test(token)) requestHeaders.cookie = 'daibilet_admin_session=' + token;
  if (input) requestHeaders['content-type'] = 'application/json';
  return staffGatewayFetch('/api/admin/auth/' + action, {
    method: action === 'me' ? 'GET' : 'POST',
    headers: requestHeaders,
    ...(input ? { body: JSON.stringify(input) } : {}),
  });
}

export { validToken as staffSessionTokenPattern };

export const loadStaffIdentity = cache(async (token: string | undefined) => {
  if (!token || !validToken.test(token)) return { kind: 'denied' } as const;
  const response = await fetchStaffAuth('me', undefined, token);
  if ([401, 403].includes(response.status)) return { kind: 'denied' } as const;
  const user = response.ok ? await response.json().catch(() => null) as { displayName?: unknown; roles?: unknown; owner?: unknown } | null : null;
  if (typeof user?.displayName !== 'string' || !Array.isArray(user.roles)) return { kind: 'unavailable' } as const;
  return { kind: 'ready', displayName: user.displayName, canPublish: user.roles.includes('CATALOG_EDITOR'), owner: user.owner === true } as const;
});

export const getStaffWebIdentity = cache(async () => {
  if (!getStaffEditorialWebOrigin((await headers()).get('host'))) return null;
  return loadStaffIdentity((await cookies()).get('daibilet_admin_session')?.value);
});
