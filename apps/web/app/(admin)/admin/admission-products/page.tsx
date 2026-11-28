import Link from 'next/link';

import { AdminApiErrorBanner } from '@/components/admin/AdminApiErrorBanner';
import { AdminPagination } from '@/components/admin/AdminPagination';
import { formatAdminNumber } from '@/lib/admin-ui';
import { loadAdminAdmissionProducts } from '@/server/admin-admission-products-data';

export const dynamic = 'force-dynamic';

type PageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const TYPE_LABELS: Record<string, string> = {
  MUSEUM_ENTRY: 'Музей',
  GALLERY_ENTRY: 'Галерея',
  ART_SPACE_ENTRY: 'Арт-пространство',
  EXHIBITION_ENTRY: 'Выставка',
  OBSERVATION_ENTRY: 'Смотровая площадка',
  PARK_ENTRY: 'Парк',
  ATTRACTION_ENTRY: 'Аттракцион',
  ZOO_ENTRY: 'Зоопарк',
  AQUARIUM_ENTRY: 'Океанариум',
  COMPLEX_ENTRY: 'Комплексный входной билет',
  OTHER: 'Другое',
};

const STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Черновик',
  REVIEW: 'На проверке',
  READY: 'Готов к публикации',
  PUBLISHED: 'Опубликован',
  REJECTED: 'Отклонён',
  ARCHIVED: 'В архиве',
};

const VALIDITY_LABELS: Record<string, string> = {
  OPEN_DATE: 'Открытая дата',
  FIXED_WINDOW: 'Фиксированный период',
  VALID_DAYS_AFTER_PURCHASE: 'Срок после покупки',
};

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function formatDate(value: string | null): string {
  if (!value) return 'Не задано';
  const date = new Date(`${value.slice(0, 10)}T12:00:00.000Z`);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(date)
    : 'Не задано';
}

function daysWord(value: number): string {
  const mod100 = value % 100;
  if (mod100 >= 11 && mod100 <= 14) return 'дней';
  const mod10 = value % 10;
  if (mod10 === 1) return 'день';
  if (mod10 >= 2 && mod10 <= 4) return 'дня';
  return 'дней';
}

export default async function AdminAdmissionProductsPage({ searchParams }: PageProps) {
  const raw = await searchParams;
  const q = first(raw.q) || '';
  const page = first(raw.page) || '1';
  const data = await loadAdminAdmissionProducts({ q, page });
  const current = { q: q || undefined };

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">Входные билеты</h2>
          <p className="mt-1 text-sm text-slate-600">
            Классификация и срок действия существующих AdmissionProduct.
          </p>
        </div>
        <span className="rounded-md bg-slate-100 px-2.5 py-1 text-xs text-slate-600">
          Всего: {formatAdminNumber(data.total)}
        </span>
      </header>

      <AdminApiErrorBanner errors={data.errors} />

      <form className="flex flex-wrap gap-2" action="/admin/admission-products" method="get">
        <input
          name="q"
          defaultValue={q}
          placeholder="Поиск по билету, площадке или slug"
          className="min-w-[220px] flex-1 rounded-md border border-slate-200 bg-white px-3 py-2 text-sm"
        />
        <button type="submit" className="rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800">
          Найти
        </button>
      </form>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="min-w-[760px] w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-500">
              <tr>
                <th className="px-3 py-2 font-medium">Билет</th>
                <th className="px-3 py-2 font-medium">Тип</th>
                <th className="px-3 py-2 font-medium">Город и место</th>
                <th className="px-3 py-2 font-medium">Срок</th>
                <th className="px-3 py-2 font-medium">Статус</th>
                <th className="px-3 py-2 font-medium">Действия</th>
              </tr>
            </thead>
            <tbody>
              {data.items.length ? data.items.map((item) => (
                <tr key={item.id} className="border-b border-slate-100 align-top last:border-0">
                  <td className="px-3 py-3">
                    <Link href={`/admin/admission-products/${encodeURIComponent(item.id)}`} className="font-medium text-sky-700 hover:underline">
                      {item.title}
                    </Link>
                    <div className="mt-1 text-xs text-slate-500">{item.category?.title || 'Категория не выбрана'}</div>
                  </td>
                  <td className="px-3 py-3 text-slate-700">{TYPE_LABELS[item.type] || 'Другой тип'}</td>
                  <td className="px-3 py-3 text-slate-600">
                    <div>{item.city?.title || 'Город не указан'}</div>
                    <div className="mt-1 text-xs text-slate-500">{item.venue?.title || 'Площадка не указана'}</div>
                  </td>
                  <td className="px-3 py-3 text-slate-600">
                    <div>{VALIDITY_LABELS[item.validityMode] || 'Режим не указан'}</div>
                    {item.validFrom || item.validTo ? (
                      <div className="mt-1 text-xs text-slate-500">
                        {item.validFrom ? formatDate(item.validFrom) : 'Без начала'} - {item.validTo ? formatDate(item.validTo) : 'Без окончания'}
                      </div>
                    ) : item.validDaysAfterPurchase ? (
                      <div className="mt-1 text-xs text-slate-500">{item.validDaysAfterPurchase} {daysWord(item.validDaysAfterPurchase)} после покупки</div>
                    ) : null}
                  </td>
                  <td className="px-3 py-3 text-slate-700">{STATUS_LABELS[item.status] || 'Статус не указан'}</td>
                  <td className="px-3 py-3">
                    <Link href={`/admin/admission-products/${encodeURIComponent(item.id)}`} className="text-sky-700 hover:underline">
                      Редактировать
                    </Link>
                  </td>
                </tr>
              )) : (
                <tr>
                  <td colSpan={6} className="px-3 py-8 text-center text-slate-500">Входные билеты не найдены.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <AdminPagination basePath="/admin/admission-products" page={data.page} pages={data.pages} total={data.total} current={current} />
    </div>
  );
}
