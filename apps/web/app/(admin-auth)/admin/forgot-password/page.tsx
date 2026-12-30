import { headers } from 'next/headers';
import { notFound } from 'next/navigation';

import { requestOwnerRecoveryAction } from '@/server/admin-auth-actions';
import { getStaffEditorialWebOrigin } from '@/server/staff-editorial-api';

export default async function ForgotOwnerPasswordPage({ searchParams }: {
  searchParams: Promise<{ sent?: string; error?: string }>;
}) {
  if (!process.env.DAIBILET_OWNER_RECOVERY_USER_ID?.trim() ||
      !getStaffEditorialWebOrigin((await headers()).get('host'))) notFound();
  const { sent, error } = await searchParams;
  return (
    <main className="mx-auto max-w-md space-y-5 p-6 pt-16">
      <h1 className="text-xl font-semibold">Восстановление пароля владельца</h1>
      {sent === '1' ? (
        <p role="status">Если этот адрес подтверждён для учётной записи владельца, на него придёт письмо со ссылкой.</p>
      ) : (
        <form action={requestOwnerRecoveryAction} className="space-y-4">
          {error ? <p role="alert">Не удалось отправить запрос. Проверьте адрес и повторите позже.</p> : null}
          <label className="block">
            Подтверждённый email владельца
            <input className="mt-2 block w-full rounded border border-slate-300 p-2" name="email" type="email" autoComplete="email" maxLength={254} required />
          </label>
          <button className="rounded bg-indigo-700 px-4 py-2 text-white" type="submit">Отправить ссылку</button>
        </form>
      )}
      <a href="/admin/login" className="text-sm text-indigo-700">Вернуться ко входу</a>
    </main>
  );
}

// Auth decisions are runtime tenant/configuration and request dependent; never prerender a 404.
export const dynamic = 'force-dynamic';
