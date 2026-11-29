'use client';

import * as React from 'react';
import { createPortal } from 'react-dom';
import {
  Calendar as CalendarIcon,
  ChevronDown,
  EyeOff,
  Search,
  SlidersHorizontal,
  Tags,
  Users,
  Wallet,
  X,
} from 'lucide-react';

import { displayCatalogLabel } from '@/lib/catalog-labels';
import {
  normalizeExcludeLandingList,
  pickCatalogExcludeThemeOptions,
  toggleExcludeLanding,
} from '@/lib/catalog-exclude-themes';
import { formatNumber, pluralEvents } from '@/lib/format';

type LandingFacet = { slug: string; title: string; events: number };
type CategoryFacet = { name: string; events: number };

export type AdvancedCatalogFilters = {
  q?: string;
  product?: '' | 'events' | 'admissions';
  category?: string;
  excludeLanding?: string[];
  dateFrom: string;
  dateTo: string;
  /** Preset date: today | tomorrow | weekend | evening */
  date?: string;
  minPrice: string;
  maxPrice: string;
  ageMax: number;
  landing: string;
};

/** Context from toolbar (not edited inside the sheet) for live result preview. */
export type CatalogFilterPreviewContext = {
  q?: string;
  city?: string;
  category?: string;
  sort?: string;
};

export const AGE_FILTER_OPTIONS = [
  { value: 0, label: '0+' },
  { value: 6, label: '6+' },
  { value: 12, label: '12+' },
  { value: 16, label: '16+' },
  { value: 18, label: '18+' },
] as const;

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

const PREVIEW_DEBOUNCE_MS = 350;

const inputCls =
  'h-11 w-full min-w-0 rounded-xl border border-transparent bg-[#F5F5F7] px-3.5 text-base text-[#1A1A1A] outline-none transition hover:bg-[#EBEBED] focus:border-primary focus:bg-white focus-visible:ring-2 focus-visible:ring-primary/30 sm:h-10 sm:text-sm';
const chipCls =
  'catalog-chip inline-btn min-h-10 px-3.5 py-2 sm:min-h-0 sm:px-3 sm:py-1.5 sm:text-xs';
const labelCls = 'mb-2 flex items-center gap-1.5 text-sm font-medium text-[#6E6E73] sm:mb-1.5 sm:text-xs';

function filterChip(active: boolean) {
  return active ? `${chipCls} catalog-chip-on` : `${chipCls} catalog-chip-idle`;
}

function emptyFilters(): AdvancedCatalogFilters {
  return {
    q: '',
    product: '',
    category: '',
    excludeLanding: [],
    dateFrom: '',
    dateTo: '',
    date: '',
    minPrice: 'all',
    maxPrice: 'all',
    ageMax: -1,
    landing: 'all',
  };
}

function formatRuDay(iso: string): string {
  const [year, month, day] = iso.split('-');
  if (!year || !month || !day) return iso;
  return `${day}.${month}.${year}`;
}

function rangeSummary(from: string, to: string): string | null {
  if (!from && !to) return null;
  if (from && to && from === to) return formatRuDay(from);
  if (from && to) return `${formatRuDay(from)} - ${formatRuDay(to)}`;
  if (from) return `с ${formatRuDay(from)}`;
  return `по ${formatRuDay(to!)}`;
}

function buildPreviewQuery(
  context: CatalogFilterPreviewContext,
  draft: AdvancedCatalogFilters,
  minDraft: string,
  maxDraft: string,
): string {
  const params = new URLSearchParams();
  params.set('limit', '1');
  const q = draft.q?.trim() || context.q?.trim();
  const category = draft.category || context.category;
  if (q) params.set('q', q);
  if (context.city) params.set('city', context.city);
  if (draft.product) params.set('product', draft.product);
  if (category) params.set('category', category);
  if (context.sort && context.sort !== 'time') params.set('sort', context.sort);

  const hasRange = Boolean(draft.dateFrom || draft.dateTo);
  if (hasRange) {
    if (draft.dateFrom) params.set('from', draft.dateFrom);
    if (draft.dateTo) params.set('to', draft.dateTo);
  } else if (draft.date) {
    params.set('date', draft.date);
  }

  const minPrice = minDraft.trim() ? Number(minDraft.trim()) : NaN;
  const maxPrice = maxDraft.trim() ? Number(maxDraft.trim()) : NaN;
  if (Number.isFinite(minPrice)) params.set('minPrice', String(minPrice));
  if (Number.isFinite(maxPrice)) params.set('maxPrice', String(maxPrice));
  if (draft.ageMax >= 0) params.set('ageMax', String(draft.ageMax));
  if (draft.landing && draft.landing !== 'all') params.set('landing', draft.landing);
  const excluded = normalizeExcludeLandingList(draft.excludeLanding);
  if (excluded.length) params.set('excludeLanding', excluded.join(','));

  return params.toString();
}

