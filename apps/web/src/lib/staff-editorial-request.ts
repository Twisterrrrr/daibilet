import { staffEditorialRoutePermission } from '@daibilet/contracts/admin-access';

/** Review candidate only. No runtime caller until authenticated staff gateway,
 * owner Basic separation and MFA parity are independently accepted. */
export function prepareStaffEditorialReadModelRequest(input: {
  apiPath: string;
  method: string;
  incomingCookie: string | null;
  incomingOrigin: string | null;
  trustedAdminOrigin: string;
}): { method: string; headers: Record<string, string>; cache: 'no-store'; redirect: 'error' } | null {
  const { method, apiPath } = input;
  // Reuse the contract; reject query, fragment, normalization and unrelated paths.
  if (!staffEditorialRoutePermission(method, apiPath)) return null;
  let origin: URL;
  try { origin = new URL(input.trustedAdminOrigin); } catch { return null; }
  if (origin.protocol !== 'https:' || origin.origin !== input.trustedAdminOrigin ||
      origin.username || origin.password) return null;
  if (method === 'POST' && input.incomingOrigin !== origin.origin) return null;
  const tokenParts = (input.incomingCookie ?? '').split(';').map(p => p.trim())
    .filter(p => p.startsWith('daibilet_admin_session='));
  if (tokenParts.length !== 1) return null;
  const raw = tokenParts[0]!.slice('daibilet_admin_session='.length);
  // Existing generateSessionToken creates 32 random bytes encoded as 43 base64url characters.
  if (!/^[A-Za-z0-9_-]{43}$/.test(raw)) return null;
  // Never forward buyer cookies, arbitrary auth, actor headers, Host or X-Forwarded-*.
  const headers: Record<string,string> = {
    accept: 'application/json',
    cookie: 'daibilet_admin_session=' + raw,
  };
  if (method === 'POST') {
    headers.origin = origin.origin;
    headers['content-type'] = 'application/json';
  }
  return { method, headers, cache: 'no-store', redirect: 'error' };
}
