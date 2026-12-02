import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { prisma } from '@daibilet/db';
import { loadPublicEventSessionPage } from './dto.js';

import {
  buildTepEventIdFromTrailingToken,
  eventTitleTokenFingerprint,
  extractEventTrailingLookupToken,
  matchesPublicEventSlug,
  mapTepPublicSlugIds,
  publicSlug,
  resolveTicketTariffEventIds,
} from './public-event.dto.js';

test('EventPage session paging returns the 65th and later slots', async () => {
  const id = `session-page-${randomUUID()}`;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const db = { query: (text: string, params: unknown[]) => pool.query(text, params) };
  const startsAt = Date.now() + 7 * 24 * 60 * 60 * 1000;
  const sessionIds = Array.from({ length: 70 }, (_, index) => `${id}-session-${String(index + 1).padStart(3, '0')}`);

  try {
    await prisma.event.create({ data: { id, slug: id, title: 'Pagination fixture', kind: 'RECURRING' } });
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
  } finally {
    await prisma.eventSession.deleteMany({ where: { eventId: id } });
    await prisma.event.delete({ where: { id } });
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
