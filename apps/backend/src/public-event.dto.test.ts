import { once } from 'node:events';
import { createServer } from 'node:http';
import { createPublicEventRouteHandler } from './public-event-handler.js';
import { createValidatedHandler } from './validated-handler.js';
import type { PublicEventPageDto } from './types/public.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { prisma } from '@daibilet/db';
import { buildPublicEventPage, loadPublicEventSessionPage } from './dto.js';

import {
  buildTepEventIdFromTrailingToken,
  eventTitleTokenFingerprint,
  buildPublicEventDto,
  clearPublicEventDtoCache,
  extractEventTrailingLookupToken,
  matchesPublicEventSlug,
  mapTepPublicSlugIds,
  publicSlug,
  resolveTicketTariffEventIds,
} from './public-event.dto.js';

test('EventPage session paging returns the 65th and later slots', async () => {
  const id = `session-page-${randomUUID()}`;
  const cityId = `session-page-city-${randomUUID()}`;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const db = { query: (text: string, params: unknown[]) => pool.query(text, params) };
  const startsAt = Date.now() + 7 * 24 * 60 * 60 * 1000;
  const sessionIds = Array.from({ length: 70 }, (_, index) => `${id}-session-${String(index + 1).padStart(3, '0')}`);

  try {
    await prisma.city.create({ data: { id: cityId, slug: cityId, title: 'Москва', isDestination: true } });
    await prisma.event.create({ data: { id, slug: id, title: 'Pagination fixture', kind: 'RECURRING', primaryCityId: cityId } });
    await prisma.eventOffer.create({
      data: {
        id: `${id}-offer`,
        eventId: id,
        sourceCode: 'TICKETSCLOUD',
        title: 'Pagination fixture offer',
        priceRub: 500,
        widgetUrl: 'https://ticketscloud.com/event/pagination-fixture',
      },
    });
    await prisma.eventSession.createMany({
      data: sessionIds.map((sessionId, index) => ({
        id: sessionId,
        eventId: id,
        startsAt: new Date(startsAt + index * 60 * 60 * 1000),
        sourceStatus: 'PUBLIC',
      })),
    });

    const first = await loadPublicEventSessionPage(db, [id], 32, 0);
    const second = await loadPublicEventSessionPage(db, [id], 32, 32);
    const third = await loadPublicEventSessionPage(db, [id], 32, 64);
    const loaded = [...first.rows, ...second.rows, ...third.rows];

    assert.equal(loaded.length, 70);
    assert.deepEqual(loaded.map((session) => session.id), sessionIds);
    assert.equal(third.rows[0]?.id, sessionIds[64]);
    assert.equal(third.rows[5]?.id, sessionIds[69]);

    const [dtoFirst, dtoSecond, dtoThird] = await Promise.all([
      buildPublicEventDto(id, true, { sessionsOffset: 0, sessionsLimit: 32 }),
      buildPublicEventDto(id, true, { sessionsOffset: 32, sessionsLimit: 32 }),
      buildPublicEventDto(id, true, { sessionsOffset: 64, sessionsLimit: 32 }),
    ]);
    assert.equal(dtoFirst?.event.sessionCount, 70);
    assert.equal(dtoFirst?.stats.sessions, 70);
    assert.equal(dtoFirst?.sessions[0]?.id, sessionIds[0]);
    assert.equal(dtoSecond?.sessions[0]?.id, sessionIds[32]);
    assert.equal(dtoThird?.sessions[0]?.id, sessionIds[64]);
    assert.equal(dtoThird?.sessions[5]?.id, sessionIds[69]);
    assert.equal(dtoThird?.sessionsOffset, 64);
    assert.equal(dtoThird?.sessionsNextOffset, 70);
    assert.equal(dtoThird?.sessionsHasMore, false);

    const legacy = await buildPublicEventPage(db, id, { sessionsOffset: 0, sessionsLimit: 32 });
    const typed = dtoFirst;
    assert.ok(legacy);
    assert.ok(typed);
    assert.deepEqual(
      {
        id: typed.event.id,
        slug: typed.event.slug,
        title: typed.event.title,
        city: typed.event.city,
        venue: typed.event.venue,
        priceFrom: typed.event.priceFrom,
        eventType: typed.event.eventType,
        groupEventIds: typed.event.groupEventIds,
        sessionCount: typed.event.sessionCount,
      },
      {
        id: legacy.event.id,
        slug: legacy.event.slug,
        title: legacy.event.title,
        city: legacy.event.city,
        venue: legacy.event.venue,
        priceFrom: legacy.event.priceFrom,
        eventType: legacy.event.eventType,
        groupEventIds: legacy.event.groupEventIds,
        sessionCount: legacy.event.sessionCount,
      },
    );
    assert.deepEqual(
      typed.sessions.map(({ id }) => id).sort(),
      legacy.sessions.map((session: { id: string }) => session.id).sort(),
    );

    const previousMode = process.env.DAIBILET_EVENTS_SAVED_TAXONOMY;
    try {
      process.env.DAIBILET_EVENTS_SAVED_TAXONOMY = '1';
      assert.equal(await buildPublicEventDto(id, true, { sessionsOffset: 0, sessionsLimit: 32 }), null, 'unprepared event is not public');
      const { saveReviewedEventCatalogType } = await import('./event-taxonomy-write.js');
      assert.equal(await saveReviewedEventCatalogType(prisma, {eventId:id,subtype:'festivals',reviewed:true}),true);
      const fromStorage = await buildPublicEventDto(id, true, { sessionsOffset: 0, sessionsLimit: 32 });
      assert.equal(fromStorage?.event.catalogSubcategory?.slug, 'festivals');
      assert.equal(fromStorage?.event.id, typed.event.id);
      assert.equal(fromStorage?.event.priceFrom, typed.event.priceFrom);
      assert.deepEqual(fromStorage?.sessions.map(({id})=>id), typed.sessions.map(({id})=>id));
    } finally {
      if (previousMode === undefined) delete process.env.DAIBILET_EVENTS_SAVED_TAXONOMY;
      else process.env.DAIBILET_EVENTS_SAVED_TAXONOMY = previousMode;
    }
  } finally {
    clearPublicEventDtoCache();
    await prisma.eventOffer.deleteMany({ where: { eventId: id } });
    await prisma.eventSession.deleteMany({ where: { eventId: id } });
    await prisma.event.delete({ where: { id } });
    await prisma.city.delete({ where: { id: cityId } });
    await pool.end();
    await prisma.$disconnect();
  }
});

