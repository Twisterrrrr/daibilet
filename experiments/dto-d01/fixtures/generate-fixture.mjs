#!/usr/bin/env node
/**
 * D01 fixture generator.
 *
 * Produces a v3 catalog snapshot shaped like the control snapshot
 * (27 431 369 bytes, 4 232 rows) with synthetic texts. Counts, taxonomy shares,
 * city shares, preview-slot / group-size distributions and the per-field byte
 * budget come from the verified audit evidence
 * (fixtures/evidence-aggregates.json). The 20 heaviest real products keep their
 * measured sessionCount / groupEvents / price / vacant / indexable values.
 *
 *   node experiments/dto-d01/fixtures/generate-fixture.mjs --rows 4232 \
 *     --out experiments/dto-d01/out/fixture-v3.json
 *   node experiments/dto-d01/fixtures/generate-fixture.mjs --golden \
 *     --out experiments/dto-d01/fixtures/golden-v3-snapshot.json
 *
 * Deterministic: fixed seed, frozen clock, no Math.random().
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const evidence = JSON.parse(fs.readFileSync(path.join(here, 'evidence-aggregates.json'), 'utf8'));

const SEED = 0x0d010023;
const BUILD_AT = 1798010555696; // control snapshot builtAt: 2026-12-23T07:22:35.696Z

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(SEED);

function pickWeighted(entries) {
  const total = entries.reduce((acc, entry) => acc + entry[1], 0);
  let roll = rand() * total;
  for (const entry of entries) {
    roll -= entry[1];
    if (roll <= 0) return entry[0];
  }
  return entries[entries.length - 1][0];
}

function hexId(prefix, salt) {
  const base = mulberry32(SEED ^ (salt * 2654435761));
  let out = '';
  for (let i = 0; i < 24; i += 1) out += Math.floor(base() * 16).toString(16);
  return `${prefix}_${out}`;
}

const SENTENCES = [
  'Программа проходит в сопровождении гида, который рассказывает историю места.',
  'Продолжительность маршрута зависит от выбранного тарифа и погодных условий.',
  'Сбор группы происходит у входа, билеты принимаются в электронном виде.',
  'Для детей до семи лет действует отдельное условие посещения.',
  'В стоимость входит работа экскурсовода и входной билет на территорию.',
  'Время начала можно уточнить в расписании на странице события.',
  'Маршрут проходит по центральным улицам и набережным города.',
  'Рекомендуем приходить за пятнадцать минут до начала программы.',
  'Фотографировать внутри разрешено без использования вспышки.',
  'Группы формируются по мере набора, максимальный размер зависит от тарифа.',
];

/** Description of a requested UTF-8 byte size, deterministic per index. */
function makeDescription(targetBytes, index) {
  const head = `<p>Описание события ${index}. ${SENTENCES[index % SENTENCES.length]}</p>`;
  const chunks = [head];
  let size = Buffer.byteLength(head, 'utf8');
  let step = 1;
  while (size < targetBytes && step < 800) {
    const sentence = SENTENCES[(index + step) % SENTENCES.length];
    chunks.push(sentence);
    size += Buffer.byteLength(sentence, 'utf8') + 1;
    step += 1;
  }
  return `<p>${chunks.join(' ')}</p>`;
}

const TOTAL_ROWS = evidence.totals?.rows ?? 4232;
const FIELD_BYTES = evidence.fieldBytes ?? {};

const TAXONOMY_ENTRIES = Object.entries(evidence.taxonomy ?? {}).sort((a, b) => b[1].rows - a[1].rows);
const CITY_ENTRIES = Object.entries(evidence.cityCounts ?? {}).sort((a, b) => b[1] - a[1]);

const SLOT_WEIGHTS = [
  [1, 52],
  [2, 10],
  [3, 9],
  [4, 8],
  [5, 6],
  [6, 5],
  [7, 4],
  [8, 4],
  [9, 2],
]; // p50 1, p95 8, max 9 (audit previewSlots)
const PRICES = [300, 500, 600, 700, 900, 1100, 1500, 1800, 2400, 3000, 3900, 4500, 6000, 9900, 12000];
const AGES = [null, null, null, '0+', '6+', '12+', '16+', '18+'];
const BASE_START = Date.parse('2026-12-24T09:00:00.000Z');
const DAY = 86400000;

function isoAt(dayOffset, hour) {
  return new Date(BASE_START + dayOffset * DAY + hour * 3600000).toISOString();
}

function splitTaxonomy(key) {
  const [category, subcategory] = String(key).split('/');
  const missing = category === '<missing>' || !category;
  return {
    category: missing ? 'Мероприятия' : category,
    catalogCategory: missing ? null : { slug: category, title: category },
    catalogSubcategory: missing || subcategory === '<missing>' ? null : { slug: subcategory, title: subcategory },
  };
}

