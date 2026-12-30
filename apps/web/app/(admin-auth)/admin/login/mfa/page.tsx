import { cookies, headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { cancelOwnerLoginAction, confirmOwnerLoginAction } from '@/server/admin-auth-actions';
import { getStaffEditorialWebOrigin, ownerLoginChallengeCookie, staffSessionTokenPattern } from '@/server/staff-editorial-api';

export const metadata = { title: 'Подтверждение входа | Админка', robots: { index: false, follow: false } };

const errors: Record<string, string> = {
  invalid_code: 'Код не подошёл. Проверьте код в приложении-аутентификаторе.',
  rate_limited: 'Слишком много попыток. Попробуйте позже.',
  service_unavailable: 'Сервис подтверждения временно недоступен.',
  cancel_unconfirmed: 'Сервис не подтвердил отмену. Попробуйте снова.',
};

export default async function OwnerLoginMfaPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (!process.env.DAIBILET_OWNER_RECOVERY_USER_ID?.trim() ||
      !getStaffEditorialWebOrigin((await headers()).get('host'))) notFound();

  const challenge = (await cookies()).get(ownerLoginChallengeCookie)?.value;
  if (!challenge || !staffSessionTokenPattern.test(challenge)) redirect('/admin/login?error=mfa_expired');
  const { error: errorCode } = await searchParams;
  const error = errorCode && Object.hasOwn(errors, errorCode) ? errors[errorCode] : null;

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10">
      <section className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 shadow-sm">
        <div className="mb-7">
          <p className="text-sm font-semibold text-indigo-600">Дайбилет · рабочее пространство</p>
          <h1 className="mt-2 text-2xl font-semibold text-slate-900">Подтверждение входа</h1>
          <p className="mt-2 text-sm text-slate-600">Введите шестизначный код из приложения-аутентификатора.</p>
        </div>
        {error ? <p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</p> : null}
        <form action={confirmOwnerLoginAction} className="space-y-4">
          <label className="block text-sm font-medium text-slate-700">
            Код подтверждения
            <input name="code" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" minLength={6} maxLength={6} required autoFocus
              placeholder="000000" className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2.5 tracking-widest text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100" />
          </label>
          <button className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 font-medium text-white hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-300">Подтвердить</button>
        </form>
        <form action={cancelOwnerLoginAction} className="mt-5">
          <button className="text-sm text-indigo-700 hover:underline">Назад ко входу</button>
        </form>
      </section>
    </main>
  );
}

// Auth decisions are runtime tenant/configuration and request dependent; never prerender a 404.
export const dynamic = 'force-dynamic';
