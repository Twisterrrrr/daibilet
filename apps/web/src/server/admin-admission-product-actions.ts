'use server';

import { revalidatePath, revalidateTag } from 'next/cache';
import { redirect } from 'next/navigation';

import { adminApiFetch } from '@/server/admin-api-fetch';
import { FINANCE_PROJECTION_CACHE_TAG } from '@/server/finance-projection-client';

function text(formData: FormData, key: string): string {
  return String(formData.get(key) || '').trim();
}

function nullableText(formData: FormData, key: string): string | null {
  return text(formData, key) || null;
}

function dateValue(formData: FormData, key: string): string | null {
  const value = text(formData, key);
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`Invalid date field: ${key}`);
  }
  return value;
}

export async function saveAdminAdmissionProductAction(formData: FormData) {
  const id = text(formData, 'id');
  const slug = text(formData, 'slug');
  if (!id || !slug) throw new Error('Missing admission product identity');

  const validityMode = text(formData, 'validityMode');
  const daysRaw = validityMode === 'VALID_DAYS_AFTER_PURCHASE'
    ? text(formData, 'validDaysAfterPurchase')
    : '';
  const validDaysAfterPurchase = daysRaw ? Number(daysRaw) : null;
  if (validDaysAfterPurchase != null && (!Number.isInteger(validDaysAfterPurchase) || validDaysAfterPurchase < 1 || validDaysAfterPurchase > 3650)) {
    throw new Error('Срок после покупки должен быть целым числом от 1 до 3650.');
  }

  const payload = {
    type: text(formData, 'type'),
    categoryId: nullableText(formData, 'categoryId'),
    primarySubcategoryId: nullableText(formData, 'primarySubcategoryId'),
    validityMode,
    validFrom: dateValue(formData, 'validFrom'),
    validTo: dateValue(formData, 'validTo'),
    validDaysAfterPurchase,
    salesStartsAt: dateValue(formData, 'salesStartsAt'),
    salesEndsAt: dateValue(formData, 'salesEndsAt'),
  };

  const response = await adminApiFetch(`/api/admin/admission-products/${encodeURIComponent(id)}/classification`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const reason = response.status === 400 ? 'validation' : response.status === 404 ? 'not-found' : 'api';
    redirect(`/admin/admission-products/${encodeURIComponent(id)}?error=${encodeURIComponent(reason)}`);
  }

  revalidateTag(FINANCE_PROJECTION_CACHE_TAG, { expire: 0 });
  revalidatePath('/events');
  revalidatePath('/sitemap.xml');
  revalidatePath('/sitemaps/admissions.xml');
  revalidatePath('/admissions/[slug]', 'page');
  revalidatePath('/venues/[slug]', 'page');
  revalidatePath('/locations/[slug]', 'page');
  revalidatePath('/cities/[slug]', 'page');
  revalidatePath('/admin/admission-products');
  revalidatePath(`/admin/admission-products/${encodeURIComponent(id)}`);
  redirect(`/admin/admission-products/${encodeURIComponent(id)}?saved=1`);
}
