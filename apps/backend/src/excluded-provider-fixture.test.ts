import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import { prisma } from '@daibilet/db';
import { closePublicEventDb } from './public-event-db.js';
import { buildPublicEventDto, buildPublicEventSchedulePage, clearPublicEventDtoCache } from './public-event.dto.js';
import { buildPublicSearchResultsDto } from './public-search.dto.js';
import { buildPublicVenuePage } from './public-venue-read.js';
import { buildPublicVenueDto, buildPublicVenuesDto, clearPublicVenueDtoCache } from './public-venue.dto.js';
import { createDb } from './db.js';
import { resolveProjectRoot } from './project-root.js';
import {
  EXCLUDED_HP_CITY_ID,
  EXCLUDED_HP_OLD_EVENT_ID,
  EXCLUDED_HP_ORGANIZER_ID,
  EXCLUDED_HP_PARENT_PRODUCT_ID,
  EXCLUDED_HP_VENUE_ID,
  isExcludedHpProviderCatalogSession,
  isExcludedHpProviderEvent,
  loadExcludedHpEventPageSlugs,
} from './excluded-provider-scope.js';

const legacyDb = createDb(resolveProjectRoot(import.meta.url));

after(async () => {
  clearPublicEventDtoCache();
  clearPublicVenueDtoCache();
  await closePublicEventDb();
  await prisma.$disconnect().catch(() => undefined);
});

test('HP exclusion uses organizer identity and exact historical keys, never a title alone', () => {
  const base = {
    venueId: 'venue_other',
    cityId: 'city_other',
    sourceLinks: [{ sourceId: 'src_ticketscloud', sourceCode: 'TICKETSCLOUD', externalId: 'x', metaExternalId: null, organizerId: null }],
  };
  assert.equal(isExcludedHpProviderEvent({ ...base, eventId: 'evt_new', title: 'Комбо 1' }), false);
  assert.equal(isExcludedHpProviderEvent({ ...base, eventId: 'evt_new', title: 'Музей Гарри Поттера' }), false);
  assert.equal(isExcludedHpProviderEvent({
    ...base,
    eventId: 'evt_new',
    title: 'Любое новое название',
    sourceLinks: [{ ...base.sourceLinks[0], organizerId: EXCLUDED_HP_ORGANIZER_ID }],
  }), true);
  assert.equal(isExcludedHpProviderEvent({
    ...base,
    eventId: 'evt_new',
    title: 'Музей Гарри Поттера',
    venueId: EXCLUDED_HP_VENUE_ID,
    cityId: EXCLUDED_HP_CITY_ID,
    sourceLinks: [{ ...base.sourceLinks[0], organizerId: 'organizer-other' }],
  }), false);
  assert.equal(isExcludedHpProviderEvent({
    ...base,
    eventId: 'evt_other',
    venueId: 'venue_novosibirsk',
    cityId: 'city_1496747',
    title: 'Музей Гарри Поттера',
  }), false);
  assert.equal(isExcludedHpProviderEvent({ ...base, eventId: EXCLUDED_HP_OLD_EVENT_ID, title: 'Любое' }), true);
  assert.equal(isExcludedHpProviderEvent({
    ...base,
    eventId: 'evt_historical',
    title: 'Любое',
    sourceLinks: [{ ...base.sourceLinks[0], metaExternalId: EXCLUDED_HP_PARENT_PRODUCT_ID }],
  }), true);
  assert.equal(isExcludedHpProviderEvent({
    ...base,
    eventId: 'evt_historical_venue',
    title: 'Не важно',
    venueId: EXCLUDED_HP_VENUE_ID,
    cityId: EXCLUDED_HP_CITY_ID,
  }), true);
  assert.equal(isExcludedHpProviderEvent({
    ...base,
    eventId: 'evt_teplohod',
    venueId: EXCLUDED_HP_VENUE_ID,
    cityId: EXCLUDED_HP_CITY_ID,
    sourceLinks: [{ sourceId: 'src_teplohod', sourceCode: 'TEPLOHOD', externalId: '123', metaExternalId: null, organizerId: null }],
  }), false);
  assert.equal(isExcludedHpProviderCatalogSession({
    venueId: EXCLUDED_HP_VENUE_ID, cityId: EXCLUDED_HP_CITY_ID, purchaseProvider: 'TICKETSCLOUD', groupKey: 'x',
  }), true);
  assert.equal(isExcludedHpProviderCatalogSession({
    venueId: EXCLUDED_HP_VENUE_ID, cityId: EXCLUDED_HP_CITY_ID, purchaseProvider: 'TEPLOHOD', groupKey: 'teplohod|x',
  }), false);
});