/** One catalog row. `spec` may pin measured values from the audit. */
function makeRow(index, spec = {}) {
  const taxonomyKey = spec.taxonomyKey ?? pickWeighted(TAXONOMY_ENTRIES.map(([key, s]) => [key, s.rows]));
  const taxonomy = splitTaxonomy(taxonomyKey);
  const citySlug = spec.citySlug ?? pickWeighted(CITY_ENTRIES.map(([slug, count]) => [slug, count]));
  const sessionCount = spec.sessionCount ?? (rand() < 0.55 ? 1 : Math.max(2, Math.round(28 ** (rand() * 1.35))));
  const previewSlots = spec.previewSlots ?? pickWeighted(SLOT_WEIGHTS);
  const groupEvents = spec.groupEvents ?? sessionCount;
  const provider = spec.provider ?? (rand() < 0.985 ? 'TICKETSCLOUD' : 'TEPLOHOD');
  const priceFrom = spec.priceFrom ?? PRICES[Math.floor(rand() * PRICES.length)];
  const vacant = spec.vacant !== undefined ? spec.vacant : rand() < 0.02 ? null : Math.floor(rand() * 120);
  const id = spec.id ?? hexId('evt', index + 1);
  const slug = spec.slug ?? `event-${index + 1}`;
  const pageSlug = spec.page ?? `event-page-${index + 1}`;
  const indexable = spec.indexablePage ?? rand() < 0.42;
  const kind = spec.kind ?? (rand() < 0.02 ? 'OPEN_DATE' : rand() < 0.2 ? 'RECURRING' : 'SINGLE');
  const startsAt = kind === 'OPEN_DATE' ? null : isoAt(Math.floor(rand() * 120), 6 + Math.floor(rand() * 12));
  const slots = [];
  for (let i = 0; i < previewSlots; i += 1) {
    const slotStart = isoAt(i * 3 + Math.floor(rand() * 5), 6 + Math.floor(rand() * 12));
    slots.push({
      id: hexId('ses', index * 100 + i + 1),
      eventId: id,
      startsAt: slotStart,
      endsAt: null,
      dateLabel: slotStart.slice(8, 10),
      timeLabel: slotStart.slice(11, 16),
      timeBucket: 'day',
      timeZone: 'Europe/Moscow',
      vacant: Math.floor(rand() * 60),
      purchaseUrl: `https://widget.example/event/${slug}?slot=${i}`,
    });
  }
  const groupEventIds = [];
  for (let i = 0; i < groupEvents; i += 1) groupEventIds.push(hexId('evt', index * 10000 + i + 1));

  return {
    id,
    slug,
    eventPageSlug: pageSlug,
    eventPagePublishedSlug: rand() < 0.85 ? pageSlug : null,
    eventPageIndexableSlug: indexable ? pageSlug : null,
    sourceSlug: `tc-${index + 1}`,
    groupKey: `gk_${hexId('g', index + 1).slice(2)}`,
    groupEventIds,
    groupedEventsCount: groupEvents,
    sessionCount,
    peerCityCount: rand() < 0.1 ? Math.floor(rand() * 4) : 0,
    upcomingSlots: slots,
    landingSlugs: rand() < 0.35 ? [`landing-${index % 40}`] : [],
    title: spec.title ?? `Событие ${index + 1}`,
    cityId: `city_${(index % 204) + 1}`,
    citySlug,
    sourceCitySlug: citySlug,
    city: spec.city ?? citySlug,
    destination: spec.city ?? citySlug,
    destinationType: 'CITY',
    venueId: `venue_${(index % 1520) + 1}`,
    venueSlug: `venue-${(index % 1520) + 1}`,
    venue: spec.venue ?? `Площадка ${(index % 1520) + 1}`,
    venueMetroStation: rand() < 0.4 ? `Станция ${index % 50}` : null,
    venueAddress: `Улица ${index % 90}, дом ${(index % 40) + 1}`,
    venueKind: 'VENUE',
    offerTitle: `Тариф ${(index % 5) + 1}`,
    offerSourceCode: provider === 'TICKETSCLOUD' ? 'ticketscloud' : 'teplohod',
    category: taxonomy.category,
    catalogCategory: taxonomy.catalogCategory,
    catalogSubcategory: taxonomy.catalogSubcategory,
    catalogLists: rand() < 0.2 ? [{ key: 'family_kids', title: 'С детьми' }] : [],
    tagLabels: [`тег-${index % 60}`],
    // Six labels: the fifth one is exactly the counterexample the owner found.
    subcategories: [
      `подкатегория-${index % 40}`,
      `формат-${index % 17}`,
      `жанр-${index % 11}`,
      `аудитория-${index % 7}`,
      `сезон-${index % 5}`,
      `особенность-${index % 3}`,
    ],
    tags: [
      `tag-${index % 60}`,
      `theme-${index % 25}`,
      'family',
      `free-time-${index % 4}`,
      `evening-${index % 3}`,
      `weekend-${index % 2}`,
    ],
    kind,
    sourceStatus: kind === 'OPEN_DATE' ? 'open_date' : 'PUBLIC',
    ageLimit: AGES[Math.floor(rand() * AGES.length)],
    description: '',
    startsAt,
    dateLabel: startsAt ? startsAt.slice(8, 10) : '',
    timeLabel: startsAt ? startsAt.slice(11, 16) : '',
    timeBucket: 'day',
    timeZone: 'Europe/Moscow',
    priceFrom,
    priceTo: priceFrom + 500,
    vacant,
    imageUrl: spec.noCover ? null : `/images/events/generated/evt-${index + 1}.webp`,
    rating: rand() < 0.3 ? { value: 4.6, count: Math.floor(rand() * 90) } : null,
    manualLandingStatus: rand() < 0.01 ? 'PINNED' : null,
    ...(rand() < 0.03 ? { seoImportPending: true } : {}),
    purchaseReady: spec.purchaseReady ?? true,
    purchaseMode: 'WIDGET',
    purchaseProvider: provider,
    purchaseUrl: `https://widget.example/purchase/${slug}`,
    purchaseUrlSource: provider === 'TICKETSCLOUD' ? 'vendor-widget' : 'teplohod-widget',
    widgetUrl: `https://widget.example/widget/${slug}`,
    deeplinkUrl: `https://widget.example/offer/${slug}`,
  };
}

