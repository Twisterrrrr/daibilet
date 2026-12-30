/** Staff permissions for the future personal admin session. No runtime route uses these until identity and API guards are wired. */
export const ADMIN_PERMISSIONS = [
  'orders.read',
  'orders.pii.read',
  'orders.export',
  'orders.manage',
  'orders.cancel',
  'refunds.request',
  'refunds.execute',
  'support.read',
  'support.write',
  'finance.summary.read',
  'finance.read',
  'payouts.approve',
  'documents.read',
  'suppliers.read',
  'suppliers.manage',
  'suppliers.bank.read',
  'catalog.read',
  'catalog.edit',
  'catalog.publish',
  'content.read',
  'content.edit',
  'content.publish',
  'seo.read',
  'seo.edit',
  'integrations.read',
  'integrations.retry',
  'integrations.secrets.manage',
  'audit.read',
  'staff.manage',
] as const;

export type AdminPermission = typeof ADMIN_PERMISSIONS[number];

export const ADMIN_ROLES = [
  'SUPERADMIN',
  'PRODUCT',
  'SUPPORT',
  'FINANCE',
  'CATALOG_EDITOR',
  'COPYWRITER',
  'SEO',
  'INTEGRATIONS',
  'AUDITOR',
] as const;

export type AdminRole = typeof ADMIN_ROLES[number];

/** Profiles are additive, never hierarchical. Object scope and account status must be checked separately. */
export const ADMIN_ROLE_PERMISSIONS: Record<AdminRole, readonly AdminPermission[]> = {
  SUPERADMIN: ADMIN_PERMISSIONS,
  PRODUCT: ['orders.read', 'finance.summary.read', 'suppliers.read', 'suppliers.manage', 'catalog.read', 'catalog.edit', 'catalog.publish', 'content.read', 'content.edit', 'content.publish', 'seo.read', 'seo.edit', 'integrations.read', 'audit.read'],
  SUPPORT: ['orders.read', 'orders.pii.read', 'refunds.request', 'support.read', 'support.write', 'catalog.read'],
  FINANCE: ['orders.read', 'orders.pii.read', 'orders.export', 'orders.cancel', 'refunds.request', 'refunds.execute', 'finance.summary.read', 'finance.read', 'payouts.approve', 'documents.read', 'suppliers.read', 'suppliers.bank.read', 'audit.read'],
  CATALOG_EDITOR: ['catalog.read', 'catalog.edit', 'catalog.publish', 'content.read', 'content.edit', 'content.publish', 'seo.read', 'suppliers.read'],
  COPYWRITER: ['catalog.read', 'content.read', 'content.edit', 'seo.read', 'seo.edit'],
  SEO: ['catalog.read', 'content.read', 'seo.read', 'seo.edit', 'integrations.read'],
  INTEGRATIONS: ['catalog.read', 'integrations.read', 'integrations.retry', 'audit.read'],
  AUDITOR: ['orders.read', 'finance.read', 'documents.read', 'suppliers.read', 'catalog.read', 'content.read', 'seo.read', 'integrations.read', 'audit.read'],
};

export function resolveAdminPermissions(roles: readonly AdminRole[]): ReadonlySet<AdminPermission> {
  return new Set(roles.flatMap((role) => ADMIN_ROLE_PERMISSIONS[role] || []));
}

export function adminRoleAllows(roles: readonly AdminRole[], permission: AdminPermission): boolean {
  return resolveAdminPermissions(roles).has(permission);
}

/** First staff rollout: explicit editorial surface, not a grant for the legacy
 * shared-admin namespace. The caller must separately verify an ACTIVE session.
 * Unknown method/path is denied; financial and other admin routes are not admitted.
 */
export function staffEditorialRoutePermission(method: string, pathname: string): AdminPermission | null {
  if (method === 'GET' && pathname === '/api/admin/rewrite-queue') return 'content.read';
  if (method === 'POST' && pathname === '/api/admin/rewrite-queue/generate') return 'content.edit';
  if (method !== 'POST') return null;
  const action = /^\/api\/admin\/rewrite-queue\/[A-Za-z0-9_-]+\/(approve|publish|reject)$/.exec(pathname)?.[1];
  if (action === 'approve' || action === 'reject') return 'content.edit';
  if (action === 'publish') return 'content.publish';
  return null;
}

export function staffEditorialRouteAllowed(roles: readonly string[], method: string, pathname: string): boolean {
  const permission = staffEditorialRoutePermission(method, pathname);
  if (!permission || !isEditorialStaff(roles)) return false;
  const recognized = roles.filter((role): role is AdminRole => (ADMIN_ROLES as readonly string[]).includes(role));
  return adminRoleAllows(recognized, permission);
}

export function isEditorialStaff(roles: readonly string[]): boolean {
  // Access to the rewrite queue is narrower than general content permissions.
  // Reject unrelated or mixed privileged profiles in the restricted staff surface.
  // The personal pilot excludes privileged owner roles until MFA parity is verified.
  const editorialRoles: readonly string[] = ['COPYWRITER', 'CATALOG_EDITOR'];
  return roles.length > 0 && roles.every(role => editorialRoles.includes(role));
}

export const STAFF_EDITORIAL_GATEWAY_USER = 'staff-editorial-gateway';
export const STAFF_EDITORIAL_GATEWAY_HEADER = 'x-daibilet-staff-editorial';

export function parseStaffEditorialOrigin(value: string | undefined): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value ? url : null;
  } catch {
    return null;
  }
}
