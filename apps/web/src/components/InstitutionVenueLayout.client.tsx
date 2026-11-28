'use client';

import * as React from 'react';
import {
  Car,
  CheckCircle2,
  Clock,
  ExternalLink,
  MapPin,
  Navigation as NavigationIcon,
  Share2,
  Ticket,
} from 'lucide-react';

import { AddToDayRouteButton } from '@/components/AddToDayRouteButton.client';
import { CityHubSectionHeading } from '@/components/CityHubSectionHeading';
import { HubEventsAfficheRail } from '@/components/HubEventsAfficheRail.client';
import { YandexMapEmbed } from '@/components/YandexMapEmbed';
import { VenueNearbyMiniGrid } from '@/components/VenueNearbyMiniGrid.client';
import { VenueAdmissionBlock } from '@/components/VenueAdmissionBlock';
import { VenueBreadcrumbsNav } from '@/components/VenueBreadcrumbsNav.client';
import { VenueEditorialTicketsBlock } from '@/components/VenueEditorialTicketsBlock';
import { VenueStickyCashier } from '@/components/VenueStickyCashier.client';
import {
  isAddressEchoWayToFind,
  nonEmptyLogisticsText,
} from '@/components/VenueLogisticsBlock';
import { IMAGE_SIZES, SafeImage } from '@/components/SafeImage.client';
import { resolveCityTimeZone } from '@/lib/city-timezone';
import { resolveVenueHeroImage } from '@/lib/city-place-images';
import { formatPublicTitle } from '@/lib/format-public-title';
import { dedupeVenueLinkedEvents } from '@/lib/day-route-score';
import { formatStreetAddress } from '@/lib/address';
import type { FinanceAdmissionProduct } from '@/lib/finance-projection';
import { build2gisRouteUrl } from '@/lib/maps';
import { resolveNearestMetroStationName } from '@/lib/nearest-metro';
import {
  hasVenueCommercialCenter,
  resolveVenuePrimaryCta,
} from '@/lib/venue-cta';
import {
  applyVenueEditorialOverlay,
  formatVenueMetroLabel,
  resolveVenueMetroSource,
  resolveVenueCuratedFaqItems,
  resolveVenueEditorialContent,
  resolveVenueGalleryImages,
  venueFeatureChips,
} from '@/lib/venue-editorial-content';
import {
  OPEN_DATE_HOURS_HOLIDAY_NOTE,
  resolveVenueOpenNowStatus,
  resolveVenueOpeningHours,
} from '@/lib/venue-opening-hours';
import {
  filterSimilarInstitutionVenues,
  normalizeVenueKind,
  resolvePublicVenueType,
  resolveVenueAboutHeading,
  splitVenueLabeledProse,
  splitVenueProseParagraphs,
} from '@/lib/venue-meta';
import { venueKindLabel } from '@/lib/venue-kind-mapping';
import { resolveVenueExperienceProfile } from '@/lib/venue-experience-profile';
import { eventHref, venueHref } from '@/lib/routes';
import type {
  PublicSessionDto,
  PublicVenueDto,
  PublicVenueLinkedEventDto,
  PublicVenuePageDto,
} from '@daibilet/contracts/public';

const MUSEUM_ART_KINDS = new Set(['museum', 'art_space', 'museum_art_space']);