/** Rows for the 20 heaviest real products, keeping measured values. */
function heavyRows() {
  const source = [...(evidence.heaviestBySessionCount ?? [])];
  const seen = new Set();
  const rows = [];
  for (const item of source) {
    if (rows.length >= source.length) break;
    if (seen.has(item.page)) continue;
    seen.add(item.page);
    rows.push(
      makeRow(rows.length, {
        id: item.id,
        title: item.title,
        page: item.page,
        city: item.city,
        citySlug: item.page.includes('sankt-peterburg') ? 'sankt-peterburg' : undefined,
        venue: item.venue,
        sessionCount: item.sessionCount,
        groupEvents: item.groupEvents,
        previewSlots: item.previewSlots,
        priceFrom: item.priceFrom ?? undefined,
        vacant: item.vacant ?? undefined,
        provider: item.provider,
        kind: item.kind,
        indexablePage: item.indexablePage,
        purchaseReady: item.purchaseReady,
        taxonomyKey: item.taxonomy && evidence.taxonomy?.[item.taxonomy] ? item.taxonomy : undefined,
      }),
    );
  }
  return rows;
}

function goldenRows() {
  const rows = heavyRows().slice(0, 12);
  const extras = [
    { kind: 'OPEN_DATE', previewSlots: 0, sessionCount: 1, groupEvents: 1, priceFrom: 12000, vacant: null },
    { kind: 'SINGLE', previewSlots: 9, sessionCount: 1, groupEvents: 1, vacant: 0 },
    { kind: 'SINGLE', previewSlots: 4, sessionCount: 40, groupEvents: 40, noCover: true },
    { kind: 'RECURRING', previewSlots: 8, sessionCount: 354, groupEvents: 354, vacant: null },
    { kind: 'RECURRING', previewSlots: 6, sessionCount: 90, groupEvents: 90, provider: 'TEPLOHOD' },
    { kind: 'SINGLE', previewSlots: 2, sessionCount: 2, groupEvents: 2, purchaseReady: false },
    { kind: 'SINGLE', previewSlots: 1, sessionCount: 1, groupEvents: 1, taxonomyKey: '<missing>/<missing>' },
    { kind: 'RECURRING', previewSlots: 9, sessionCount: 716, groupEvents: 716, taxonomyKey: 'culture/exhibitions' },
    { kind: 'SINGLE', previewSlots: 3, sessionCount: 12, groupEvents: 12, taxonomyKey: 'events/concerts' },
    { kind: 'RECURRING', previewSlots: 5, sessionCount: 31, groupEvents: 31, taxonomyKey: 'events/performances' },
    { kind: 'SINGLE', previewSlots: 9, sessionCount: 2465, groupEvents: 2465, taxonomyKey: 'excursions/excursions' },
    { kind: 'SINGLE', previewSlots: 4, sessionCount: 1716, groupEvents: 1716, taxonomyKey: 'culture/exhibitions' },
    // >12 members with an empty preview: the only available session lives on
    // the 13th member id, so a 12-id cap starves slot hydration.
    { kind: 'RECURRING', previewSlots: 0, sessionCount: 13, groupEvents: 13, taxonomyKey: 'events/concerts' },
  ];
  for (const spec of extras) rows.push(makeRow(rows.length, spec));
  return rows;
}

