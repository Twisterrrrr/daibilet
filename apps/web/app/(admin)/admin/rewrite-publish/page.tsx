import { AdminRewritePublish } from '@/components/admin/AdminRewritePublish.client';
import { loadRewriteQueue } from '@/server/admin-rewrite-data';
import { combineRewriteQueueResults } from '@/server/rewrite-queue-result';
import { getStaffWebIdentity } from '@/server/staff-editorial-api';

export const dynamic = 'force-dynamic';

/**
 * Publication list. Approval and publication are deliberately different screens:
 * the editor works in /admin/rewrite-queue, the approved batch waits here for its
 * publication window. STALE rows appear here too - "approved, but the input
 * changed" - with publishing disabled until they are regenerated.
 */
export default async function AdminRewritePublishPage() {
  const staff = await getStaffWebIdentity();
  if (staff && (staff.kind !== 'ready' || !staff.canPublish)) {
    return <p role="alert">Нет доступа к публикации рерайтов.</p>;
  }
  const [approved, stale] = await Promise.all([loadRewriteQueue('APPROVED'), loadRewriteQueue('STALE')]);
  const data = combineRewriteQueueResults(approved, stale);

  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-xl font-bold text-slate-900">Публикация AI-рерайтов</h1>
        <p className="mt-1 text-sm text-slate-500">
          Одобренные ревизии, ждущие публикации. Только отсюда текст уходит на публичную страницу.
          Устаревшие ревизии (вход изменился после одобрения) публиковать нельзя - нужна новая генерация.
        </p>
      </header>
      {data.kind === 'ready' ? <AdminRewritePublish items={data.data.items} /> : (
        <p role="alert" className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-slate-900">
          {data.kind === 'denied' ? 'Нет доступа к очереди. Проверьте вход.' : 'Очередь временно недоступна. Повторите позже.'}
        </p>
      )}
    </div>
  );
}
