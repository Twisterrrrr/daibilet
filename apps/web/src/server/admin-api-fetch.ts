import { headers } from 'next/headers';
import { fetchStaffEditorial, getStaffEditorialWebOrigin, resolveAdminApiBase } from './staff-editorial-api';

/**
 * Server-side admin API client (F4).
 * Calls legacy backend on the same VPS; forwards browser Basic Auth.
 */
export { resolveAdminApiBase };

export async function adminApiFetch(apiPath: string, init?: RequestInit): Promise<Response> {
  const path = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  if (!path.startsWith('/api/')) {
    throw new Error(`Admin API path must start with /api/: ${path}`);
  }

  const base = resolveAdminApiBase();
  const incoming = await headers();
  const staffOrigin = getStaffEditorialWebOrigin(incoming.get('host'));
  if (staffOrigin) return fetchStaffEditorial(path, init, incoming, staffOrigin);
  const authorization = incoming.get('authorization');
  const reqHeaders = new Headers(init?.headers);
  if (authorization && !reqHeaders.has('authorization')) {
    reqHeaders.set('authorization', authorization);
  }

  return fetch(`${base}${path}`, {
    ...init,
    headers: reqHeaders,
    cache: 'no-store',
  });
}
