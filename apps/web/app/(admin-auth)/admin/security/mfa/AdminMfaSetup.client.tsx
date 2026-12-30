'use client';

import { useEffect, useState, useTransition, type FormEvent } from 'react';
import { ownerAuthenticatorUri } from '@/lib/admin-mfa-qr';
import { setupOwnerMfa } from '@/server/admin-owner-mfa-enrollment-actions';

const field = 'mt-1.5 block w-full rounded-lg border border-slate-300 px-3 py-2.5 text-slate-900';

export function AdminMfaSetup() {
  const [secret, setSecret] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    setQr(null);
    if (!secret) return;
    let cancelled = false;
    // Local browser encoder. The secret never leaves the page for QR creation.
    void import('qrcode').then(module => module.toDataURL(ownerAuthenticatorUri(secret), { width: 240, margin: 4, errorCorrectionLevel: 'M' }))
      .then(image => { if (!cancelled) setQr(image); })
      .catch(() => {}); // manual setup key remains available
    return () => { cancelled = true; };
  }, [secret]);
  const [error, setError] = useState('');
  const [busy, startTransition] = useTransition();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError('');
    startTransition(async () => {
      try {
        const result = await setupOwnerMfa(form, secret !== null);
        if ('error' in result) setError(result.error);
        else if ('secret' in result) setSecret(result.secret);
        else window.location.replace('/admin/login?mfaEnrolled=1');
      } catch {
        setError('Настройка временно недоступна.');
      }
    });
  }

  return (
    <section className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <h1 className="text-2xl font-semibold text-slate-900">Настройте двухфакторную защиту</h1>
      <p className="mt-2 text-sm text-slate-600">Введите одноразовый код настройки от оператора и пароль персональной учётной записи.</p>
      {error ? <p role="alert" className="mt-4 text-sm text-red-800">{error}</p> : null}
      <form onSubmit={submit} className="mt-5 space-y-4">
        <label className="block text-sm font-medium">Одноразовый код настройки
          <input className={field} autoComplete="off" name="token" type="password" maxLength={43} required />
        </label>
        <label className="block text-sm font-medium">Пароль
          <input className={field} autoComplete="current-password" name="password" type="password" maxLength={1024} required />
        </label>
        {secret ? (
          <div className="space-y-4">
            {qr ? (
              <div className="rounded-lg border border-slate-200 bg-white p-3 text-center">
                <img src={qr} alt="QR для приложения-аутентификатора" width={240} height={240} referrerPolicy="no-referrer" className="mx-auto h-60 w-60" />
                <p className="mt-2 text-xs text-slate-600">Отсканируйте QR в Google Authenticator или другом приложении.</p>
              </div>
            ) : null}
            <p className="text-sm text-slate-600">Добавьте ключ в приложение-аутентификатор и введите текущий код.</p>
            <label className="block text-sm font-medium">Ключ для приложения
              <input className={field + ' font-mono'} id="authenticator-key" readOnly value={secret} />
            </label>
            <label className="block text-sm font-medium">Код из приложения
              <input className={field} name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required />
            </label>
          </div>
        ) : null}
        <button disabled={busy} className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 font-medium text-white disabled:opacity-60">
          {secret ? 'Подтвердить настройку' : 'Создать ключ настройки'}
        </button>
      </form>
    </section>
  );
}
