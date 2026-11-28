import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

import { AdminApiErrorBanner } from '@/components/admin/AdminApiErrorBanner';
import { formatAdminDateTime } from '@/lib/admin-ui';
import { saveAdminAdmissionProductAction } from '@/server/admin-admission-product-actions';
import { loadAdminAdmissionProduct } from '@/server/admin-admission-products-data';

export const dynamic = 'force-dynamic';

type PageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const PRODUCT_TYPES = [
  ['MUSEUM_ENTRY', 'Музей'],
  ['GALLERY_ENTRY', 'Галерея'],
  ['ART_SPACE_ENTRY', 'Арт-пространство'],
  ['EXHIBITION_ENTRY', 'Выставка'],
  ['OBSERVATION_ENTRY', 'Смотровая площадка'],
  ['PARK_ENTRY', 'Парк'],
  ['ATTRACTION_ENTRY', 'Аттракцион'],
  ['ZOO_ENTRY', 'Зоопарк'],
  ['AQUARIUM_ENTRY', 'Океанариум'],
  ['COMPLEX_ENTRY', 'Комплексный входной билет'],
  ['OTHER', 'Другое'],
] as const;

const VALIDITY_MODES = [
  ['OPEN_DATE', 'Открытая дата'],
  ['FIXED_WINDOW', 'Фиксированный период'],
  ['VALID_DAYS_AFTER_PURCHASE', 'Срок в днях после покупки'],
] as const;

const STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Черновик',
  REVIEW: 'На проверке',
  READY: 'Готов к публикации',
  PUBLISHED: 'Опубликован',
  REJECTED: 'Отклонён',
  ARCHIVED: 'В архиве',
};

const SAVE_ERROR_LABELS: Record<string, string> = {
  validation: 'Проверьте значения полей и соответствие подкатегории категории.',
  'not-found': 'Билет больше не найден. Обновите список.',
  api: 'Сервис не сохранил изменения. Попробуйте ещё раз.',
};

function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] || '' : value || '';
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="block space-y-1.5 text-sm">
      <span className="font-medium text-slate-800">{label}</span>
      {children}
      {hint ? <span className="block text-xs text-slate-500">{hint}</span> : null}
    </label>
  );
}

const inputClass = 'w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900';

export default async function AdminAdmissionProductDetailPage({ params, searchParams }: PageProps) {
  const [{ id }, raw] = await Promise.all([params, searchParams]);
  const data = await loadAdminAdmissionProduct(id);
  if (!data.item && !data.errors.length) notFound();

  const item = data.item;
  const saveError = first(raw.error);
  const saved = first(raw.saved) === '1';
  if (!item) {
    return (
      <div className="space-y-4">
        <Link href="/admin/admission-products" className="text-sm text-sky-700 hover:underline">← К списку билетов</Link>
        <AdminApiErrorBanner errors={data.errors} />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="space-y-2">
        <Link href="/admin/admission-products" className="text-sm text-sky-700 hover:underline">← К списку билетов</Link>
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold text-slate-900">{item.title}</h2>
            <p className="mt-1 text-sm text-slate-600">
              {[item.venue?.title, item.city?.title].filter(Boolean).join(' · ') || 'Место и город не указаны'}
            </p>
          </div>
          {item.status === 'PUBLISHED' ? (
            <Link href={`/admissions/${encodeURIComponent(item.slug)}`} target="_blank" rel="noreferrer" className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50">
              Открыть страницу билета
            </Link>
          ) : null}
        </header>
        <p className="text-xs text-slate-500">
          Статус: {STATUS_LABELS[item.status] || 'Статус не указан'} · Обновлено {formatAdminDateTime(item.updatedAt)}
        </p>
      </div>

      {saved ? <p role="status" className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">Изменения сохранены.</p> : null}
      {saveError ? <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">{SAVE_ERROR_LABELS[saveError] || 'Не удалось сохранить изменения. Попробуйте ещё раз.'}</p> : null}
      <AdminApiErrorBanner errors={data.errors} />

      <form action={saveAdminAdmissionProductAction} className="space-y-5 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
        <input type="hidden" name="id" value={item.id} />
        <input type="hidden" name="slug" value={item.slug} />

        <section className="space-y-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Тип и каталог</h3>
            <p className="mt-1 text-sm text-slate-600">Эти поля дополняют товарную модель и не меняют исторические категории событий.</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Предметный тип">
              <select name="type" defaultValue={item.type} className={inputClass}>
                {PRODUCT_TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </Field>
            <Field label="Категория каталога">
              <select name="categoryId" defaultValue={item.categoryId || ''} className={inputClass}>
                <option value="">Не выбрана</option>
                {data.categories.map((category) => <option key={category.id} value={category.id}>{category.title}</option>)}
              </select>
            </Field>
            <Field label="Подкатегория" hint="Выбор должен относиться к выбранной категории.">
              <select name="primarySubcategoryId" defaultValue={item.primarySubcategoryId || ''} className={inputClass}>
                <option value="">Не выбрана</option>
                {data.subcategories.map((subcategory) => {
                  const parent = data.categories.find((category) => category.id === subcategory.categoryId)?.title;
                  return <option key={subcategory.id} value={subcategory.id}>{parent ? `${parent} · ` : ''}{subcategory.title}</option>;
                })}
              </select>
            </Field>
          </div>
        </section>

        <section className="space-y-4 border-t border-slate-100 pt-5">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Даты посещения и продаж</h3>
            <p className="mt-1 text-sm text-slate-600">Режим продукта не подменяет конкретные сеансы, если они есть у поставщика.</p>
          </div>
          <Field label="Режим действия">
            <select name="validityMode" defaultValue={item.validityMode} className={inputClass}>
              {VALIDITY_MODES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Действует с">
              <input type="date" name="validFrom" defaultValue={item.validFrom || ''} className={inputClass} />
            </Field>
            <Field label="Действует по">
              <input type="date" name="validTo" defaultValue={item.validTo || ''} className={inputClass} />
            </Field>
            <Field label="Дней после покупки" hint="Заполняется только для режима срока после покупки.">
              <input type="number" name="validDaysAfterPurchase" min={1} max={3650} step={1} defaultValue={item.validDaysAfterPurchase ?? ''} className={inputClass} />
            </Field>
            <div className="hidden sm:block" />
            <Field label="Продажи с">
              <input type="date" name="salesStartsAt" defaultValue={item.salesStartsAt || ''} className={inputClass} />
            </Field>
            <Field label="Продажи по">
              <input type="date" name="salesEndsAt" defaultValue={item.salesEndsAt || ''} className={inputClass} />
            </Field>
          </div>
        </section>

        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4">
          <Link href="/admin/admission-products" className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm text-slate-700 hover:bg-slate-50">Отмена</Link>
          <button type="submit" className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800">Сохранить</button>
        </div>
      </form>
    </div>
  );
}