test('active EventPage builder keeps and serves the 100th linked Event record', async () => {
  const pageId = `page-group-${randomUUID()}`;
  const pageSlug = `${pageId}`;
  const eventIds = Array.from({ length: 100 }, (_, index) => `${pageId}-event-${String(index + 1).padStart(3, '0')}`);
  const startsAt = Date.now() + 10 * 24 * 60 * 60 * 1000;

  try {
    await prisma.event.createMany({
      data: eventIds.map((id, index) => ({
        id,
        slug: id,
        title: `Pagination group member ${index + 1}`,
        kind: 'RECURRING',
        sourceStatus: 'PUBLIC',
      })),
    });
    await prisma.eventSession.createMany({
      data: eventIds.map((eventId, index) => ({
        id: `${eventId}-session`,
        eventId,
        startsAt: new Date(startsAt + index * 60 * 60 * 1000),
        sourceStatus: 'PUBLIC',
      })),
    });
    await prisma.eventOffer.create({
      data: {
        id: `${pageId}-offer`,
        eventId: eventIds[0]!,
        sourceCode: 'TICKETSCLOUD',
        title: 'Pagination group offer',
        priceRub: 500,
        widgetUrl: 'https://ticketscloud.com/event/pagination-group',
      },
    });
    await prisma.eventPage.create({
      data: {
        id: pageId,
        slug: pageSlug,
        title: 'Pagination group fixture',
        status: 'READY',
        isIndexable: true,
        publishedAt: new Date(),
        events: {
          createMany: {
            data: eventIds.map((eventId, position) => ({ eventId, position })),
          },
        },
      },
    });

    const thirteenthEventPage = await buildPublicEventDto(pageSlug, true, { sessionsOffset: 12, sessionsLimit: 1 });
    const hundredthEventPage = await buildPublicEventDto(pageSlug, true, { sessionsOffset: 99, sessionsLimit: 1 });
    assert.equal(thirteenthEventPage?.event.groupEventIds?.[12], eventIds[12]);
    assert.equal(thirteenthEventPage?.sessions[0]?.eventId, eventIds[12]);
    assert.equal(hundredthEventPage?.event.groupEventIds?.length, 100);
    assert.equal(hundredthEventPage?.event.groupEventIds?.[99], eventIds[99]);
    assert.equal(hundredthEventPage?.sessions[0]?.id, `${eventIds[99]}-session`);
    assert.equal(hundredthEventPage?.event.sessionCount, 100);
  } finally {
    clearPublicEventDtoCache();
    await prisma.eventPage.deleteMany({ where: { id: pageId } });
    await prisma.eventOffer.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.eventSession.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.event.deleteMany({ where: { id: { in: eventIds } } });
    await prisma.$disconnect();
  }
});

