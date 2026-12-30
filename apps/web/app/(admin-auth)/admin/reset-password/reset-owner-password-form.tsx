'use client';

import { useActionState, useEffect, useState } from 'react';
import { confirmOwnerRecoveryAction } from '@/server/admin-auth-actions';

export function ResetOwnerPasswordForm() {
  const [token, setToken] = useState<string | null>(null);
  const [state, action, pending] = useActionState(confirmOwnerRecoveryAction, { error: null });

  useEffect(() => {
    const fragment = window.location.hash.slice(1);
    if (fragment) window.history.replaceState(window.history.state, '', window.location.pathname);
    setToken(previous => /^[A-Za-z0-9_-]{43}$/u.test(fragment) ? fragment : (previous ?? ''));
  }, []);

  if (token === null) return null;
  if (!token) {
    return <p role="alert">Ссылка недействительна или устарела. <a className="text-indigo-700 underline" href="/admin/forgot-password">Запросить новую ссылку</a></p>;
  }
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="token" value={token} />
      {state.error ? <p role="alert">{state.error}</p> : null}
      <label className="block">
        Новый пароль
        <input name="password" type="password" autoComplete="new-password" minLength={16} maxLength={1024} required className="mt-2 block w-full rounded border border-slate-300 p-2" />
      </label>
      <label className="block">
        Повторите новый пароль
        <input name="repeatPassword" type="password" autoComplete="new-password" minLength={16} maxLength={1024} required className="mt-2 block w-full rounded border border-slate-300 p-2" />
      </label>
      <button type="submit" disabled={pending} className="rounded bg-indigo-700 px-4 py-2 text-white disabled:opacity-60">Сменить пароль</button>
    </form>
  );
}