export function InstitutionVenueLayout({
  venue: venueProp,
  stats: _stats,
  sessions = [],
  relatedVenues,
  stopEvents = [],
  nearbyEvents: _nearbyEvents = [],
  pagePayload,
  admissionProducts = [],
  children,
}: {
  venue: PublicVenueDto;
  stats: PublicVenuePageDto['stats'];
  sessions: PublicSessionDto[];
  relatedVenues: PublicVenueDto[];
  stopEvents?: PublicVenueLinkedEventDto[];
  nearbyEvents?: PublicVenueLinkedEventDto[];
  pagePayload: PublicVenuePageDto;
  admissionProducts?: FinanceAdmissionProduct[];
  children?: React.ReactNode;
}) {
  void _stats;
  void _nearbyEvents;
  const venue = React.useMemo(() => applyVenueEditorialOverlay(venueProp), [venueProp]);
  const hasPdpDocument = Boolean(pagePayload.pdp);
  const title = venue.seoH1 || venue.title || venue.name;
  const streetAddress = formatStreetAddress(venue.address, { city: venue.city });
  const hasMap = Boolean(venue.latitude && venue.longitude);
  const isTheatre = normalizeVenueKind(venue.type) === 'theater';
  const publicType = resolvePublicVenueType(venue.type, venue.name);
  const experience = React.useMemo(
    () => resolveVenueExperienceProfile({ type: venue.type, name: venue.name }),
    [venue.type, venue.name],
  );
  const isMuseumOrArt = MUSEUM_ART_KINDS.has(publicType);
  const typeLabel = venueKindLabel(venue.type, venue.name);
  const aboutHeading = React.useMemo(
    () => resolveVenueAboutHeading(venue.type, venue.title || venue.name),
    [venue.type, venue.title, venue.name],
  );
  const editorial = React.useMemo(
    () => resolveVenueEditorialContent(venue.slug),
    [venue.slug],
  );
  const intro =
    editorial?.heroLead ||
    venue.shortDescription ||
    venue.description ||
    `${venue.name} - ${typeLabel.toLowerCase()} в ${venue.city}. Афиша, билеты и ближайшие сеансы.`;
  const categories = Object.entries(venue.categories || {}).sort((a, b) => b[1] - a[1]);
  const openingHours = React.useMemo(
    () => resolveVenueOpeningHours(venue.slug),
    [venue.slug],
  );
  const resolvedMetroName = React.useMemo(
    () =>
      resolveNearestMetroStationName({
        latitude: venue.latitude,
        longitude: venue.longitude,
        city: venue.city,
        citySlug: venue.citySlug,
        metroStation:
          nonEmptyLogisticsText(venue.metroStation) || editorial?.metroStation || null,
      }),
    [venue.latitude, venue.longitude, venue.city, venue.citySlug, venue.metroStation, editorial?.metroStation],
  );
  const metroLabel = React.useMemo(
    () => formatVenueMetroLabel(resolvedMetroName),
    [resolvedMetroName],
  );
  // Owner rule: a stored station wins over the computed one, and when both are
  // empty the block must not render at all. Record which one is showing so a
  // wrong station can be traced to bad coordinates rather than bad data.
  const metroSource = React.useMemo(
    () =>
      resolveVenueMetroSource(
        nonEmptyLogisticsText(venue.metroStation) || editorial?.metroStation || null,
        resolvedMetroName,
      ),
    [resolvedMetroName, venue.metroStation, editorial?.metroStation],
  );
  const faqItems = React.useMemo(() => resolveVenueCuratedFaqItems(venue.slug), [venue.slug]);
  const featureChips = React.useMemo(
    () => venueFeatureChips(editorial?.features),
    [editorial?.features],
  );
  const uniqueStopEvents = React.useMemo(() => dedupeVenueLinkedEvents(stopEvents), [stopEvents]);
  const stopExcursionCount =
    uniqueStopEvents.length > 0 ? uniqueStopEvents.length : Number(venue.stopEventCount ?? 0);
  const hasStopExcursions = stopExcursionCount > 0;
  /** Stop-on-route excursions stay in main column; plain «nearby events» towel is sidebar-only. */
  const stopExcursions = hasStopExcursions ? uniqueStopEvents.slice(0, 5) : [];
  const hasInternalLcTickets = admissionProducts.length > 0;
  const hasAfisha = sessions.length > 0;
  /** Same rail density as city hub «Ближайшие события» (poster cards). */
  const nextSessions = sessions.slice(0, 24);
  const showFaq = faqItems.length > 0;
  const phone = nonEmptyLogisticsText(editorial?.phone);
  const website = nonEmptyLogisticsText(editorial?.website);
  const websiteLabel = editorial?.websiteLabel || 'Официальный сайт';
  const verifiedOfficialSite = pagePayload.pdp?.content.sources?.find((source) =>
    /официальн.{0,20}сайт/i.test(source.title || '') && /^https:\/\//i.test(source.url || ''),
  )?.url || null;
  const officialSiteUrl = website || verifiedOfficialSite;
  const wayTipRaw =
    nonEmptyLogisticsText(venue.wayToFind) || nonEmptyLogisticsText(editorial?.wayToFind);
  const wayTip =
    wayTipRaw && !isAddressEchoWayToFind(wayTipRaw, venue.address, venue.city) ? wayTipRaw : null;
  const visitTips = nonEmptyLogisticsText(editorial?.visitTips);
  const showVisitSection = hasPdpDocument
    ? Boolean(openingHours?.lines?.length)
    : Boolean(openingHours?.lines?.length || visitTips || wayTip);
  const editorialTicketsHref = String(editorial?.tickets?.href || '').trim();
  /** Editorial commercial block only when no LC and no live afisha (XOR). */
  const showEditorialTickets = Boolean(
    !hasInternalLcTickets && !hasAfisha && editorialTicketsHref,
  );
  const editorialTickets = editorialTicketsHref
    ? {
        href: editorialTicketsHref,
        ...(typeof editorial?.tickets?.priceFromRub === 'number' &&
        Number.isFinite(editorial.tickets.priceFromRub) &&
        editorial.tickets.priceFromRub > 0
          ? { priceFromRub: editorial.tickets.priceFromRub }
          : {}),
        ...(editorial?.tickets?.badge ? { badge: editorial.tickets.badge } : {}),
      }
    : null;
  const showCommercialCenter = hasVenueCommercialCenter({
    hasAdmission: hasInternalLcTickets,
    hasProgram: hasAfisha,
    showEditorialTickets,
  });
  /** One commercial surface in #center: LC | featured afisha | editorial. */
  const commercialKind: 'admission' | 'afisha' | 'editorial' | null = hasInternalLcTickets
    ? 'admission'
    : hasAfisha
      ? 'afisha'
      : showEditorialTickets
        ? 'editorial'
        : null;
  const resolvedPrimaryCta = resolveVenuePrimaryCta({
    hasAdmission: hasInternalLcTickets,
    hasProgram: hasAfisha,
    editorialTickets: !hasInternalLcTickets ? editorialTickets : null,
    hasVisitAnchor: showVisitSection,
    admissionLabel: experience.admissionCtaLabel,
    programLabel: experience.programCtaLabel,
  });
  const primaryCta = resolvedPrimaryCta || (officialSiteUrl
    ? {
        kind: 'official_site' as const,
        href: officialSiteUrl,
        label: isMuseumOrArt ? 'Актуальная программа' : 'Официальный сайт',
        external: true,
      }
    : hasMap
      ? { kind: 'visit' as const, href: '#contacts', label: 'Как добраться' }
      : null);
  const cashierHint = openingHours?.lines?.[0] || (officialSiteUrl ? websiteLabel : null) || null;
  const similarVenues = React.useMemo(
    () => filterSimilarInstitutionVenues(venue, relatedVenues, 4),
    [venue, relatedVenues],
  );
  const showSimilarTab = stopExcursions.length > 0;
  const hookFactText = String(venue.hookFact || editorial?.hookFact || '').trim();
  const heroImage = resolveVenueHeroImage(venue.slug, venue.heroImageUrl) || venue.heroImageUrl;
  const galleryImages = React.useMemo(
    () =>
      resolveVenueGalleryImages({
        slug: venue.slug,
        heroImageUrl: heroImage,
      }),
    [venue.slug, heroImage],
  );
  const showHoursOrContacts = Boolean(openingHours?.lines?.length || phone || website);
  const addressWithCity = streetAddress && venue.city && !streetAddress.toLocaleLowerCase().includes(venue.city.toLocaleLowerCase())
    ? `${streetAddress}, ${venue.city}`
    : streetAddress || venue.city;
  const heroAddressLine = [addressWithCity, metroLabel].filter(Boolean).join(' · ');
  const seoSections = editorial?.seoSections || [];
  const aboutProse = String(editorial?.aboutBody || '').trim()
    || (venue.description && venue.description !== intro ? venue.description : '');
  const heroBadges = React.useMemo(() => {
    const candidates = [typeLabel, ...(editorial?.badges || []), ...featureChips.slice(0, 2).map((chip) => chip.label), ...categories.slice(0, 2).map(([name]) => name)];
    const seen = new Set<string>();
    return candidates.flatMap((candidate) => {
      const label = String(candidate || '').trim();
      const key = label.toLocaleLowerCase().replace(/\s+/g, ' ');
      if (!label || seen.has(key) || seen.size >= 2) return [];
      seen.add(key);
      return [label];
    });
  }, [editorial?.badges, typeLabel, featureChips, categories]);

  const cityTz = React.useMemo(
    () => resolveCityTimeZone(venue.city, venue.citySlug),
    [venue.city, venue.citySlug],
  );
  const [openNowStatus, setOpenNowStatus] = React.useState<'open' | 'closed' | 'unknown'>('unknown');
  React.useEffect(() => {
    if (!isMuseumOrArt || !openingHours?.lines?.length) {
      setOpenNowStatus('unknown');
      return;
    }
    setOpenNowStatus(
      resolveVenueOpenNowStatus({
        lines: openingHours.lines,
        timeZone: cityTz,
      }),
    );
  }, [isMuseumOrArt, openingHours?.lines, cityTz]);

  const heroGradient = isTheatre
    ? 'bg-gradient-to-t from-rose-950/90 via-slate-900/55 to-slate-900/20'
    : 'bg-gradient-to-t from-slate-900/90 via-slate-900/50 to-slate-900/25';

  const stickyTabs = React.useMemo(() => {
    const tabs: Array<readonly [string, string]> = [];
    if (pagePayload.pdp) {
      const sections = (pagePayload.pdp.content.sections || []).filter((section) =>
        Boolean(section.title?.trim() || section.body?.trim() || section.items?.length),
      );
      if (pagePayload.pdp.content.summary?.trim()) tabs.push(['#about', 'О месте']);
      sections.slice(0, 2).forEach((section, index) => {
        tabs.push([`#pdp-section-${index}`, section.title?.trim() || 'Подробнее']);
      });
      if (sections.length > 2) tabs.push(['#pdp-more-sections', 'Ещё о месте']);
      if (hasInternalLcTickets) tabs.push(['#venue-admission', 'Входные билеты']);
      if (hasAfisha) tabs.push(['#venue-program', 'События и экскурсии']);
      if (tabs.length > 1) return tabs;
      return [];
    }
    if (hasInternalLcTickets) tabs.push(['#venue-admission', 'Входные билеты']);
    if (hasAfisha) tabs.push(['#venue-program', 'События и экскурсии']);
    if (!hasInternalLcTickets && !hasAfisha && showCommercialCenter) tabs.push(['#center', 'Билеты']);
    tabs.push(['#about', aboutHeading]);
    if (showVisitSection) tabs.push(['#visit', 'Как посетить']);
    if (showFaq) tabs.push(['#faq', 'Вопросы']);
    if (showSimilarTab) tabs.push(['#similar', 'Экскурсии']);
    return tabs;
  }, [
    aboutHeading,
    pagePayload.pdp,
    showCommercialCenter,
    hasInternalLcTickets,
    hasAfisha,
    showVisitSection,
    showFaq,
    showSimilarTab,
  ]);

  const share = () => {
    if (navigator.share) {
      void navigator.share({ title: venue.name, url: window.location.href });
    } else {
      void navigator.clipboard?.writeText(window.location.href);
    }
  };

  return (
    <div
      className="bg-white pb-24 lg:pb-0"
      data-venue-pdp-editorial
      data-venue-pdp-md
      data-venue-experience={experience.id}
    >
      <section className="relative isolate grid w-full overflow-hidden bg-slate-900 text-white aspect-square md:aspect-auto md:min-h-80 lg:min-h-[30rem]">
        <div className="absolute inset-0">
          {heroImage ? (
            <SafeImage
              src={heroImage}
              alt=""
              fill
              priority
              sizes={IMAGE_SIZES.eventHero}
              className="object-cover object-[center_20%] opacity-85"
            />
          ) : (
            <div className={`h-full w-full ${isTheatre ? 'bg-gradient-to-br from-rose-800 to-slate-950' : 'bg-gradient-to-br from-indigo-800 to-slate-950'}`} />
          )}
          <div className={`absolute inset-0 ${heroGradient}`} />
        </div>

        <div className="container-page absolute inset-0 z-10 flex flex-col justify-between pb-5 pt-3 md:pb-14 md:pt-4">
          <VenueBreadcrumbsNav payload={pagePayload} overlay />
          <div className="grid gap-6 md:grid-cols-[1fr_auto] md:items-end">
            <div className="max-w-2xl">
              <div className="mb-3 flex flex-wrap items-center gap-2">
                {openNowStatus === 'open' ? (
                  <span
                    className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-3 py-1 text-xs font-semibold text-white shadow-sm"
                    data-venue-open-now
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-white" aria-hidden="true" />
                    Открыто сейчас
                  </span>
                ) : null}
                {heroBadges.map((badge) => (
                  <span
                    key={badge}
                    className="inline-flex items-center rounded-full bg-black/35 px-3 py-1 text-xs font-semibold text-white backdrop-blur-sm"
                  >
                    {badge}
                  </span>
                ))}
              </div>

              <h1 className="font-display text-2xl font-extrabold leading-tight text-white sm:text-4xl md:text-5xl">{title}</h1>
              {heroAddressLine ? (
                <p className="mt-2 flex items-start gap-1.5 text-sm text-white/90 md:hidden">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{heroAddressLine}</span>
                </p>
              ) : null}

              {heroAddressLine ? (
                <div className="mt-4 hidden items-start gap-1.5 text-sm text-white/90 md:inline-flex">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{heroAddressLine}</span>
                </div>
              ) : null}

              {!hasPdpDocument && intro ? (
                <p className="mt-4 hidden max-w-xl text-base leading-relaxed text-white/90 md:block">{intro}</p>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2 md:justify-end">
              {primaryCta ? (
                <a
                  href={primaryCta.href}
                  {...(primaryCta.external
                    ? { target: '_blank', rel: 'noreferrer' as const }
                    : {})}
                  className={`inline-flex min-h-11 items-center gap-2 rounded-full px-5 py-3 text-sm font-bold shadow-lg transition hover:opacity-95 ${
                    isTheatre ? 'bg-rose-500 text-white hover:bg-rose-600' : 'bg-primary-600 text-white hover:bg-primary-700'
                  }`}
                >
                  {primaryCta.kind === 'official_site' ? (
                    <ExternalLink className="h-4 w-4" />
                  ) : (
                    <Ticket className="h-4 w-4" />
                  )}
                  {primaryCta.label}
                  {primaryCta.external ? <ExternalLink className="h-3.5 w-3.5" /> : null}
                </a>
              ) : null}
              <AddToDayRouteButton
                variant="dark"
                iconOnly
                className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/60"
                venue={{
                  id: venue.id,
                  slug: venue.slug,
                  title: venue.title || venue.name,
                  city: venue.city,
                  citySlug: venue.citySlug,
                  href: venueHref(venue),
                  imageUrl: heroImage,
                  address: venue.address,
                  latitude: venue.latitude,
                  longitude: venue.longitude,
                }}
              />
              <button
                type="button"
                onClick={share}
                aria-label="Поделиться"
                title="Поделиться"
                className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/60"
              >
                <Share2 className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </section>

      {!hasPdpDocument && intro ? (
        <div className="border-b border-slate-200 bg-white md:hidden">
          <div className="container-page py-4 text-sm text-slate-700">
            <p className="leading-relaxed text-slate-600">{intro}</p>
          </div>
        </div>
      ) : null}

      {openingHours?.lines?.[0] ? (
        <div
          className="hidden border-b border-slate-200 bg-white md:block"
          data-venue-meta-row
        >
          <div className="container-page flex flex-wrap items-center gap-x-5 gap-y-1 py-3 text-sm text-slate-600">
            {openingHours?.lines?.[0] ? (
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 shrink-0 text-primary-600" />
                {openingHours.lines[0]}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {stickyTabs.length > 1 ? <nav className="sticky top-[var(--site-header-height)] z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="container-page flex gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {stickyTabs.map(([href, label]) => (
            <a
              key={href}
              href={href}
              className="shrink-0 px-4 py-3 text-sm font-medium text-slate-700 hover:text-primary-600"
            >
              {label}
            </a>
          ))}
        </div>
      </nav> : null}

      <div className="container-page grid grid-cols-[minmax(0,1fr)] gap-8 py-8 lg:grid-cols-3">
        <div className="space-y-8 lg:col-span-2">
          {showCommercialCenter && commercialKind ? (
            <div
              id="center"
              className="scroll-mt-24 space-y-8"
              data-venue-commercial-center
              data-venue-commercial-kind={commercialKind}
            >
              {commercialKind === 'admission' ? (
                <VenueAdmissionBlock products={admissionProducts} />
              ) : null}
              {commercialKind === 'editorial' && editorialTickets ? (
                <VenueEditorialTicketsBlock
                  tickets={editorialTickets}
                  ctaLabel={experience.admissionCtaLabel}
                />
              ) : null}
              {commercialKind === 'afisha' && nextSessions.length > 0 ? (
                <section className="space-y-5" data-venue-upcoming-events>
                  <CityHubSectionHeading
                    title={experience.featuredProgramTitle}
                    description={experience.featuredProgramDescription}
                    editorial
                    actions={
                      <a
                        href="#venue-program"
                        className="shrink-0 text-sm font-semibold text-primary-700 hover:underline"
                      >
                        {experience.allProgramLabel} →
                      </a>
                    }
                  />
                  <HubEventsAfficheRail
                    sessions={nextSessions}
                    ariaLabel="Ближайшие события площадки"
                  />
                </section>
              ) : null}
            </div>
          ) : null}

          {children ? children : null}

          {!hasPdpDocument && galleryImages.length >= 2 ? (
            <section
              className="scroll-mt-24"
              data-venue-gallery
              aria-label="Фотогалерея"
            >
              <div className="flex gap-3 overflow-x-auto pb-1 [scrollbar-width:thin]">
                {galleryImages.map((src) => (
                  <div
                    key={src}
                    className="relative h-36 w-56 shrink-0 overflow-hidden rounded-xl bg-slate-100 sm:h-44 sm:w-72"
                  >
                    <SafeImage
                      src={src}
                      alt=""
                      fill
                      sizes="(max-width: 640px) 14rem, 18rem"
                      className="object-cover"
                    />
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {!hasPdpDocument ? <section id="about" className="scroll-mt-24">
            <h2 className="font-display text-xl font-bold tracking-tight text-zinc-950 sm:text-2xl">
              {aboutHeading}
            </h2>
            {editorial?.heroLead ? (
              <p className="venue-md-body mt-5" data-venue-md-prose>
                {editorial.heroLead}
              </p>
            ) : null}
            {/* Checkmarks only in this top «about» block - SEO sections stay plain prose. */}
            {editorial?.highlights?.length ? (
              <ul className="mt-5 space-y-2.5" data-venue-highlights>
                {editorial.highlights.map((item) => (
                  <li key={item} className="venue-md-body flex items-start gap-2.5">
                    <CheckCircle2 className="mt-1 h-4 w-4 shrink-0 text-emerald-500" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            ) : categories.length > 0 ? (
              <ul className="mt-5 space-y-2.5" data-venue-highlights>
                {categories.slice(0, 6).map(([name]) => (
                  <li key={name} className="venue-md-body flex items-start gap-2.5">
                    <CheckCircle2 className="mt-1 h-4 w-4 shrink-0 text-emerald-500" />
                    <span>{name}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {aboutProse
              ? splitVenueProseParagraphs(aboutProse).map((paragraph, index) => (
                  <p
                    key={paragraph.slice(0, 48)}
                    data-venue-md-prose
                    className={`venue-md-body ${index === 0 ? 'mt-5' : 'mt-3'}`}
                  >
                    {paragraph}
                  </p>
                ))
              : null}
          </section> : null}

          {!hasPdpDocument && hookFactText ? (
            <p className="venue-md-body" data-venue-hook-fact data-venue-md-prose>
              {hookFactText}
            </p>
          ) : null}

          {!hasPdpDocument && seoSections.length > 0 ? (
            <section
              id="venue-guide"
              className="scroll-mt-24 space-y-8"
              data-venue-seo-sections
            >
              {seoSections.map((section) => (
                <div key={section.h2} className="space-y-3">
                  <h2 className="font-display text-xl font-bold tracking-tight text-zinc-950 sm:text-2xl">
                    {section.h2}
                  </h2>
                  {splitVenueProseParagraphs(section.body).map((paragraph) => {
                    const labeled = splitVenueLabeledProse(paragraph);
                    return (
                      <p
                        key={paragraph.slice(0, 48)}
                        data-venue-md-prose
                        className="venue-md-body"
                      >
                        {labeled ? (
                          <>
                            <strong>{labeled.label}:</strong> {labeled.rest}
                          </>
                        ) : (
                          paragraph
                        )}
                      </p>
                    );
                  })}
                </div>
              ))}
            </section>
          ) : null}

          {showVisitSection ? (
            <section id="visit" className="scroll-mt-24">
              <h2 className="text-xl font-bold text-slate-900">Как посетить</h2>
              {openingHours?.lines?.length ? (
                <div className="mt-5" data-venue-opening-hours>
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <Clock className="h-4 w-4 text-primary-600" />
                    Часы работы
                  </div>
                  <ul className="mt-3 space-y-1 text-sm leading-6 text-slate-700">
                    {openingHours.lines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                  <p className="mt-4 text-xs leading-5 text-slate-500">{OPEN_DATE_HOURS_HOLIDAY_NOTE}</p>
                </div>
              ) : null}
              {!hasPdpDocument && visitTips ? (
                <p className="venue-md-body mt-6 rounded-xl bg-slate-50 p-4" data-venue-visit-tips>
                  {visitTips}
                </p>
              ) : null}
              {!hasPdpDocument && wayTip ? (
                <p className="venue-md-body mt-4 text-slate-600" data-venue-way-tip-inline>
                  {wayTip}
                </p>
              ) : null}
            </section>
          ) : null}

          {!hasPdpDocument && showFaq ? (
            <section id="faq" className="scroll-mt-24">
              <h2 className="font-display text-xl font-bold tracking-tight text-zinc-950 sm:text-2xl">
                Вопросы
              </h2>
              <div className="mt-8 space-y-8">
                {faqItems.map((item) => (
                  <div key={item.question}>
                    <h3 className="text-base font-bold leading-snug text-zinc-950">{item.question}</h3>
                    <p className="venue-md-body mt-3" data-venue-faq-answer>
                      {item.answer}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </div>

        <aside className="scroll-mt-24 lg:sticky lg:top-[calc(var(--site-header-height)+3.5rem)] lg:self-start">
          <div className="space-y-4">
            {primaryCta ? (
              <VenueStickyCashier
                cta={primaryCta}
                hint={cashierHint}
                tone={isTheatre ? 'theater' : 'default'}
              />
            ) : null}
            <div id="contacts" className="scroll-mt-24 overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-sm">
              <div className="space-y-3 p-5">
                <div className="text-sm font-semibold text-zinc-950">Где находится</div>
                <ul className="space-y-3 text-sm text-zinc-700">
                  {streetAddress || venue.city ? (
                    <li className="flex items-start gap-2">
                      <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary-600" />
                      <span>
                        {streetAddress || venue.city}
                        {streetAddress && venue.city && !streetAddress.includes(venue.city)
                          ? `, ${venue.city}`
                          : ''}
                      </span>
                    </li>
                  ) : null}
                  {metroLabel ? (
                    <li className="flex items-start gap-2">
                      <span className="shrink-0" aria-hidden="true">
                        🚇
                      </span>
                      <span data-metro-source={metroSource}>{metroLabel}</span>
                    </li>
                  ) : null}
                  {wayTip ? (
                    <li className="flex items-start gap-2" data-venue-way-tip>
                      <NavigationIcon className="mt-0.5 h-4 w-4 shrink-0 text-primary-600" />
                      <span className="leading-relaxed text-zinc-600">{wayTip}</span>
                    </li>
                  ) : null}
                </ul>
              </div>
              {hasMap ? (
                <>
                  <YandexMapEmbed
                    lat={venue.latitude!}
                    lng={venue.longitude!}
                    title={`Карта: ${venue.name}`}
                    className="h-44 w-full border-t border-zinc-100"
                  />
                  <div className="flex flex-wrap gap-2 border-t border-zinc-100 p-3">
                    <a
                      href={`https://yandex.ru/maps/?pt=${venue.longitude},${venue.latitude}&z=17&l=map`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-2 rounded-full bg-zinc-900 px-4 py-2 text-xs font-semibold text-white hover:bg-primary-600"
                    >
                      <NavigationIcon className="h-3.5 w-3.5" />
                      Яндекс.Карты
                    </a>
                    <a
                      href={build2gisRouteUrl(venue.latitude!, venue.longitude!)}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-2 rounded-full border border-zinc-200 px-4 py-2 text-xs font-semibold text-zinc-700 hover:bg-zinc-50"
                    >
                      <Car className="h-3.5 w-3.5" />
                      Маршрут в 2ГИС
                    </a>
                  </div>
                </>
              ) : null}
            </div>

            {showHoursOrContacts ? (
              <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm">
                {openingHours?.lines?.length ? (
                  <div data-venue-opening-hours-sidebar>
                    <div className="flex items-center gap-2 text-sm font-semibold text-zinc-950">
                      <Clock className="h-4 w-4 text-primary-600" />
                      Часы работы
                    </div>
                    <ul className="mt-3 space-y-1 text-sm leading-6 text-zinc-700">
                      {openingHours.lines.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                    <p className="mt-3 text-xs leading-5 text-zinc-500">{OPEN_DATE_HOURS_HOLIDAY_NOTE}</p>
                  </div>
                ) : null}
                {phone || website ? (
                  <ul
                    className={`space-y-2 text-sm text-zinc-700 ${
                      openingHours?.lines?.length ? 'mt-4 border-t border-zinc-100 pt-4' : ''
                    }`}
                  >
                    {phone ? (
                      <li>
                        <a href={`tel:${phone.replace(/[^\d+]/g, '')}`} className="hover:text-primary-700">
                          {phone}
                        </a>
                      </li>
                    ) : null}
                    {website ? (
                      <li>
                        <a
                          href={website}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-medium text-primary-700 hover:underline"
                        >
                          {websiteLabel}
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      </li>
                    ) : null}
                  </ul>
                ) : null}
              </div>
            ) : null}

            {similarVenues.length > 0 ? (
              <VenueNearbyMiniGrid venues={similarVenues} limit={4} />
            ) : null}
          </div>
        </aside>
      </div>

      {stopExcursions.length > 0 ? (
        <div className="border-t border-zinc-200 bg-white">
          <div className="container-page space-y-4 py-10 sm:py-12" id="similar">
            <h2 className="font-display text-2xl font-extrabold tracking-tight text-zinc-950 sm:text-3xl">
              Также можно посетить
            </h2>
            <p className="text-sm leading-6 text-zinc-500">
              Маршруты с явной остановкой у этой площадки.
            </p>
            <ul className="divide-y divide-zinc-100" data-venue-linked-events-deduped>
              {stopExcursions.map((event) => (
                <li key={event.id}>
                  <a
                    href={`/events/${encodeURIComponent(event.slug)}`}
                    className="block truncate py-2.5 text-sm font-medium text-zinc-900 transition hover:text-primary-700"
                  >
                    {formatPublicTitle(event.title)}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

    </div>
  );
}