const prismaQuery = async (sql: string, params: unknown[]) =>
  prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(sql, ...params);

function hexId() {
  return randomUUID().replace(/-/g, '').slice(0, 24);
}

async function ensureCity(id: string, slug: string, title: string) {
  try {
    return await prisma.city.upsert({
      where: { id },
      update: {},
      create: { id, slug, title, isDestination: true },
    });
  } catch {
    const existing = await prisma.city.findFirst({ where: { OR: [{ id }, { slug }] } });
    if (existing) return existing;
    throw new Error('city fixture unavailable');
  }
}

test('excluded HP supplier is removed from detail, schedule, alias, mixed groups, search and sitemap pages', { timeout: 120_000 }, async () => {
  const key = randomUUID().slice(0, 8);
  const token = `hp210${key}`;
  const future = new Date(Date.now() + 14 * 86_400_000);
  const eventIds: string[] = [];
  const pageIds: string[] = [];
  const venueIds: string[] = [];
  const rawExternalIds: string[] = [];
  const sourceLinkIds: string[] = [];
  let sourceId = 'src_ticketscloud';
  let createdSource = false;
  let createdNskCityId: string | null = null;

  const ensureTcSource = async () => {
    const existing = await prisma.source.findUnique({ where: { code: 'TICKETSCLOUD' } });
    if (existing) { sourceId = existing.id; return existing; }
    createdSource = true;
    return prisma.source.create({ data: { id: 'src_ticketscloud', code: 'TICKETSCLOUD', name: 'Ticketscloud' } });
  };

  const addEvent = async (input: {
    id?: string; slug?: string; title: string; cityId: string; venueId: string;
    status?: 'READY' | 'PUBLISHED' | 'HIDDEN' | 'DRAFT'; isIndexable?: boolean;
    organizerId?: string | null; metaExternalId?: string | null; externalId?: string;
    organizerMetadata?: boolean; overrideTitle?: string; mergeGroupKey?: string;
  }) => {
    const id = input.id || `evt_${hexId()}`;
    const externalId = input.externalId || id.replace(/^evt_/, '');
    const slug = input.slug || `${token}-${id}`;
    eventIds.push(id);
    rawExternalIds.push(externalId);
    await prisma.event.create({
      data: {
        id, slug, title: input.title, kind: 'RECURRING',
        status: input.status || 'READY', sourceStatus: 'PUBLIC',
        primaryCityId: input.cityId, venueId: input.venueId,
        isIndexable: input.isIndexable ?? true,
      },
    });
    if (input.overrideTitle || input.mergeGroupKey) {
      await prisma.eventOverride.create({
        data: {
          id: `override_${id}`,
          eventId: id,
          ...(input.overrideTitle ? { title: input.overrideTitle } : {}),
          ...(input.mergeGroupKey ? { mergeGroupKey: input.mergeGroupKey } : {}),
        },
      });
    }
    const linkId = `link_${hexId()}`;
    sourceLinkIds.push(linkId);
    await prisma.eventSourceLink.create({
      data: {
        id: linkId, eventId: id, sourceId, externalId,
        metaExternalId: input.metaExternalId ?? null,
        sourceUrl: `https://ticketscloud.org/v1/widgets/common?event=${externalId}`,
      },
    });
    if (input.organizerId && input.organizerMetadata !== false) {
      await prisma.rawImportRecord.create({
        data: {
          id: `raw_meta_${hexId()}`, sourceId, entityType: 'event_provider_metadata', externalId,
          payload: { organizerId: input.organizerId, seller: null, artistIds: [] },
        },
      });
    }
    await prisma.eventSession.create({
      data: {
        id: `sess_${hexId()}`, eventId: id, startsAt: future, endsAt: new Date(future.getTime() + 3_600_000),
        sourceStatus: 'PUBLIC', isActive: true, priceFromRub: 1500, ticketsVacant: 10, externalId,
      },
    });
    await prisma.eventOffer.create({
      data: {
        id: `offer_${hexId()}`, eventId: id, sourceCode: 'TICKETSCLOUD', title: 'Входной билет',
        priceRub: 1500, active: true,
        widgetUrl: `https://ticketscloud.org/v1/widgets/common?event=${externalId}`,
      },
    });
    return { id, slug, externalId };
  };


  try {
    const tcSource = await ensureTcSource();
    sourceId = tcSource.id;
    const spbCity = await ensureCity(EXCLUDED_HP_CITY_ID, 'saint-petersburg', 'Санкт-Петербург');
    const nskCityId = `city_${key}`;
    const nskCity = await ensureCity(nskCityId, `novosibirsk-${key}`, 'Новосибирск');
    createdNskCityId = nskCity.id;

    try {
      await prisma.venue.upsert({
        where: { id: EXCLUDED_HP_VENUE_ID },
        update: { pageStatus: 'HIDDEN', slug: 'muzei-garri-pottera-683e8e0935b8fc7a60f565d3' },
        create: {
          id: EXCLUDED_HP_VENUE_ID, slug: 'muzei-garri-pottera-683e8e0935b8fc7a60f565d3',
          title: 'Музей Гарри Поттера', cityId: EXCLUDED_HP_CITY_ID,
          kind: 'MUSEUM_ART_SPACE', pageStatus: 'HIDDEN', address: 'Думская, 4',
        },
      });
    } catch {
      // shared fixture database already has the venue row
    }

    const addVenue = async (slug: string, title: string, cityId: string) => {
      const id = `venue_${hexId()}`;
      venueIds.push(id);
      return prisma.venue.create({
        data: {
          id, slug: `${slug}-${key}`, title, cityId,
          kind: 'MUSEUM_ART_SPACE', pageStatus: 'PUBLISHED',
          address: `ул. Тестовая, ${key}`,
          shortDescription: `Тестовая площадка ${key} для проверки публичной страницы.`,
        },
      });
    };
    const allowedVenue = await addVenue('hp-allowed-venue', 'Разрешённая площадка', EXCLUDED_HP_CITY_ID);
    const nskVenue = await addVenue('muzei-garri-pottera-hogvarts-holl', 'Хогвартс Холл', nskCityId);

    const hpOld = await addEvent({
      id: EXCLUDED_HP_OLD_EVENT_ID,
      title: `${token} Комбо 1`,
      cityId: spbCity.id, venueId: EXCLUDED_HP_VENUE_ID,
      organizerMetadata: false,
    });
    const hpHistoricalVenue = await addEvent({
      title: `${token} Взрослый билет`,
      cityId: spbCity.id, venueId: EXCLUDED_HP_VENUE_ID,
      organizerMetadata: false,
    });
    const hpOrganizerGeneric = await addEvent({
      title: `${token} Магический квест`,
      cityId: spbCity.id, venueId: allowedVenue.id,
      organizerId: EXCLUDED_HP_ORGANIZER_ID,
    });
    const hpMixedExcluded = await addEvent({
      title: `${token} Комбо 2`,
      cityId: spbCity.id, venueId: EXCLUDED_HP_VENUE_ID,
      organizerId: EXCLUDED_HP_ORGANIZER_ID,
    });
    const allowedEvent = await addEvent({
      title: `${token} Разрешённое событие`,
      cityId: spbCity.id, venueId: allowedVenue.id,
      organizerId: 'organizer-other-fixture',
    });
    const otherAtMuseumVenue = await addEvent({
      title: `${token} Другой поставщик в музее`,
      cityId: spbCity.id, venueId: EXCLUDED_HP_VENUE_ID,
      organizerId: 'organizer-other-fixture',
    });
    const nskEvent = await addEvent({
      title: `${token} Музей Гарри Поттера`,
      cityId: nskCity.id, venueId: nskVenue.id,
      organizerMetadata: false,
    });

    const hpPageId = `page_${key}`;
    const hpPageSlug = `hp210-short-${key}`;
    const aliasSlug = `hp210-alias-${key}`;
    pageIds.push(hpPageId);
    await prisma.eventPage.create({
      data: {
        id: hpPageId, slug: hpPageSlug, title: 'Музей Гарри Поттера', content: {},
        status: 'READY', isIndexable: true, publishedAt: new Date(),
        events: {
          createMany: {
            data: [
              { eventId: hpOld.id, position: 0 },
              { eventId: hpHistoricalVenue.id, position: 1 },
            ],
          },
        },
        routes: {
          create: { path: `/events/${aliasSlug}`, kind: 'HISTORICAL', source: `eventpage-merge:hp210-${key}` },
        },
      },
    });
    const mixedPageId = `page_${hexId()}`;
    const mixedPageSlug = `hp210-mixed-${key}`;
    pageIds.push(mixedPageId);
    await prisma.eventPage.create({
      data: {
        id: mixedPageId, slug: mixedPageSlug, title: 'Смешанная страница', content: {},
        status: 'READY', isIndexable: true, publishedAt: new Date(),
        events: {
          createMany: {
            data: [
              { eventId: hpMixedExcluded.id, position: 0 },
              { eventId: allowedEvent.id, position: 1 },
            ],
          },
        },
      },
    });

    clearPublicEventDtoCache();


    // Direct detail and schedule for every excluded identity.
    for (const excluded of [hpOld, hpHistoricalVenue, hpOrganizerGeneric, hpMixedExcluded]) {
      assert.equal(await buildPublicEventDto(excluded.id, true), null, `detail id hidden: ${excluded.id}`);
      assert.equal(await buildPublicEventDto(excluded.slug, true), null, `detail slug hidden: ${excluded.slug}`);
      assert.equal(await buildPublicEventSchedulePage(excluded.id, { sessionsOffset: 0, sessionsLimit: 10 }), null);
    }
    assert.equal(await buildPublicEventDto(hpPageSlug, true), null, 'short EventPage URL must not return DTO');
    assert.equal(await buildPublicEventDto(aliasSlug, true), null, 'historical alias must not return DTO');
    assert.equal(await buildPublicEventSchedulePage(hpPageSlug, { sessionsOffset: 0, sessionsLimit: 10 }), null);

    // Mixed group: only the other provider's active event/offers remain.
    const mixed = await buildPublicEventDto(mixedPageSlug, true);
    assert.ok(mixed, 'mixed EventPage with an active other-provider event stays public');
    assert.equal(mixed.event.id, allowedEvent.id);
    assert.deepEqual(mixed.event.groupEventIds, [allowedEvent.id]);
    assert.ok(mixed.sessions.length >= 1);
    assert.ok(mixed.sessions.every((session) => session.eventId === allowedEvent.id));
    assert.ok(mixed.offers.length >= 1);

    // Other providers and Novosibirsk "Хогвартс Холл" are untouched.
    const otherAtVenue = await buildPublicEventDto(otherAtMuseumVenue.id, true);
    assert.ok(otherAtVenue, 'another organizer at the same address must remain available');
    assert.equal(otherAtVenue.event.canonicalPath, `/events/${otherAtVenue.event.slug}`);
    const nsk = await buildPublicEventDto(nskEvent.id, true);
    assert.ok(nsk, 'Novosibirsk museum event must remain available');
    assert.equal(nsk.event.canonicalPath, `/events/${nsk.event.slug}`);

    // Venue read path: the HIDDEN excluded venue must not resolve through its
    // computed short alias, stored long slug, or raw id. The Novosibirsk twin
    // shares the title prefix and must stay public without touching canonical.
    clearPublicVenueDtoCache();
    assert.equal(await buildPublicVenuePage(legacyDb, 'muzei-garri-pottera'), null);
    assert.equal(await buildPublicVenuePage(legacyDb, 'muzei-garri-pottera-683e8e0935b8fc7a60f565d3'), null);
    assert.equal(await buildPublicVenuePage(legacyDb, EXCLUDED_HP_VENUE_ID), null);
    assert.equal(await buildPublicVenueDto('muzei-garri-pottera', true), null);
    assert.equal(await buildPublicVenueDto('muzei-garri-pottera'), null);
    const nskVenuePage = await buildPublicVenuePage(legacyDb, nskVenue.slug);
    assert.ok(nskVenuePage, 'Novosibirsk venue stays available');
    assert.equal(nskVenuePage.venue.id, nskVenue.id);
    assert.equal(nskVenuePage.venue.canonicalPath, `/venues/${nskVenue.slug}`);

    // Venue catalog list and venue search apply the same HIDDEN filter.
    const spbVenues = await buildPublicVenuesDto(
      new URLSearchParams({ city: 'saint-petersburg', limit: '100' }),
      true,
    );
    assert.equal(
      spbVenues.venues.some((venue) => venue.id === EXCLUDED_HP_VENUE_ID),
      false,
      'excluded venue must not appear in the public venue list',
    );
    const venueSearch = await buildPublicSearchResultsDto(
      new URLSearchParams({ q: 'Музей Гарри Поттера', type: 'venues' }),
    );
    const venueHrefs = venueSearch.sections.venues?.items.map((item) => item.href) || [];
    assert.equal(venueHrefs.includes('/venues/muzei-garri-pottera'), false);
    assert.equal(venueHrefs.includes('/venues/muzei-garri-pottera-683e8e0935b8fc7a60f565d3'), false);
    const nskSearch = await buildPublicSearchResultsDto(
      new URLSearchParams({ q: 'Хогвартс Холл', type: 'venues' }),
    );
    const nskHrefs = nskSearch.sections.venues?.items.map((item) => item.href) || [];
    assert.ok(
      nskHrefs.includes(`/venues/${nskVenue.slug}`),
      'Novosibirsk venue remains searchable',
    );

    // Sitemap page filter drops only pages whose every linked event is excluded.
    const excludedPageSlugs = await loadExcludedHpEventPageSlugs(prismaQuery, [
      { slug: hpPageSlug, eventIds: [hpOld.id, hpHistoricalVenue.id] },
      { slug: mixedPageSlug, eventIds: [hpMixedExcluded.id, allowedEvent.id] },
    ]);
    assert.deepEqual([...excludedPageSlugs], [hpPageSlug]);

    // Search hides excluded products, keeps other providers.
    const search = await buildPublicSearchResultsDto(new URLSearchParams({ q: token, type: 'events' }));
    const labels = search.sections.events?.items.map((item) => item.label) || [];
    assert.ok(labels.some((label) => label.includes('Разрешённое событие')));
    assert.ok(labels.some((label) => label.includes('Музей Гарри Поттера')));
    assert.equal(labels.some((label) => label.includes('Комбо 1')), false);
    assert.equal(labels.some((label) => label.includes('Комбо 2')), false);
    assert.equal(labels.some((label) => label.includes('Взрослый билет')), false);
    assert.equal(labels.some((label) => label.includes('Магический квест')), false);
  } finally {
    clearPublicEventDtoCache();
    await prisma.eventPage.deleteMany({ where: { id: { in: pageIds } } }).catch(() => undefined);
    await prisma.eventOffer.deleteMany({ where: { eventId: { in: eventIds } } }).catch(() => undefined);
    await prisma.eventSession.deleteMany({ where: { eventId: { in: eventIds } } }).catch(() => undefined);
    await prisma.eventSourceLink.deleteMany({ where: { id: { in: sourceLinkIds } } }).catch(() => undefined);
    await prisma.eventOverride.deleteMany({ where: { eventId: { in: eventIds } } }).catch(() => undefined);
    await prisma.rawImportRecord.deleteMany({
      where: {
        sourceId,
        entityType: 'event_provider_metadata',
        externalId: { in: rawExternalIds },
      },
    }).catch(() => undefined);
    await prisma.event.deleteMany({ where: { id: { in: eventIds } } }).catch(() => undefined);
    await prisma.venue.deleteMany({ where: { id: { in: venueIds } } }).catch(() => undefined);
    if (createdNskCityId) await prisma.city.deleteMany({ where: { id: createdNskCityId } }).catch(() => undefined);
    if (createdSource) await prisma.source.deleteMany({ where: { id: sourceId } }).catch(() => undefined);
  }
});

