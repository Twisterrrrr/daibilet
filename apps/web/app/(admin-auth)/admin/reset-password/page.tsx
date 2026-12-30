import { headers } from 'next/headers';
import { notFound } from 'next/navigation';

import { ResetOwnerPasswordForm } from './reset-owner-password-form';
import { getStaffEditorialWebOrigin } from '@/server/staff-editorial-api';

export default async function ResetOwnerPasswordPage() {
  if (!process.env.DAIBILET_OWNER_RECOVERY_USER_ID?.trim() ||
      !getStaffEditorialWebOrigin((await headers()).get('host'))) notFound();
  return (
    <main className="mx-auto max-w-md space-y-5 p-6 pt-16">
      <h1 className="text-xl font-semibold">Новый пароль владельца</h1>
      <ResetOwnerPasswordForm />
    </main>
  );
}

// Auth decisions are runtime tenant/configuration and request dependent; never prerender a 404.
export const dynamic = 'force-dynamic';
