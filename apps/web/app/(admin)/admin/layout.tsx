import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { redirect } from 'next/navigation';

import { AdminNextShell } from '@/components/admin/AdminNextShell';
import { logoutAdminAction } from '@/server/admin-auth-actions';
import { getStaffWebIdentity } from '@/server/staff-editorial-api';

export const metadata: Metadata = {
  title: {
    absolute: 'Админка | Дайбилет',
  },
  robots: {
    index: false,
    follow: false,
    googleBot: {
      index: false,
      follow: false,
    },
  },
};

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const staff = await getStaffWebIdentity();
  if (staff?.kind === 'denied') redirect('/admin/login');
  if (staff?.kind === 'unavailable') {
    return <main className="mx-auto max-w-5xl p-6"><p role="alert">Редакционная сессия временно недоступна.</p></main>;
  }
  if (staff?.kind === 'ready') {
    return (
      <main className="mx-auto max-w-6xl space-y-6 p-6">
        <nav aria-label="Редакция" className="flex flex-wrap items-center gap-5 border-b border-slate-200 pb-4">
          {staff.owner ? <a href="/admin/owner-account">Учётная запись владельца</a> : <a href="/admin/rewrite-queue">Очередь рерайтов</a>}
          {staff.canPublish ? <a href="/admin/rewrite-publish">Публикация рерайтов</a> : null}
          <span className="ml-auto">{staff.displayName}</span>
          <form action={logoutAdminAction}><button type="submit">Выйти</button></form>
        </nav>
        {children}
      </main>
    );
  }
  return <AdminNextShell>{children}</AdminNextShell>;
}
