import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { prisma } from '@daibilet/db';
import { buildPublicEventPage, loadPublicEventSessionPage } from './dto.js';
import { CERTIFIED_PUBLIC_EVENT_SCHEDULE_SQL } from './public-event-schedule-read.js';
import { PUBLIC_SALES_BLOCKED_STATUSES } from './catalog-availability.js';
import { readPublishedEventPageForEvent } from './event-pages.js';

import {
  buildTepEventIdFromTrailingToken,
  eventTitleTokenFingerprint,
  buildPublicEventDto,
  buildPublicEventSchedulePage,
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

test('active EventPage keeps the 100th linked Event and never returns its source archive', async () => {
  const pageId = `page-group-${randomUUID()}`;
  const pageSlug = `${pageId}`;
  const eventIds = Array.from({ length: 100 }, (_, index) => `${pageId}-event-${String(index + 1).padStart(3, '0')}`);
  const startsAt = Date.now() + 10 * 24 * 60 * 60 * 1000;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const legacyDb = { query: (text: string, params: unknown[]) => pool.query(text, params) };
  const publicContent = {
    summary: 'Published summary',
    sections: [{ id: 'about', kind: 'about', title: 'About', body: 'Published text' }],
    gallery: [{ url: 'https://example.com/published.jpg', alt: 'Published photo' }],
    facts: [{ label: 'Duration', value: '60 minutes' }],
    sources: [{ title: 'Public source', url: 'https://example.com/' }],
    conversion: { mode: 'ticket', primaryAction: 'book' },
    activeEditorialText: { status: 'ACTIVE_EDITORIAL_REWRITE' },
    editorExtension: { keep: true },
  };
  const sourceArchive = { sources: [{ body: 'Internal archive fixture; never sent publicly' }] };
  const storedContent = { ...publicContent, sourceArchive };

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
        content: storedContent,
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

    assert.deepEqual(thirteenthEventPage?.eventPage?.content, publicContent);
    assert.deepEqual(hundredthEventPage?.eventPage?.content, publicContent);
    const legacyPage = await readPublishedEventPageForEvent(legacyDb, eventIds[0]!);
    assert.deepEqual(legacyPage?.content, publicContent);
    const storedPage = await prisma.eventPage.findUnique({ where: { id: pageId }, select: { content: true } });
    assert.deepEqual(storedPage?.content, storedContent);
  } finally {
    clearPublicEventDtoCache();
    await prisma.eventPage.deleteMany({ where: { id: pageId } });
    await prisma.eventOffer.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.eventSession.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.event.deleteMany({ where: { id: { in: eventIds } } });
    await pool.end();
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

test('schedule-v1 matches exact typed sessions on a 726-row published fixture and a duplicate-time fallback', async () => {
  const key = randomUUID(), seed = Date.now() + 5 * 86_400_000;
  const id = 'schedule-event-' + key, pageId = 'schedule-page-' + key;
  const make = (i: number, at = i) => ({
    id: id + '-slot-' + i, eventId: id, startsAt: new Date(seed + at * 60_000),
    endsAt: new Date(seed + at * 60_000 + 7_200_000), externalId: 'archive-fixture-' + i,
    sourceStatus: i >= 716 && i < 726 ? 'STAND_BY' : 'PUBLIC', priceFromRub: 500 + i,
    ticketsVacant: i > 725 ? 100 : 1,
  });
  const rawRows = Array.from({ length: 726 }, (_, i) => make(i));
  try {
    await prisma.event.create({ data: { id, slug: id, title: 'Schedule fixture', kind: 'RECURRING', sourceStatus: 'PUBLIC' } });
    await prisma.eventOffer.create({ data: { id: key, eventId: id, sourceCode: 'TICKETSCLOUD',
      title: 'Available tickets', priceRub: 500, widgetUrl: 'https://ticketscloud.com/event/schedule-fixture' } });
    await prisma.eventPage.create({ data: {
      id: pageId, slug: pageId, status: 'READY', title: 'Schedule fixture', publishedAt: new Date(),
      events: { create: { eventId: id, position: 0 } },
    } });
    await prisma.eventSession.createMany({ data: rawRows });
    const [certificate] = await prisma.$queryRawUnsafe<Array<{state: string; total: number; ids: string[]}>>(
      CERTIFIED_PUBLIC_EVENT_SCHEDULE_SQL, JSON.stringify([id]), JSON.stringify([id]), JSON.stringify(PUBLIC_SALES_BLOCKED_STATUSES),
      new Date().toISOString(), 2, 314n,
    );
    assert.deepEqual(certificate, { state: 'ok', total: 716, ids: [rawRows[314]!.id, rawRows[315]!.id] });
    for (const offset of [0, 314, 715, 716, Number.MAX_SAFE_INTEGER]) {
      const paging = { sessionsOffset: offset, sessionsLimit: 2 };
      const exact = await buildPublicEventDto(pageId, true, paging);
      const schedule = await buildPublicEventSchedulePage(pageId, paging);
      assert.ok(exact && schedule);
      assert.deepEqual(schedule.sessions, exact.sessions);
      assert.equal(schedule.sessionsTotal, 716);
      assert.equal(schedule.sessionsOffset, offset);
      assert.equal(schedule.sessionsNextOffset, offset + exact.sessions.length);
      assert.equal(schedule.sessionsHasMore, exact.sessionsHasMore);
      if (offset < 716) assert.ok(schedule.sessions.some((slot) => slot.purchaseUrl));
    }
    await prisma.eventSession.create({ data: make(726, 314) });
    const paging = { sessionsOffset: 314, sessionsLimit: 2 };
    const exact = await buildPublicEventDto(pageId, true, paging);
    const schedule = await buildPublicEventSchedulePage(pageId, paging);
    assert.ok(exact && schedule);
    assert.equal(exact.sessions[0]?.id, make(726, 314).id);
    assert.deepEqual(schedule.sessions, exact.sessions);
    assert.equal(schedule.sessionsTotal, 716);
  } finally {
    clearPublicEventDtoCache();
    await prisma.eventPage.deleteMany({ where: { id: pageId } });
    await prisma.eventOffer.deleteMany({ where: { eventId: id } });
    await prisma.eventSession.deleteMany({ where: { eventId: id } });
    await prisma.event.deleteMany({ where: { id } });
    await prisma.$disconnect();
  }
});

/**
 * PERF.P1.A regression: a published EventPage must not re-read the requested
 * Event via findUnique, and the TicketsCloud meta sibling hydration must ask
 * the database only for ids that are missing from the loaded EventPage set.
 */
test('published EventPage reuses requested Event and meta sibling hydration', async () => {
  const key = randomUUID();
  const cityId = `p1a-city-${key}`;
  const requestedId = `p1a-requested-${key}`;
  const knownId = `p1a-known-${key}`;
  const missingId = `p1a-missing-${key}`;
  const pageId = `p1a-page-${key}`;
  const pageSlug = `p1a-page-${key}`;
  const metaExternalId = `p1a-meta-${key}`;
  const startsAt = new Date(Date.now() + 7 * 86_400_000);
  const eventIds = [requestedId, knownId, missingId];
  const eventDelegate = prisma.event as unknown as {
    findMany: (...args: unknown[]) => Promise<unknown>;
    findUnique: (...args: unknown[]) => Promise<unknown>;
  };
  const originalFindMany = eventDelegate.findMany;
  const originalFindUnique = eventDelegate.findUnique;
  const findManyCalls: Array<{ ids: string[] | null; hasInclude: boolean }> = [];
  let findUniqueCalls = 0;

  try {
    const source = await prisma.source.upsert({
      where: { code: 'TICKETSCLOUD' },
      update: {},
      create: { code: 'TICKETSCLOUD', name: 'Ticketscloud' },
    });
    await prisma.city.create({ data: { id: cityId, slug: cityId, title: 'Москва', isDestination: true } });
    await prisma.event.createMany({
      data: eventIds.map((id, index) => ({
        id,
        slug: id,
        title: `P1.A event ${index}`,
        kind: 'RECURRING' as const,
        status: 'READY' as const,
        sourceStatus: 'PUBLIC',
        primaryCityId: cityId,
      })),
    });
    await prisma.eventSession.createMany({
      data: eventIds.map((eventId, index) => ({
        id: `${eventId}-session`,
        eventId,
        startsAt: new Date(startsAt.getTime() + index * 60_000),
        sourceStatus: 'PUBLIC',
      })),
    });
    await prisma.eventSourceLink.createMany({
      data: eventIds.map((eventId) => ({
        id: `${eventId}-link`,
        eventId,
        sourceId: source.id,
        externalId: `ext-${eventId}`,
        metaExternalId,
      })),
    });
    await prisma.eventOffer.create({
      data: {
        id: `${requestedId}-offer`,
        eventId: requestedId,
        sourceCode: 'TICKETSCLOUD',
        title: 'P1.A offer',
        priceRub: 500,
        widgetUrl: 'https://ticketscloud.com/event/p1a-fixture',
      },
    });
    await prisma.eventPage.create({
      data: {
        id: pageId,
        slug: pageSlug,
        title: 'P1.A page',
        content: {},
        status: 'READY',
        isIndexable: true,
        publishedAt: new Date(),
        events: {
          createMany: {
            data: [
              { eventId: requestedId, position: 0 },
              { eventId: knownId, position: 1 },
            ],
          },
        },
      },
    });

    eventDelegate.findUnique = function patchedFindUnique(this: unknown, ...args: unknown[]) {
      findUniqueCalls += 1;
      return originalFindUnique.apply(this, args);
    };
    eventDelegate.findMany = function patchedFindMany(this: unknown, ...args: unknown[]) {
      const arg = (args[0] ?? {}) as { where?: { id?: { in?: unknown } }; include?: unknown };
      const rawIds = arg.where?.id?.in;
      findManyCalls.push({
        ids: Array.isArray(rawIds) ? rawIds.map(String) : null,
        hasInclude: Boolean(arg.include),
      });
      return originalFindMany.apply(this, args);
    };

    clearPublicEventDtoCache();
    const dto = await buildPublicEventDto(pageSlug, true);

    assert.ok(dto, 'published EventPage DTO must resolve');
    assert.equal(dto.event.id, requestedId);
    assert.equal(findUniqueCalls, 0, 'requested Event must be reused from published membership');
    assert.deepEqual(
      [...(dto.event.groupEventIds || [])].sort(),
      [...eventIds].sort(),
      'meta siblings from membership and outside it must stay in the group',
    );

    const hydrationCalls = findManyCalls.filter((call) => call.hasInclude && call.ids);
    const membershipCalls = hydrationCalls.filter((call) => call.ids!.includes(requestedId));
    assert.equal(membershipCalls.length, 1, 'published membership must be read once');
    assert.deepEqual([...membershipCalls[0]!.ids!].sort(), [requestedId, knownId].sort());
    const missingHydrationCalls = hydrationCalls.filter((call) => call.ids!.includes(missingId));
    assert.equal(missingHydrationCalls.length, 1, 'meta siblings must hydrate once');
    assert.deepEqual(missingHydrationCalls[0]!.ids, [missingId], 'only missing meta sibling ids are read');
    assert.equal(
      hydrationCalls.some((call) => call.ids!.includes(knownId) && call.ids!.includes(missingId)),
      false,
      'already hydrated meta sibling must not be requested again',
    );
  } finally {
    eventDelegate.findMany = originalFindMany;
    eventDelegate.findUnique = originalFindUnique;
    clearPublicEventDtoCache();
    await prisma.eventPage.deleteMany({ where: { id: pageId } });
    await prisma.eventOffer.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.eventSourceLink.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.eventSession.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.event.deleteMany({ where: { id: { in: eventIds } } });
    await prisma.city.deleteMany({ where: { id: cityId } });
    await prisma.$disconnect();
  }
});