/** Distribute the audit's description byte budget over the rows. */
function calibrateDescriptions(rows, targetBytes) {
  if (!targetBytes) {
    for (const row of rows) row.description = makeDescription(1200, rows.indexOf(row));
    return;
  }
  const weights = rows.map((row) => 0.35 + rand() * 1.3 + Math.min(6, (row.groupEventIds?.length ?? 1) / 200));
  const weightSum = weights.reduce((acc, value) => acc + value, 0);
  const perByte = targetBytes / weightSum;
  rows.forEach((row, index) => {
    const target = Math.max(180, Math.round(weights[index] * perByte));
    row.description = makeDescription(target, index);
  });
}

function buildIndexes(rows) {
  const destinationIndex = {};
  const venueIndex = {};
  const slugIndex = {};
  for (const row of rows) {
    (destinationIndex[row.destination] ??= []).push(row.id);
    if (row.venueSlug) (venueIndex[row.venueSlug] ??= []).push(row.id);
    if (row.slug) slugIndex[row.slug] = row.id;
  }
  return { destinationIndex, venueIndex, slugIndex, catalogFacets: {} };
}

function parseArgs(argv) {
  const args = { rows: TOTAL_ROWS, out: path.join(here, '..', 'out', 'fixture-v3.json'), golden: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--rows') args.rows = Number(argv[i + 1]);
    if (argv[i] === '--out') args.out = path.resolve(argv[i + 1]);
    if (argv[i] === '--golden') args.golden = true;
  }
  return args;
}

/** Scale the synthetic tail so catalog totals match the audit's sums. */
function calibrateTotals(rows, heavyCount, targetSessions, targetGroups) {
  const sumOf = (list, key) => list.reduce((acc, row) => acc + (row[key] || 0), 0);
  const heavy = rows.slice(0, heavyCount);
  const tail = rows.slice(heavyCount);
  const heavySessions = sumOf(heavy, 'sessionCount');
  const heavyGroups = sumOf(heavy, 'groupedEventsCount');
  const sessionFactor = targetSessions ? (targetSessions - heavySessions) / Math.max(1, sumOf(tail, 'sessionCount')) : 1;
  const groupFactor = targetGroups ? (targetGroups - heavyGroups) / Math.max(1, sumOf(tail, 'groupedEventsCount')) : 1;
  for (const row of tail) {
    row.sessionCount = Math.max(1, Math.round(row.sessionCount * sessionFactor));
    const target = Math.max(1, Math.round((row.groupEventIds?.length || 1) * groupFactor));
    if (target < (row.groupEventIds?.length || 0)) row.groupEventIds = row.groupEventIds.slice(0, target);
    row.groupedEventsCount = row.groupEventIds.length;
  }
}

const args = parseArgs(process.argv.slice(2));
const rows = args.golden ? goldenRows() : heavyRows();
const heavyCount = rows.length;
if (!args.golden) {
  while (rows.length < args.rows) rows.push(makeRow(rows.length));
  rows.length = Math.min(rows.length, args.rows);
  calibrateTotals(
    rows,
    heavyCount,
    evidence.totals?.sumSessionCountNotDistinct ?? null,
    evidence.totals?.distinctGroupMemberEventIds ?? null,
  );
}

calibrateDescriptions(rows, args.golden ? null : FIELD_BYTES.description);
const sessionsBytes = Buffer.byteLength(JSON.stringify(rows), 'utf8');
const snapshot = {
  version: 3,
  builtAt: BUILD_AT,
  expiresAt: BUILD_AT + 300000,
  staleUntil: BUILD_AT + 1800000,
  sessions: rows,
  indexes: buildIndexes(rows),
  sessionsBytes,
};

fs.mkdirSync(path.dirname(args.out), { recursive: true });
fs.writeFileSync(args.out, JSON.stringify(snapshot), 'utf8');
const fileBytes = fs.statSync(args.out).size;
const descriptionBytes = rows.reduce((acc, row) => acc + Buffer.byteLength(row.description, 'utf8'), 0);
console.log(
  JSON.stringify(
    {
      out: args.out,
      rows: rows.length,
      fileBytes,
      sessionsBytes,
      descriptionBytes,
      audit: { fileBytes: evidence.snapshot?.size, sessionsBytes: evidence.snapshot?.sessionsBytes, descriptionBytes: FIELD_BYTES.description },
    },
    null,
    2,
  ),
);
