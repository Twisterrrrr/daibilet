import { adminApiFetch } from '@/server/admin-api-fetch';
import { readRewriteQueueResult, type RewriteQueueResult } from './rewrite-queue-result';

export type { RewriteQueuePayload } from './rewrite-queue-result';

/** Server-side loader for /admin/rewrite-queue. */
export async function loadRewriteQueue(status?: string): Promise<RewriteQueueResult> {
  const params = new URLSearchParams({ limit: '100' });
  if (status) params.set('status', status);
  return readRewriteQueueResult(() => adminApiFetch(`/api/admin/rewrite-queue?${params.toString()}`));
}
