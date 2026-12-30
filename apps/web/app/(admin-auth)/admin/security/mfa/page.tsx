import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { getStaffEditorialWebOrigin } from '@/server/staff-editorial-api';
import { AdminMfaSetup } from './AdminMfaSetup.client';

export const metadata = { title: 'Двухфакторная защита | Админка', robots: { index: false, follow: false } };

export default async function OwnerMfaPage() {
  if (process.env.DAIBILET_OWNER_MFA_ENROLLMENT_ENABLED !== '1' ||
      !process.env.DAIBILET_OWNER_RECOVERY_USER_ID?.trim() ||
      !getStaffEditorialWebOrigin((await headers()).get('host'))) notFound();

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10">
      <AdminMfaSetup />
    </main>
  );
}
