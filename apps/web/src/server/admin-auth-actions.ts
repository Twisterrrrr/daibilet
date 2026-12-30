'use server';

import { cookies, headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';

import { fetchStaffAuth, getStaffEditorialWebOrigin, ownerLoginChallengeCookie, staffSessionTokenPattern } from './staff-editorial-api';

const staffCookie = 'daibilet_admin_session';
const options = { httpOnly: true, sameSite: 'lax', secure: true, path: '/admin' } as const;
const queue = '/admin/rewrite-queue';

const challengeOptions = { httpOnly: true, sameSite: 'strict', secure: true, path: '/admin/login' } as const;
const mfaPage = '/admin/login/mfa';

function readSessionCookie(response: Response) {
  const token = response.headers.get('set-cookie')?.match(/^daibilet_admin_session=([^;]+)/u)?.[1];
  return token && staffSessionTokenPattern.test(token) ? token : null;
}

export async function loginAdminAction(formData: FormData): Promise<never> {
  if (!getStaffEditorialWebOrigin((await headers()).get('host'))) notFound();
  const email = String(formData.get('email') || '').trim().toLowerCase();
  const password = String(formData.get('password') || '');
  const returnUrl = formData.get('returnUrl') === '/admin/rewrite-publish' ? '/admin/rewrite-publish' : queue;
  const loginError = (error: string): never => redirect('/admin/login?error=' + error + '&returnUrl=' + encodeURIComponent(returnUrl));
  if (!email || email.length > 254 || !password || password.length > 1024) return loginError('invalid_input');

  const response = await fetchStaffAuth('login', { email, password });
  if (!response.ok) {
    return loginError(response.status === 429 ? 'rate_limited' :
      response.status === 503 ? 'service_unavailable' : 'invalid_credentials');
  }
  const result = await response.json().catch(() => null) as { ok?: unknown; challenge?: unknown; expiresIn?: unknown } | null;
  if (!result) return loginError('service_unavailable');
  const jar = await cookies();
  if (typeof result.challenge === 'string' && staffSessionTokenPattern.test(result.challenge) &&
      typeof result.expiresIn === 'number' && Number.isInteger(result.expiresIn) && result.expiresIn > 0 && result.expiresIn <= 300) {
    jar.set(ownerLoginChallengeCookie, result.challenge, { ...challengeOptions, maxAge: result.expiresIn });
    redirect(mfaPage);
  }
  const token = readSessionCookie(response);
  if (result.ok !== true || !token) return loginError('service_unavailable');
  if (jar.has(ownerLoginChallengeCookie)) jar.set(ownerLoginChallengeCookie, '', { ...challengeOptions, maxAge: 0 });
  jar.set(staffCookie, token, { ...options, maxAge: 30 * 24 * 60 * 60 });
  redirect(returnUrl);
}

async function requireOwnerLoginPost() {
  const incoming = await headers();
  const origin = getStaffEditorialWebOrigin(incoming.get('host'));
  if (!origin || incoming.get('origin') !== origin.origin) notFound();
  return cookies();
}

export async function confirmOwnerLoginAction(formData: FormData): Promise<never> {
  const jar = await requireOwnerLoginPost();
  const token = jar.get(ownerLoginChallengeCookie)?.value;
  if (!token || !staffSessionTokenPattern.test(token)) redirect('/admin/login?error=mfa_expired');
  const code = String(formData.get('code') || '').trim();
  if (!/^\d{6}$/u.test(code)) redirect(mfaPage + '?error=invalid_code');
  const response = await fetchStaffAuth('mfa-login-verify', { token, code });
  if (response.status === 400) redirect(mfaPage + '?error=invalid_code');
  if (response.status === 429) redirect(mfaPage + '?error=rate_limited');
  if (response.status === 401) {
    jar.set(ownerLoginChallengeCookie, '', { ...challengeOptions, maxAge: 0 });
    redirect('/admin/login?error=mfa_expired');
  }
  const session = response.ok ? readSessionCookie(response) : null;
  if (!session) redirect(mfaPage + '?error=service_unavailable');
  jar.set(ownerLoginChallengeCookie, '', { ...challengeOptions, maxAge: 0 });
  jar.set(staffCookie, session, { ...options, maxAge: 30 * 24 * 60 * 60 });
  redirect('/admin/owner-account');
}

export async function cancelOwnerLoginAction(): Promise<never> {
  const jar = await requireOwnerLoginPost();
  const token = jar.get(ownerLoginChallengeCookie)?.value;
  if (token && staffSessionTokenPattern.test(token)) {
    const response = await fetchStaffAuth('mfa-login-cancel', { token });
    if (!response.ok) redirect(mfaPage + '?error=cancel_unconfirmed');
    jar.set(ownerLoginChallengeCookie, '', { ...challengeOptions, maxAge: 0 });
  }
  redirect('/admin/login');
}

async function requireRecoveryOrigin() {
  if (!process.env.DAIBILET_OWNER_RECOVERY_USER_ID?.trim() ||
      !getStaffEditorialWebOrigin((await headers()).get('host'))) notFound();
}

export async function requestOwnerRecoveryAction(formData: FormData): Promise<never> {
  await requireRecoveryOrigin();
  const email = String(formData.get('email') || '').trim().toLowerCase();
  if (!email || email.length > 254) redirect('/admin/forgot-password?error=invalid');
  const response = await fetchStaffAuth('forgot-password', { email });
  if (!response.ok) redirect('/admin/forgot-password?error=unavailable');
  redirect('/admin/forgot-password?sent=1');
}

export async function confirmOwnerRecoveryAction(
  _previous: { error: string | null }, formData: FormData,
): Promise<{ error: string | null }> {
  await requireRecoveryOrigin();
  const token = String(formData.get('token') || '');
  const password = String(formData.get('password') || '');
  if (!staffSessionTokenPattern.test(token)) return { error: 'Ссылка недействительна или устарела.' };
  if (password.length < 16 || password.length > 1024 || password !== formData.get('repeatPassword')) {
    return { error: 'Введите одинаковый пароль длиной не менее 16 символов в обоих полях.' };
  }
  const response = await fetchStaffAuth('reset-password', { token, password });
  if (response.status === 400) return { error: 'Ссылка недействительна или устарела.' };
  if (!response.ok) return { error: 'Сервис восстановления временно недоступен.' };
  (await cookies()).set(staffCookie, '', { ...options, maxAge: 0 });
  redirect('/admin/login?passwordReset=1');
}

export async function logoutAdminAction(): Promise<never> {
  const incoming = await headers();
  const origin = getStaffEditorialWebOrigin(incoming.get('host'));
  if (!origin || incoming.get('origin') !== origin.origin) notFound();
  const jar = await cookies();
  const token = jar.get(staffCookie)?.value;
  const response = token ? await fetchStaffAuth('logout', undefined, token) : null;
  jar.set(staffCookie, '', { ...options, maxAge: 0 });
  redirect(response && !response.ok ? '/admin/login?error=logout_unconfirmed' : '/admin/login');
}