test('ticket tariff scope excludes dated EventPage slot membership', () => {
  const datedSlots = Array.from({ length: 151 }, (_, index) => `slot-${index + 1}`);
  const ids = resolveTicketTariffEventIds('product', 'representative', ['merge-peer', 'product']);

  assert.deepEqual(ids, ['product', 'representative', 'merge-peer']);
  assert.equal(ids.some((id) => datedSlots.includes(id)), false);
});

test('truncated Teplohod slugs without an ID tail resolve through the bounded map', () => {
  const rows = [
    { id: 'evt_tep_1080', slug: 'прогулка-с-ужином-музыкальнои-программои-с-французским-аккордионам-и-дискотекои-на-теплоходе-артурс-вечерняя-москва-в-ог' },
    { id: 'evt_tep_172', slug: 'москва-златоглавая-круговая-речная-прогулка-по-москве-реке-от-киевскои-до-кремля-и-обратно-на-теплоходе-августина-алекси' },
    { id: 'evt_tep_173', slug: 'вечерняя-москва-музыкальныи-круиз-с-живои-музыкои-ужином-и-без-с-видом-на-кремль-и-парящии-мост-в-парке-зарядье-на-люкс-' },
  ];
  const ids = mapTepPublicSlugIds(rows);
  assert.equal(ids.get('progulka-s-uzhinom-muzykalnoi-programmoi-s-francuzskim-akkordionam-i-diskotekoi-na-teplohode-arturs-vechernyaya-moskva-v-og'), 'evt_tep_1080');
  assert.equal(ids.get('moskva-zlatoglavaya-krugovaya-rechnaya-progulka-po-moskve-reke-ot-kievskoi-do-kremlya-i-obratno-na-teplohode-avgustina-aleksi'), 'evt_tep_172');
  assert.equal(ids.get('vechernyaya-moskva-muzykalnyi-kruiz-s-zhivoi-muzykoi-uzhinom-i-bez-s-vidom-na-kreml-i-paryaschii-most-v-parke-zaryade-na-lyuks'), 'evt_tep_173');
});

/**
 * Regression PERF.E5: Latin public URL must resolve TEP events whose DB slug is Cyrillic.
 * Prod case: retro-locman-ot-zaryadya-1294 → evt_tep_1294 (missed by 20k updatedAt scan).
 */

const CYRILLIC_TEP_SLUG = 'рэтро-лоцман-от-зарядья-1294';
const LATIN_PUBLIC_SLUG = 'retro-locman-ot-zaryadya-1294';

test('publicSlug transliterates Cyrillic TEP slug to latin public URL', () => {
  assert.equal(publicSlug(CYRILLIC_TEP_SLUG), LATIN_PUBLIC_SLUG);
});

test('extractEventTrailingLookupToken reads numeric tail from latin slug', () => {
  assert.equal(extractEventTrailingLookupToken(LATIN_PUBLIC_SLUG), '1294');
});

