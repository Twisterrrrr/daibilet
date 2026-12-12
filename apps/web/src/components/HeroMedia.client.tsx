'use client';

import * as React from 'react';
import { getImageProps } from 'next/image';

import { IMAGE_SIZES, SafeImage } from '@/components/SafeImage.client';
import { objectPositionForHeroSrc } from '@/lib/home-hero-images';
import { shouldBypassNextImageOptimizer } from '@/lib/remote-image-bypass';

export type HeroMediaFrame = {
  src: string;
  alt?: string;
  objectPosition?: string;
};

type HeroMediaProps = {
  frames: HeroMediaFrame[];
  /** video loop when provided - skips image rotator */
  videoSrc?: string | null;
  intervalMs?: number;
  className?: string;
  /** Darker overlay for venues-style heroes */
  overlayClassName?: string;
  /** Decorative homepage background: no image request through 768px. */
  desktopOnlyPhoto?: boolean;
};

/**
 * LCP-first hero media: next/image priority on active frame; optional rotator / video loop.
 * Missing objectPosition → pool lookup / face-safe default.
 * Same landscape src on all desktop widths (no ultrawide art-direction zoom).
 */
export function HeroMedia({
  frames,
  videoSrc,
  intervalMs = 7000,
  className = '',
  overlayClassName,
  desktopOnlyPhoto = false,
}: HeroMediaProps) {
  const valid = frames.filter((frame) => Boolean(frame.src?.trim()));
  const [index, setIndex] = React.useState(0);

  React.useEffect(() => {
    if (videoSrc || valid.length <= 1) return;
    const id = window.setInterval(() => {
      if (desktopOnlyPhoto && !window.matchMedia(HERO_DESKTOP_MEDIA).matches) return;
      setIndex((prev) => (prev + 1) % valid.length);
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [videoSrc, valid.length, intervalMs, desktopOnlyPhoto]);

  const active = valid[Math.min(index, Math.max(valid.length - 1, 0))];
  const objectPosition = active?.objectPosition?.trim() || objectPositionForHeroSrc(active?.src);

  return (
    <div className={`pointer-events-none absolute inset-0 overflow-hidden ${className}`.trim()} aria-hidden>
      {videoSrc ? (
        <video
          className={`absolute inset-0 h-full w-full object-cover ${objectPosition}`}
          src={videoSrc}
          autoPlay
          muted
          loop
          playsInline
          poster={active?.src}
        />
      ) : active && desktopOnlyPhoto ? (
        <DesktopHeroPhoto src={active.src} objectPosition={objectPosition} />
      ) : active ? (
        <SafeImage
          src={active.src}
          alt={active.alt || ''}
          fill
          priority
          sizes={IMAGE_SIZES.homeHero}
          className={`object-cover ${objectPosition}`}
        />
      ) : (
        <div className="absolute inset-0 bg-slate-900" />
      )}
      {/* Dark translucent wash so white titles stay readable on busy hero photos */}
      <div className="absolute inset-0 bg-slate-950/35" />
      <div
        className={
          overlayClassName ||
          'absolute inset-0 bg-gradient-to-t from-slate-950/85 via-slate-900/50 to-slate-950/35'
        }
      />
    </div>
  );
}

const HERO_DESKTOP_MEDIA = '(min-width: 769px)';
const TRANSPARENT_PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

function DesktopHeroPhoto({ src, objectPosition }: { src: string; objectPosition: string }) {
  const { props } = getImageProps({
    src: src.trim(),
    alt: '',
    fill: true,
    sizes: IMAGE_SIZES.homeHero,
    unoptimized: shouldBypassNextImageOptimizer(src.trim()),
  });
  const srcSet = props.srcSet ?? props.src;
  return (
    <>
      {props.srcSet ? (
        <link rel="preload" as="image" imageSrcSet={props.srcSet} imageSizes={props.sizes} media={HERO_DESKTOP_MEDIA} />
      ) : (
        <link rel="preload" as="image" href={props.src} media={HERO_DESKTOP_MEDIA} />
      )}
      <picture>
        <source media={HERO_DESKTOP_MEDIA} srcSet={srcSet} sizes={props.sizes} />
        {/* A local placeholder is required: CSS hiding alone still downloads img.src. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={TRANSPARENT_PIXEL}
          alt=""
          fetchPriority="high"
          decoding="async"
          style={props.style}
          className={["object-cover", objectPosition].join(" ")}
        />
      </picture>
    </>
  );
}
