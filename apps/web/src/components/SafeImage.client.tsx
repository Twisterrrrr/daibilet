'use client';

import { PreparedEventImage, usePreparedEventImage } from '@/components/PreparedEventImages.client';
import Image, { type ImageProps } from 'next/image';
import * as React from 'react';

import { blogListingImageFallbacks, listingImageFallbacks } from '@/lib/card-image';
import {
  AFFICHE_POSTER_SIZES,
  BLOG_LISTING_CARD_SIZES,
  BLOG_LISTING_IMAGE_QUALITY,
  CARD_EVENT_SIZES,
  CARD_IMAGE_QUALITY,
  CATALOG_EVENT_CARD_HORIZONTAL_SIZES,
  CATALOG_EVENT_CARD_SIZES,
  CATALOG_IMAGE_QUALITY,
} from '@/lib/catalog-image-sizes';
import { shouldBypassNextImageOptimizer } from '@/lib/remote-image-bypass';
import { venueCardImageFallbacks } from '@/lib/venue-card-image';

export {
  AFFICHE_IMAGE_QUALITY,
  BLOG_LISTING_IMAGE_QUALITY,
  CARD_IMAGE_QUALITY,
  CATALOG_IMAGE_QUALITY,
} from '@/lib/catalog-image-sizes';

export const IMAGE_SIZES = {
  eventCard: CARD_EVENT_SIZES,
  /** Dense `/events` catalog grid only - prefer with CATALOG_IMAGE_QUALITY. */
  eventCardCatalog: CATALOG_EVENT_CARD_SIZES,
  eventCardHorizontal: CATALOG_EVENT_CARD_HORIZONTAL_SIZES,
  /** Editorial city hub / zen poster 3:4 (oversized for landscape->portrait crop). */
  affichePoster: AFFICHE_POSTER_SIZES,
  cityCard: '(max-width: 640px) 68vw, (max-width: 1024px) 218px, 229px',
  /** /places + venue/location cards: 1 / 2 / 3 col, not 100vw */
  institutionCard: '(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw',
  placeCard: '(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw',
  landingCard: '(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw',
  /** Full-width city-hub / catalog landing banners */
  landingBanner: '100vw',
  /** Blog listing / home teaser - prefer with BLOG_LISTING_IMAGE_QUALITY. */
  blogCard: BLOG_LISTING_CARD_SIZES,
  /** Inline body photo (float ~20–28rem or standalone max-w-2xl) */
  blogInline: '(max-width: 640px) 100vw, (max-width: 1024px) 28rem, 42rem',
  /** Blog article hero - full width on mobile, bounded on desktop to avoid oversized Retina downloads. */
  blogHero: '(max-width: 640px) 100vw, (max-width: 1024px) 75vw, 640px',
  blogThumb: '5rem',
  blogFeatured: '(max-width: 768px) 100vw, 60vw',
  searchThumb: '2.5rem',
  favoritesThumb: '4rem',
  /** My Day must-see grid thumb (~4.5–6rem) */
  dayMustSeeThumb: '6rem',
  eventHero: '100vw',
  homeHero: '100vw',
} as const;

type SafeImageProps = Omit<ImageProps, 'src' | 'alt'> & {
  src?: string | null;
  alt?: string;
  /** Shown when src empty or load fails */
  fallback?: React.ReactNode;
};

function mergeImageClassName(
  className: string | undefined,
  loaded: boolean,
): string {
  // Keep consumer transform hover; always own opacity so cards fade in without CLS.
  // `daibilet-media-loading` is the hook for the skeleton: globals.css paints a
  // shimmering sweep on the direct parent (the media box) while the image is in
  // flight, so the gap reads as "loading" instead of a blank slate block.
  return [
    className,
    'transition-[opacity,transform] duration-300',
    loaded ? 'opacity-100' : 'opacity-0 daibilet-media-loading',
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * next/image wrapper: webp/avif via optimizer, graceful fallback on error/empty src.
 * Parent must be `position: relative` when using `fill`.
 * Listing media: opacity fade onLoad (priority/LCP starts visible - no flash).
 */
export function SafeImage({
  src,
  alt = '',
  fallback = null,
  onError,
  onLoad,
  className,
  unoptimized,
  priority,
  ...props
}: SafeImageProps) {
  const [failed, setFailed] = React.useState(false);
  const normalized = typeof src === 'string' ? src.trim() : '';
  // LCP / priority: visible immediately. `fill` images already reserve space via
  // aspect-* parent, so no fade-in needed (avoids CLS). Lazy cards keep opacity-0.
  const [loaded, setLoaded] = React.useState(() => Boolean(priority || props.fill));

  React.useEffect(() => {
    setFailed(false);
    setLoaded(Boolean(priority || props.fill));
  }, [normalized, priority, props.fill]);

  if (!normalized || failed) {
    return <>{fallback}</>;
  }

  // Local /images/* and external CDNs (teplohod, ticketscloud): browser fetches directly.
  // Listing cards: CardSafeImage tries -card then -thumb; this bypass cannot resize originals.
  const bypassOptimizer = shouldBypassNextImageOptimizer(normalized);

  return (
    <Image
      src={normalized}
      alt={alt}
      className={mergeImageClassName(className, loaded)}
      unoptimized={bypassOptimizer || unoptimized}
      priority={priority}
      onLoad={(event) => {
        setLoaded(true);
        onLoad?.(event);
      }}
      onError={(event) => {
        setFailed(true);
        onError?.(event);
      }}
      {...props}
    />
  );
}

/**
 * Listing cards: `-card.jpg` → `-thumb.jpg` (places pack) → original → `fallback`.
 * If `src` is already `-thumb`, thumb is tried first so a missing sidecar
 * falls through to the original instead of an empty placeholder.
 * PDP / heroes should keep using SafeImage with the editorial path.
 */
export function CardSafeImage({ src, fallback = null, ...props }: SafeImageProps) {
  const value = typeof src === 'string' ? src.trim() : '';
  const chain =
    value.startsWith('/images/venues/') && !value.includes('/generated/')
      ? venueCardImageFallbacks(value)
      : listingImageFallbacks(src);
  const prepared = usePreparedEventImage(value);
  if (!chain.length) return <>{fallback}</>;
  const original = chain.reduceRight(
    (next, url) => <SafeImage src={url} fallback={next} {...props} />,
    fallback,
  );
  if (!prepared || !props.priority || !props.fill) return original;
  return <PreparedEventImage key={prepared.small} {...prepared} alt={props.alt} sizes={props.sizes} priority={props.priority} className={props.className} style={props.style} fallback={original} />;
}

/** /blog + home + hub teasers: `*-og.jpg` → `-card` → `-thumb` → original cover. */
export function BlogCardSafeImage({
  slug,
  coverImageUrl,
  fallback = null,
  ...props
}: SafeImageProps & { slug?: string | null; coverImageUrl?: string | null }) {
  const chain = blogListingImageFallbacks({ slug, coverImageUrl });
  if (!chain.length) return <>{fallback}</>;
  return chain.reduceRight(
    (next, url) => <SafeImage src={url} fallback={next} {...props} />,
    fallback,
  );
}