function pluralVariants(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod100 >= 11 && mod100 <= 19) return `${formatNumber(count)} вариантов`;
  if (mod10 === 1) return `${formatNumber(count)} вариант`;
  if (mod10 >= 2 && mod10 <= 4) return `${formatNumber(count)} варианта`;
  return `${formatNumber(count)} вариантов`;
}

function isPricePreset(minDraft: string, maxDraft: string, min: string, max: string) {
  return minDraft === min && maxDraft === max;
}

export function CatalogAdvancedFiltersPanel({
  open,
  filters,
  categories,
  landings,
  previewContext,
  onApply,
  onClose,
  onReset,
}: {
  open: boolean;
  filters: AdvancedCatalogFilters;
  categories?: CategoryFacet[];
  landings: LandingFacet[];
  previewContext?: CatalogFilterPreviewContext;
  onApply: (next: AdvancedCatalogFilters) => void;
  onClose: () => void;
  onReset: () => void;
}) {
  const [mounted, setMounted] = React.useState(false);
  const [draft, setDraft] = React.useState(filters);
  const [minDraft, setMinDraft] = React.useState(filters.minPrice === 'all' ? '' : filters.minPrice);
  const [maxDraft, setMaxDraft] = React.useState(filters.maxPrice === 'all' ? '' : filters.maxPrice);
  const [dateOpen, setDateOpen] = React.useState(false);
  const [previewTotal, setPreviewTotal] = React.useState<number | null>(null);
  const [previewLoading, setPreviewLoading] = React.useState(false);
  const dialogRef = React.useRef<HTMLDivElement>(null);
  const fromInputRef = React.useRef<HTMLInputElement>(null);
  const titleId = React.useId();
  const excludedThemes = normalizeExcludeLandingList(draft.excludeLanding);
  const excludeThemeOptions = pickCatalogExcludeThemeOptions(landings, excludedThemes);
  const categoryOptions = (categories || []).filter(
    (item) => item.events > 0 || item.name === draft.category,
  );

  React.useEffect(() => {
    setMounted(true);
  }, []);

  React.useEffect(() => {
    if (!open) return;
    setDraft(filters);
    setMinDraft(filters.minPrice === 'all' ? '' : filters.minPrice);
    setMaxDraft(filters.maxPrice === 'all' ? '' : filters.maxPrice);
    setDateOpen(Boolean(filters.dateFrom || filters.dateTo));
  }, [open, filters]);

  React.useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  React.useEffect(() => {
    if (!open) return;
    const root = dialogRef.current;
    if (!root) return;

    const previouslyFocused = document.activeElement as HTMLElement | null;
    const focusable = () =>
      Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true',
      );

    const frame = window.requestAnimationFrame(() => {
      const nodes = focusable();
      (nodes.find((el) => el.tagName === 'INPUT' || el.tagName === 'BUTTON') ?? nodes[0])?.focus();
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const nodes = focusable();
      if (!nodes.length) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKeyDown);
      previouslyFocused?.focus?.();
    };
  }, [open, onClose]);

  React.useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setPreviewLoading(true);
    const timer = window.setTimeout(() => {
      const qs = buildPreviewQuery(previewContext || {}, draft, minDraft, maxDraft);
      fetch(`/api/public/events?${qs}`, { signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) throw new Error('preview_failed');
          return response.json() as Promise<{ total?: number }>;
        })
        .then((payload) => {
          setPreviewTotal(typeof payload.total === 'number' ? payload.total : 0);
        })
        .catch((error) => {
          if (error instanceof Error && error.name === 'AbortError') return;
          setPreviewTotal(null);
        })
        .finally(() => {
          if (!controller.signal.aborted) setPreviewLoading(false);
        });
    }, PREVIEW_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, draft, minDraft, maxDraft, previewContext]);

  const patchDraft = (patch: Partial<AdvancedCatalogFilters>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  const isoDay = (date: Date) => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };

  const apply = () => {
    onApply({
      ...draft,
      minPrice: minDraft.trim() ? minDraft.trim() : 'all',
      maxPrice: maxDraft.trim() ? maxDraft.trim() : 'all',
    });
  };

  const resetDraft = () => {
    const cleared = emptyFilters();
    setDraft(cleared);
    setMinDraft('');
    setMaxDraft('');
    setDateOpen(false);
    onReset();
  };

  const openDateRange = () => {
    setDateOpen(true);
    window.requestAnimationFrame(() => {
      fromInputRef.current?.focus();
      try {
        fromInputRef.current?.showPicker?.();
      } catch {
        /* native picker not available */
      }
    });
  };

  const clearDates = () => {
    patchDraft({ dateFrom: '', dateTo: '', date: '' });
    setDateOpen(false);
  };

  const dateLabel = rangeSummary(draft.dateFrom, draft.dateTo);

  const applyLabel =
    previewTotal == null
      ? previewLoading
        ? 'Считаем…'
        : 'Показать варианты'
      : previewTotal === 0
        ? 'Нет подходящих событий'
        : `Показать ${pluralVariants(previewTotal)}`;

  if (!mounted || !open) return null;

  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-end justify-center sm:items-start sm:px-4 sm:pt-16 md:pt-24">
      <button
        type="button"
        aria-label="Закрыть фильтры"
        className="absolute inset-0 bg-slate-900/45 backdrop-blur-[2px]"
        onClick={onClose}
      />
      <div
        ref={dialogRef}
        id="advanced-filters-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative flex max-h-[min(92vh,44rem)] w-full flex-col overflow-hidden rounded-t-[1.25rem] bg-white shadow-card-hover sm:max-h-[min(85vh,40rem)] sm:max-w-2xl sm:rounded-card"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <SlidersHorizontal aria-hidden className="h-4 w-4 shrink-0 text-[#6E6E73]" strokeWidth={1.75} />
            <h2 id={titleId} className="truncate text-base font-semibold text-[#1A1A1A]">
              Фильтры
            </h2>
            {previewTotal != null && !previewLoading ? (
              <span className="truncate text-xs text-[#6E6E73]">{pluralEvents(previewTotal)}</span>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-btn grid h-10 w-10 place-items-center rounded-xl text-[#6E6E73] transition hover:bg-[#F5F5F7] hover:text-[#1A1A1A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            aria-label="Закрыть"
          >
            <X aria-hidden className="h-5 w-5" strokeWidth={1.75} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-3 sm:px-5 sm:py-4">
          <div className="space-y-7">
            {/* Search */}
            <section>
              <div className="mb-2.5 flex items-center gap-2">
                <span className="grid h-7 w-7 place-items-center rounded-lg bg-blue-50 text-blue-600"><Search className="h-3.5 w-3.5" strokeWidth={2} /></span>
                <h3 className="text-sm font-semibold text-slate-800">Поиск</h3>
              </div>
              <div className="relative">
                <Search aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" strokeWidth={1.75} />
                <input id="catalog-advanced-search" type="search" value={draft.q || ''} onChange={(event) => patchDraft({ q: event.target.value })} placeholder="Название, место или артист" className={`${inputCls} pl-10`} />
              </div>
            </section>

            <section>
              <label htmlFor="catalog-advanced-product" className={labelCls}>
                Тип предложения
              </label>
              <div className="relative">
                <select
                  id="catalog-advanced-product"
                  value={draft.product || ''}
                  onChange={(event) => patchDraft({ product: event.target.value as AdvancedCatalogFilters['product'] })}
                  className={`${inputCls} appearance-none pr-10`}
                >
                  <option value="">Все предложения</option>
                  <option value="events">События и экскурсии</option>
                  <option value="admissions">Входные билеты</option>
                </select>
                <ChevronDown aria-hidden className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6E6E73]" strokeWidth={1.75} />
              </div>
            </section>

            {categoryOptions.length ? (
              <section>
                <div className={labelCls}>
                  <Tags aria-hidden className="h-3.5 w-3.5 text-slate-400" />
                  Категория
                </div>
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Категория события">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!draft.category}
                    onClick={() => patchDraft({ category: '' })}
                    className={filterChip(!draft.category)}
                  >
                    Все
                  </button>
                  {categoryOptions.map((item) => {
                    const active = draft.category === item.name;
                    return (
                      <button
                        key={item.name}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => patchDraft({ category: active ? '' : item.name })}
                        className={filterChip(active)}
                      >
                        {displayCatalogLabel(item.name)}
                        <span className={active ? 'text-white/65' : 'text-slate-400'}>
                          {formatNumber(item.events)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>
            ) : null}

            <section>
              <div className="mb-2.5 flex items-center gap-2">
                <span className="grid h-7 w-7 place-items-center rounded-lg bg-amber-50 text-amber-600"><CalendarIcon className="h-3.5 w-3.5" strokeWidth={2} /></span>
                <h3 className="text-sm font-semibold text-slate-800">Дата</h3>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {[
                  { label: 'Сегодня', days: 0 },
                  { label: 'Завтра', days: 1 },
                  { label: 'Неделя', days: 7 },
                  { label: 'Выходные', days: 5 },
                ].map((item) => {
                  const today = new Date();
                  const to = new Date(today);
                  to.setDate(today.getDate() + item.days);
                  const fromIso = isoDay(today);
                  const toIso = isoDay(to);
                  const active = !draft.date && draft.dateFrom === fromIso && draft.dateTo === toIso;
                  return (
                    <button key={item.label} type="button" onClick={() => { patchDraft({ dateFrom: fromIso, dateTo: toIso, date: '' }); setDateOpen(false); }} className={filterChip(active)}>
                      {item.label}
                    </button>
                  );
                })}
                <button type="button" onClick={() => (dateOpen ? clearDates() : openDateRange())} className={filterChip(dateOpen || Boolean(draft.dateFrom || draft.dateTo))}>
                  {dateLabel || 'Свой период'}
                </button>
              </div>
              {dateOpen ? (
                <div className="mt-2.5 flex items-center gap-2">
                  <input ref={fromInputRef} type="date" value={draft.dateFrom} onChange={(e) => patchDraft({ dateFrom: e.target.value, date: '' })} aria-label="Дата начала" className={inputCls} />
                  <span className="text-xs text-slate-400">—</span>
                  <input type="date" value={draft.dateTo} min={draft.dateFrom || undefined} onChange={(e) => patchDraft({ dateTo: e.target.value, date: '' })} aria-label="Дата конца" className={inputCls} />
                  {(draft.dateFrom || draft.dateTo) && (
                    <button type="button" onClick={clearDates} className="shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-slate-500 hover:bg-slate-100">Сбросить</button>
                  )}
                </div>
              ) : null}
            </section>

            <section>
              <div className="mb-2.5 flex items-center gap-2">
                <span className="grid h-7 w-7 place-items-center rounded-lg bg-emerald-50 text-emerald-600"><Wallet className="h-3.5 w-3.5" strokeWidth={2} /></span>
                <h3 className="text-sm font-semibold text-slate-800">Цена, ₽</h3>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  min={0}
                  step={100}
                  inputMode="numeric"
                  value={minDraft}
                  placeholder="от"
                  aria-label="Цена от, руб."
                  onChange={(event) => setMinDraft(event.target.value)}
                  className={inputCls}
                />
                <input
                  type="number"
                  min={0}
                  step={100}
                  inputMode="numeric"
                  value={maxDraft}
                  placeholder="до"
                  aria-label="Цена до, руб."
                  onChange={(event) => setMaxDraft(event.target.value)}
                  className={inputCls}
                />
              </div>
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {[
                  { label: 'Бесплатно', min: '0', max: '0' },
                  { label: 'до 1 000 ₽', min: '', max: '1000' },
                  { label: '1 000 - 3 000 ₽', min: '1000', max: '3000' },
                  { label: 'от 3 000 ₽', min: '3000', max: '' },
                ].map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => {
                      setMinDraft(item.min);
                      setMaxDraft(item.max);
                    }}
                    className={filterChip(isPricePreset(minDraft, maxDraft, item.min, item.max))}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </section>

            <section className="space-y-5">
              <div>
                <div className="mb-2.5 flex items-center gap-2">
                  <span className="grid h-7 w-7 place-items-center rounded-lg bg-rose-50 text-rose-600"><Users className="h-3.5 w-3.5" strokeWidth={2} /></span>
                  <h3 className="text-sm font-semibold text-slate-800">Возраст</h3>
                </div>
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Возрастное ограничение">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={draft.ageMax < 0}
                    onClick={() => patchDraft({ ageMax: -1 })}
                    className={filterChip(draft.ageMax < 0)}
                  >
                    Любой
                  </button>
                  {AGE_FILTER_OPTIONS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={draft.ageMax === option.value}
                      onClick={() => patchDraft({ ageMax: option.value })}
                      className={filterChip(draft.ageMax === option.value)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              {landings.length ? (
                <div>
                  <label htmlFor="catalog-advanced-landing" className={labelCls}>
                    Подборка
                  </label>
                  <div className="relative">
                    <select
                      id="catalog-advanced-landing"
                      value={draft.landing}
                      onChange={(event) =>
                        patchDraft({
                          landing: event.target.value,
                          excludeLanding:
                            event.target.value === 'all' ? draft.excludeLanding : [],
                        })
                      }
                      className={`${inputCls} appearance-none pr-10`}
                    >
                      <option value="all">Все подборки</option>
                      {landings.map((item) => {
                        const empty = item.events <= 0 && draft.landing !== item.slug;
                        return (
                          <option key={item.slug} value={item.slug} disabled={empty}>
                            {item.title} · {formatNumber(item.events)}
                            {empty ? ' (нет)' : ''}
                          </option>
                        );
                      })}
                    </select>
                    <ChevronDown
                      aria-hidden
                      className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6E6E73]"
                      strokeWidth={1.75}
                    />
                  </div>
                </div>
              ) : null}

              {excludeThemeOptions.length ? (
                <div>
                  <div className={labelCls}>
                    <EyeOff aria-hidden className="h-3.5 w-3.5 text-slate-400" />
                    Не показывать
                  </div>
                  <div className="flex flex-wrap gap-1.5" role="group" aria-label="Исключить темы">
                    {excludeThemeOptions.map((option) => {
                      const active = excludedThemes.includes(option.slug);
                      return (
                        <button
                          key={option.slug}
                          type="button"
                          aria-pressed={active}
                          title={option.label}
                          onClick={() =>
                            patchDraft({
                              landing: 'all',
                              excludeLanding:
                                toggleExcludeLanding(excludedThemes, option.slug) || [],
                            })
                          }
                          className={filterChip(active)}
                        >
                          {option.chip}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </section>
          </div>
        </div>

        <div className="sticky bottom-0 flex shrink-0 items-center gap-2 border-t border-slate-100/80 bg-white px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5">
          <button
            type="button"
            onClick={resetDraft}
            className="inline-btn h-11 min-w-[6.5rem] rounded-xl px-4 text-sm font-semibold text-[#6E6E73] transition hover:bg-[#F5F5F7] hover:text-[#1A1A1A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 sm:h-10"
          >
            Сбросить
          </button>
          <button
            type="button"
            onClick={apply}
            disabled={previewTotal === 0}
            aria-disabled={previewTotal === 0}
            className={
              previewTotal === 0
                ? 'inline-btn h-11 flex-1 cursor-not-allowed rounded-xl bg-[#F5F5F7] px-4 text-sm font-semibold text-slate-400 sm:h-10'
                : 'inline-btn btn-primary h-11 flex-1 rounded-xl px-4 text-sm font-semibold sm:h-10'
            }
          >
            {applyLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
