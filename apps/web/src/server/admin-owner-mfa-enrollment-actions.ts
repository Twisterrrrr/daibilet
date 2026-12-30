'use server';

import { fetchStaffAuth, staffSessionTokenPattern } from './staff-editorial-api';

type EnrollmentResult = { secret: string } | { enabled: true } | { error: string };

export async function setupOwnerMfa(form: FormData, confirm: boolean): Promise<EnrollmentResult> {
  const token = String(form.get('token') || '').trim();
  const password = String(form.get('password') || '');
  const code = String(form.get('code') || '').trim();
  if (!staffSessionTokenPattern.test(token) || !password || password.length > 1024 ||
      (confirm && !/^\d{6}$/u.test(code))) {
    return { error: 'Проверьте код настройки, пароль и код из приложения.' };
  }
  const response = await fetchStaffAuth(confirm ? 'mfa-confirm' : 'mfa-enroll',
    { token, password, ...(confirm ? { code } : {}) });
  if (!response.ok) {
    return { error: response.status === 429 ? 'Слишком много попыток. Попробуйте позже.' :
      response.status >= 500 ? 'Настройка временно недоступна.' : 'Не удалось подтвердить настройку. Проверьте данные и срок действия кода.' };
  }
  const result = await response.json().catch(() => null) as { secret?: string; enabled?: boolean } | null;
  if (confirm && result?.enabled === true) return { enabled: true };
  if (!confirm && typeof result?.secret === 'string' && /^[A-Z2-7]{32}$/u.test(result.secret)) return { secret: result.secret };
  return { error: 'Настройка временно недоступна.' };
}
