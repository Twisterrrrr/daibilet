import {
  admissionValidityLabel,
  admissionTypeBadgeLabel,
  formatAdmissionPriceFrom,
  isOpenDateValidity,
  shouldShowAdmissionCta,
  type FinanceAdmissionProduct,
} from '@/lib/finance-projection';

type Props = {
  product: FinanceAdmissionProduct;
  /** Show venue link (city hub cards). */
  showVenue?: boolean;
  className?: string;
};

/**
 * Separate admission card - not an event slot. CTA only when canSell.
 */
export function AdmissionProductCard({ product, showVenue = false, className = '' }: Props) {
  const priceLabel = formatAdmissionPriceFrom(product.priceFromRub);
  const openDate = isOpenDateValidity(product.validityMode);
  const validityLabel = admissionValidityLabel(product);
  const showCta = shouldShowAdmissionCta(product);
  const title = product.shortTitle || product.title;
  const productHref = `/admissions/${encodeURIComponent(product.slug)}`;
  const venueSlug = product.venue?.slug;
  const venueHrefPath = venueSlug ? `/venues/${encodeURIComponent(venueSlug)}` : null;

  return (
    <article
      className={`flex flex-col rounded-2xl border border-slate-200 bg-white p-5 shadow-sm ${className}`}
      data-admission-slug={product.slug}
    >
      <div className="flex flex-wrap gap-2">
        <span className="inline-flex rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800">
          {admissionTypeBadgeLabel(product.type)}
        </span>
        {openDate ? (
          <span className="inline-flex rounded-full bg-sky-50 px-2.5 py-1 text-xs font-semibold text-sky-800">
            Открытая дата
          </span>
        ) : null}
        {validityLabel ? (
          <span className="inline-flex max-w-full rounded-full bg-slate-50 px-2.5 py-1 text-xs font-medium leading-5 text-slate-600">
            {validityLabel}
          </span>
        ) : null}
        {priceLabel ? (
          <span className="inline-flex rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">
            {priceLabel}
          </span>
        ) : null}
      </div>

      <h3 className="mt-3 text-lg font-bold text-slate-950">
        <a
          href={productHref}
          className="rounded-sm hover:text-primary-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-600"
        >
          {title}
        </a>
      </h3>
      {product.shortDescription ? (
        <p className="mt-2 text-sm leading-6 text-slate-600">{product.shortDescription}</p>
      ) : null}

      {showVenue && product.venue ? (
        <p className="mt-2 text-sm text-slate-500">
          {venueHrefPath ? (
            <a href={venueHrefPath} className="font-medium text-primary-700 hover:underline">
              {product.venue.title}
            </a>
          ) : (
            product.venue.title
          )}
          {product.city?.title ? ` · ${product.city.title}` : null}
        </p>
      ) : null}

      <div className="mt-auto flex items-center justify-between gap-3 pt-4">
        <div className="text-sm font-semibold text-slate-900">
          {priceLabel || 'Цена уточняется'}
        </div>
        <a
          href={productHref}
          className="inline-flex min-h-10 items-center justify-center rounded-full bg-primary-600 px-4 text-sm font-semibold text-white hover:bg-primary-700"
        >
          {showCta ? 'Выбрать билет' : 'Подробнее'}
        </a>
      </div>
    </article>
  );
}
