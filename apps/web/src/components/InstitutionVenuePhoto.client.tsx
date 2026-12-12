'use client';

import type { StaticImageData } from 'next/image';

import { SafeImage } from '@/components/SafeImage.client';
import vitoslavlitsyMobile from './assets/vitoslavlitsy-r20261116-mobile.webp';

const VITOSLAVLITSY_ORIGINAL =
  '/images/venues/veliky-novgorod/muzey-derevyannogo-zodchestva-vitoslavlitsy-r20261116.jpg';
const MOBILE_MEDIA = '(width < 768px)';
const DESKTOP_MEDIA = '(width >= 768px)';

function mobileVenuePhoto(src: string): StaticImageData | undefined {
  return src === VITOSLAVLITSY_ORIGINAL ? vitoslavlitsyMobile : undefined;
}

export function InstitutionVenuePhoto({
  src,
  priority = false,
  sizes,
  className,
}: {
  src: string;
  priority?: boolean;
  sizes: string;
  className: string;
}) {
  const mobile = mobileVenuePhoto(src);
  if (!mobile) {
    return (
      <SafeImage src={src} alt="" fill priority={priority} sizes={sizes} className={className} />
    );
  }

  return (
    <>
      {priority ? (
        <>
          <link rel="preload" as="image" href={mobile.src} media={MOBILE_MEDIA} />
          <link rel="preload" as="image" href={src} media={DESKTOP_MEDIA} />
        </>
      ) : null}
      <picture>
        <source media={MOBILE_MEDIA} srcSet={mobile.src} type="image/webp" />
        {/* Aliased desktop JPG and the pre-generated mobile derivative must bypass runtime encoding. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt=""
          decoding="async"
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : undefined}
          className={['absolute inset-0 h-full w-full', className].join(' ')}
        />
      </picture>
    </>
  );
}