test('buildTepEventIdFromTrailingToken maps tail to evt_tep id', () => {
  assert.equal(buildTepEventIdFromTrailingToken('1294'), 'evt_tep_1294');
});

test('matchesPublicEventSlug links latin URL to Cyrillic DB slug for TEP event', () => {
  assert.equal(matchesPublicEventSlug(LATIN_PUBLIC_SLUG, CYRILLIC_TEP_SLUG), true);
  assert.equal(
    buildTepEventIdFromTrailingToken(extractEventTrailingLookupToken(LATIN_PUBLIC_SLUG) || ''),
    'evt_tep_1294',
  );
});

test('eventTitleTokenFingerprint matches TC/TEP twins with shuffled phrases', () => {
  const tc =
    'Ночной круиз на разводные мосты с путешествием к Финскому заливу и дискотекой';
  const tep =
    'Ночной круиз на разводные мосты с дискотекой и путешествием к Финскому заливу';
  assert.equal(eventTitleTokenFingerprint(tc), eventTitleTokenFingerprint(tep));
  assert.notEqual(
    eventTitleTokenFingerprint(tc),
    eventTitleTokenFingerprint('Дискотека на теплоходе с разводом мостов'),
  );
});


test('published EventPage excludes unprepared related sessions and tariffs in rollout and rollback', async () => {
  const pageId = `readiness-${randomUUID()}`;
  const cityId = pageId + '-city';
  const ids = ['primary', 'pending', 'prepared-peer'].map((role) => `${pageId}-${role}`);
  const previous = process.env.DAIBILET_EVENTS_SAVED_TAXONOMY;
  const startsAt = Date.now() + 10 * 24 * 60 * 60 * 1000;
  const server = createServer(createValidatedHandler((_req, res) => {
    res.writeHead(418).end('fixture unexpectedly reached legacy handler');
  }, { routeHandlers: [createPublicEventRouteHandler({ buildPublicEvent: buildPublicEventDto })] }));
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const requestEvent = (slug: string) =>
      fetch('http://127.0.0.1:' + address.port + '/api/public/events/' + encodeURIComponent(slug) + '?refresh=1');
    const readPage = async (): Promise<PublicEventPageDto> => {
      const response = await requestEvent(pageId);
      assert.equal(response.status, 200);
      return await response.json() as PublicEventPageDto;
    };

    await prisma.city.create({ data: { id: cityId, slug: cityId, title: 'Fixture' } });
    await prisma.event.createMany({ data: ids.map((id, index) => ({
      id, slug: id, title: id, kind: 'RECURRING', sourceStatus: 'PUBLIC', primaryCityId: cityId,
      catalogReadPreparedAt: index === 1 ? null : new Date(),
    })) });
    await prisma.eventSession.createMany({ data: ids.map((eventId, index) => ({
      id: `${eventId}-session`, eventId, startsAt: new Date(startsAt + index * 3600000),
      sourceStatus: 'PUBLIC',
    })) });
    await prisma.eventOffer.createMany({ data: ids.map((eventId, index) => ({
      id: `${eventId}-offer`, eventId, sourceCode: 'TICKETSCLOUD',
      title: ['Adult', 'Child', 'Senior'][index]!, priceRub: 500 + 100 * index,
      widgetUrl: `https://ticketscloud.com/event/${eventId}`,
    })) });
    await prisma.eventPage.create({ data: {
      id: pageId, slug: pageId, title: 'Readiness fixture', status: 'READY',
      isIndexable: true, publishedAt: new Date(),
      events: { createMany: { data: ids.map((eventId, position) => ({ eventId, position })) } },
    } });

    for (const mode of ['1', 'rollback', '0']) {
      process.env.DAIBILET_EVENTS_SAVED_TAXONOMY = mode;
      const dto = await readPage();
      assert.ok(dto, mode);
      const direct = await requestEvent(ids[1]!);
      assert.equal(direct.status, mode === '0' ? 200 : 404, mode);
      await direct.arrayBuffer();
      const eligible = mode === '0' ? ids : [ids[0], ids[2]];
      const expectedOffers = mode === '0' ? [ids[0], ids[1]] : [ids[0]];
      assert.deepEqual(dto.event.groupEventIds, eligible, mode);
      assert.deepEqual(dto.sessions.map((session) => session.eventId), eligible, mode);
      assert.deepEqual(dto.offers.map((offer) => offer.id), expectedOffers.map((id) => `${id}-offer`), mode);
    }
    process.env.DAIBILET_EVENTS_SAVED_TAXONOMY = '1';
    await prisma.$executeRaw`UPDATE "EventPage" SET "legacyCommercialEventIds"=ARRAY[${ids[1]!}]::text[] WHERE id=${pageId}`;
    const grandfathered = await readPage();
    assert.deepEqual(grandfathered.sessions.map((session) => session.eventId), ids);
    assert.deepEqual(grandfathered.offers.map((offer) => offer.id), [ids[0], ids[1]].map((id) => id + '-offer'));
    const directLegacyPeer = await requestEvent(ids[1]!);
    assert.equal(directLegacyPeer.status, 404);
    await directLegacyPeer.arrayBuffer();
    await prisma.$executeRaw`UPDATE "EventPage" SET "legacyCommercialEventIds"=ARRAY[]::text[] WHERE id=${pageId}`;
    await prisma.eventPageEvent.deleteMany({ where: { eventPageId: pageId, position: { gt: 0 } } });
    await prisma.eventOverride.createMany({ data: ids.map((eventId) => ({ eventId, mergeGroupKey: pageId })) });
    for (const mode of ['1', 'rollback']) {
      process.env.DAIBILET_EVENTS_SAVED_TAXONOMY = mode;
      const dto = await readPage();
      assert.deepEqual(dto?.sessions.map((session) => session.eventId), [ids[0], ids[2]], mode);
      assert.deepEqual(dto?.offers.map((offer) => offer.id), [ids[0], ids[2]].map((id) => id + '-offer'), mode);
    }
    await prisma.eventOverride.deleteMany({ where: { eventId: { in: ids } } });
    const source = await prisma.source.upsert({ where: { code: 'TICKETSCLOUD' }, update: {}, create: { code: 'TICKETSCLOUD', name: 'TicketsCloud fixture' } });
    await prisma.eventSourceLink.createMany({ data: ids.map((eventId) => ({
      eventId, sourceId: source.id, externalId: eventId, metaExternalId: pageId,
    })) });
    // The old LIMITED lookup filled all 48 rows with these unprepared sessions.
    await prisma.eventSession.createMany({ data: Array.from({ length: 48 }, (_, index) => ({
      id: pageId + '-pending-early-' + index, eventId: ids[1]!,
      startsAt: new Date(startsAt - (index + 1) * 60000), sourceStatus: 'PUBLIC',
    })) });
    for (const mode of ['1', 'rollback']) {
      process.env.DAIBILET_EVENTS_SAVED_TAXONOMY = mode;
      const dto = await readPage();
      assert.deepEqual(dto?.sessions.map((session) => session.eventId), [ids[0], ids[2]], mode);
      assert.deepEqual(dto?.offers.map((offer) => offer.id), [ids[0] + '-offer'], mode);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (previous === undefined) delete process.env.DAIBILET_EVENTS_SAVED_TAXONOMY;
    else process.env.DAIBILET_EVENTS_SAVED_TAXONOMY = previous;
    clearPublicEventDtoCache();
    await prisma.eventPage.deleteMany({ where: { id: pageId } });
    await prisma.eventOffer.deleteMany({ where: { eventId: { in: ids } } });
    await prisma.eventSession.deleteMany({ where: { eventId: { in: ids } } });
    await prisma.eventOverride.deleteMany({ where: { eventId: { in: ids } } });
    await prisma.eventSourceLink.deleteMany({ where: { eventId: { in: ids } } });
    await prisma.event.deleteMany({ where: { id: { in: ids } } });
    await prisma.city.deleteMany({ where: { id: cityId } });
    await prisma.$disconnect();
  }
});
