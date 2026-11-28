import { asNumber } from '@/lib/admin-ui';
import { adminApiFetch } from '@/server/admin-api-fetch';

export type AdminAdmissionCategory = { id: string; slug: string; title: string };
export type AdminAdmissionSubcategory = AdminAdmissionCategory & { categoryId: string };

export type AdminAdmissionProduct = {
  id: string;
  slug: string;
  title: string;
  type: string;
  status: string;
  categoryId: string | null;
  primarySubcategoryId: string | null;
  validityMode: string;
  validFrom: string | null;
  validTo: string | null;
  validDaysAfterPurchase: number | null;
  salesStartsAt: string | null;
  salesEndsAt: string | null;
  updatedAt: string;
  category: AdminAdmissionCategory | null;
  primarySubcategory: AdminAdmissionSubcategory | null;
  city: { title: string; slug: string } | null;
  venue: { title: string; slug: string } | null;
};

export type AdminAdmissionProductPageData = {
  page: number;
  pages: number;
  limit: number;
  total: number;
  items: AdminAdmissionProduct[];
  categories: AdminAdmissionCategory[];
  subcategories: AdminAdmissionSubcategory[];
  errors: string[];
};

const PAGE_SIZE = 25;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function normalizeCategory(raw: unknown): AdminAdmissionCategory | null {
  const row = asRecord(raw);
  const id = String(row.id || '').trim();
  const slug = String(row.slug || '').trim();
  const title = String(row.title || '').trim();
  return id && slug && title ? { id, slug, title } : null;
}

function normalizeSubcategory(raw: unknown): AdminAdmissionSubcategory | null {
  const row = asRecord(raw);
  const category = normalizeCategory(row);
  const categoryId = String(row.categoryId || '').trim();
  return category && categoryId ? { ...category, categoryId } : null;
}

function normalizeProduct(raw: unknown): AdminAdmissionProduct | null {
  const row = asRecord(raw);
  const id = String(row.id || '').trim();
  const slug = String(row.slug || '').trim();
  const title = String(row.title || '').trim();
  if (!id || !slug || !title) return null;
  const cityRaw = asRecord(row.city);
  const venueRaw = asRecord(row.venue);
  const cityTitle = String(cityRaw.title || '').trim();
  const citySlug = String(cityRaw.slug || '').trim();
  const venueTitle = String(venueRaw.title || '').trim();
  const venueSlug = String(venueRaw.slug || '').trim();
  return {
    id,
    slug,
    title,
    type: String(row.type || 'OTHER'),
    status: String(row.status || 'REVIEW'),
    categoryId: row.categoryId == null ? null : String(row.categoryId),
    primarySubcategoryId: row.primarySubcategoryId == null ? null : String(row.primarySubcategoryId),
    validityMode: String(row.validityMode || 'OPEN_DATE'),
    validFrom: row.validFrom == null ? null : String(row.validFrom),
    validTo: row.validTo == null ? null : String(row.validTo),
    validDaysAfterPurchase: row.validDaysAfterPurchase == null ? null : asNumber(row.validDaysAfterPurchase),
    salesStartsAt: row.salesStartsAt == null ? null : String(row.salesStartsAt),
    salesEndsAt: row.salesEndsAt == null ? null : String(row.salesEndsAt),
    updatedAt: String(row.updatedAt || ''),
    category: normalizeCategory(row.category),
    primarySubcategory: normalizeSubcategory(row.primarySubcategory),
    city: cityTitle && citySlug ? { title: cityTitle, slug: citySlug } : null,
    venue: venueTitle && venueSlug ? { title: venueTitle, slug: venueSlug } : null,
  };
}

function normalizeOptions(value: unknown): AdminAdmissionCategory[] {
  return Array.isArray(value)
    ? value.map(normalizeCategory).filter((item): item is AdminAdmissionCategory => Boolean(item))
    : [];
}

function normalizeSubcategoryOptions(value: unknown): AdminAdmissionSubcategory[] {
  return Array.isArray(value)
    ? value.map(normalizeSubcategory).filter((item): item is AdminAdmissionSubcategory => Boolean(item))
    : [];
}

export async function loadAdminAdmissionProducts(input: {
  q?: string;
  page?: string;
}): Promise<AdminAdmissionProductPageData> {
  const page = Math.max(1, Math.floor(asNumber(input.page, 1)));
  const offset = (page - 1) * PAGE_SIZE;
  const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
  const q = String(input.q || '').trim();
  if (q) params.set('q', q);
  try {
    const response = await adminApiFetch(`/api/admin/admission-products?${params.toString()}`);
    if (!response.ok) {
      return emptyPage(page, [`admission products HTTP ${response.status}`]);
    }
    const payload = asRecord(await response.json());
    const items = Array.isArray(payload.items)
      ? payload.items.map(normalizeProduct).filter((item): item is AdminAdmissionProduct => Boolean(item))
      : [];
    const total = asNumber(payload.total);
    return {
      page,
      pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
      limit: PAGE_SIZE,
      total,
      items,
      categories: normalizeOptions(payload.categories),
      subcategories: normalizeSubcategoryOptions(payload.subcategories),
      errors: [],
    };
  } catch (error) {
    return emptyPage(page, [`admission products: ${error instanceof Error ? error.message : 'network error'}`]);
  }
}

export async function loadAdminAdmissionProduct(id: string): Promise<{
  item: AdminAdmissionProduct | null;
  categories: AdminAdmissionCategory[];
  subcategories: AdminAdmissionSubcategory[];
  errors: string[];
}> {
  try {
    const response = await adminApiFetch(`/api/admin/admission-products/${encodeURIComponent(id)}`);
    if (response.status === 404) return { item: null, categories: [], subcategories: [], errors: [] };
    if (!response.ok) {
      return { item: null, categories: [], subcategories: [], errors: [`admission product HTTP ${response.status}`] };
    }
    const payload = asRecord(await response.json());
    return {
      item: normalizeProduct(payload.item),
      categories: normalizeOptions(payload.categories),
      subcategories: normalizeSubcategoryOptions(payload.subcategories),
      errors: [],
    };
  } catch (error) {
    return {
      item: null,
      categories: [],
      subcategories: [],
      errors: [`admission product: ${error instanceof Error ? error.message : 'network error'}`],
    };
  }
}

function emptyPage(page: number, errors: string[]): AdminAdmissionProductPageData {
  return {
    page,
    pages: 1,
    limit: PAGE_SIZE,
    total: 0,
    items: [],
    categories: [],
    subcategories: [],
    errors,
  };
}
