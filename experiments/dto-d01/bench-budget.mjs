#!/usr/bin/env node
/**
 * D01.2/D01.3 analytic budget against the audited control snapshot.
 *
 *   node experiments/dto-d01/bench-budget.mjs \
 *     [--fixture experiments/dto-d01/out/fixture-v3.json] \
 *     [--out experiments/dto-d01/out/budget.json]
 *
 * Two inputs:
 *   1. fixtures/evidence-aggregates.json — per-field UTF-8 byte totals measured
 *      on the real control snapshot (27 431 369 B, sha256 a1ddfe97...).
 *   2. the profile fixture — used ONLY for ratios the audit did not publish
 *      (teaser/description ratio, per-slot purchaseUrl share).
 * Every fixture-derived ratio is labelled; nothing here is a latency claim.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectionBytes,
  rowBytes,
  toListingRow,
  toMembershipIndex,
  toScheduleRow,
  toTeaser,
  valueBytes,
} from './lib/projections.mjs';
import { round, writeJson } from './lib/measure.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const out = { fixture: null, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--fixture') out.fixture = argv[++i];
    if (argv[i] === '--out') out.out = argv[++i];
  }
  if (!out.fixture) {
    const profile = path.join(here, 'out', 'fixture-v3.json');
    out.fixture = fs.existsSync(profile)
      ? profile
      : path.join(here, 'fixtures', 'golden-v3-snapshot.json');
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const evidence = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'evidence-aggregates.json'), 'utf8'));
const fieldBytes = evidence.fieldBytes;
const rowsCount = evidence.totals.rows;
const sessionsBytes = evidence.snapshot.sessionsBytes;
const fileBytes = evidence.snapshot.size;
const totalFieldBytes = Object.values(fieldBytes).reduce((acc, value) => acc + value, 0);

// --- ratios measured on the profile fixture (labelled as fixture-derived) ---
const fixture = JSON.parse(fs.readFileSync(args.fixture, 'utf8'));
const fixtureRows = fixture.sessions;

let fixtureDescription = 0;
let fixtureTeaser = 0;
let fixtureSlots = 0;
let fixtureSlotPurchaseUrl = 0;
let fixtureSlotRest = 0;
let groupIdBytes = 0;
let groupIdCount = 0;
for (const row of fixtureRows) {
  fixtureDescription += valueBytes(row.description);
  fixtureTeaser += valueBytes(toTeaser(row.description) ?? '');
  for (const slot of row.upcomingSlots ?? []) {
    fixtureSlots += 1;
    fixtureSlotPurchaseUrl += valueBytes(slot.purchaseUrl);
    const { purchaseUrl, ...rest } = slot;
    fixtureSlotRest += valueBytes(rest);
  }
  for (const id of row.groupEventIds ?? []) {
    groupIdBytes += valueBytes(id);
    groupIdCount += 1;
  }
}

const teaserRatio = fixtureDescription ? fixtureTeaser / fixtureDescription : null;
const slotPurchaseUrlShare = fixtureSlots
  ? fixtureSlotPurchaseUrl / (fixtureSlotPurchaseUrl + fixtureSlotRest)
  : null;
const bytesPerGroupId = groupIdCount ? groupIdBytes / groupIdCount : null;
const previewSlotBytesRest = fixtureSlots ? fixtureSlotRest / fixtureSlots : null;

// --- projection math on the audited snapshot numbers ---
const dropped = {
  sourceSlug: fieldBytes.sourceSlug,
  offerTitle: fieldBytes.offerTitle,
  offerSourceCode: fieldBytes.offerSourceCode,
  cityId: fieldBytes.cityId,
  venueId: fieldBytes.venueId,
  purchaseUrlSource: fieldBytes.purchaseUrlSource,
};
const droppedTotal = Object.values(dropped).reduce((acc, value) => acc + value, 0);

const descriptionSaved = round(fieldBytes.description * (1 - teaserRatio));
const slotUrlSaved = round(fieldBytes.upcomingSlots * slotPurchaseUrlShare);

// Stage 2 contract: membership is NOT capped any more, so the cap-12 saving is
// gone. Two variants are budgeted:
//   A) membership stays inside the listing row (full, as R2 hydration expects);
//   B) membership moves to its own document (same total bytes, smaller row).
const membershipFieldBytes = fieldBytes.groupEventIds;
const membershipSplit = round(fixtureRows.reduce(
  (acc, row) => acc + Math.max(0, (row.groupEventIds?.length ?? 0)) * bytesPerGroupId,
  0,
));
const tailRows = (evidence.heaviestByBytes ?? []).slice(0, 10).map((row) => {
  const ids = row.groupEvents ?? 0;
  const membershipBytes = round(ids * bytesPerGroupId);
  return {
    page: row.page,
    sessionCount: row.sessionCount,
    groupEvents: ids,
    payloadBytes: row.payloadBytes,
    membershipBytes,
    rowWithMembershipBytes: row.payloadBytes,
    rowWithoutMembershipBytes: round(Math.max(0, row.payloadBytes - membershipBytes)),
    membershipShareOfRow: round(membershipBytes / row.payloadBytes, 3),
  };
});

const listingFieldBytes = round(totalFieldBytes - droppedTotal - descriptionSaved - slotUrlSaved);
const scheduleFields = [
  'id', 'groupKey', 'groupEventIds', 'sessionCount', 'title', 'city', 'citySlug', 'timeZone', 'kind',
  'sourceStatus', 'purchaseProvider', 'purchaseUrl', 'widgetUrl', 'deeplinkUrl', 'purchaseReady',
  'purchaseMode', 'priceFrom', 'priceTo', 'vacant', 'slug', 'eventPageSlug', 'eventPagePublishedSlug',
  'eventPageIndexableSlug', 'venueSlug', 'venue',
];
const scheduleFieldBytes = round(scheduleFields.reduce((acc, key) => acc + (fieldBytes[key] ?? 0), 0));

const budget = {
  kind: 'd01.budget',
  generatedAt: new Date().toISOString(),
  audited: {
    source: evidence.extractedFrom,
    snapshot: evidence.snapshot,
    rows: rowsCount,
    fileBytes,
    sessionsBytes,
    totalFieldBytes,
    fieldBytesOverSessions: round(totalFieldBytes / sessionsBytes, 3),
    note: 'Control snapshot sha256 a1ddfe97...; identity vs the active serving pointer is NOT proven (audit section 1).',
  },
  fixtureRatios: {
    fixture: args.fixture,
    fixtureRows: fixtureRows.length,
    teaserToDescription: round(teaserRatio, 4),
    slotPurchaseUrlShare: round(slotPurchaseUrlShare, 4),
    bytesPerGroupEventId: round(bytesPerGroupId, 2),
    previewSlotBytesWithoutPurchaseUrl: round(previewSlotBytesRest, 1),
    provenance: 'measured on the profile fixture; the audit did not publish these ratios',
  },
  listingDrops: { fields: dropped, totalBytes: droppedTotal },
  listingBounds: {
    descriptionSavedBytes: descriptionSaved,
    slotPurchaseUrlSavedBytes: slotUrlSaved,
    membershipNote:
      'Stage 2 keeps every group member id in the stored row. The cap-12 saving reported in the ' +
      'stage 1 report is withdrawn: it was exactly the defect that broke slot hydration.',
  },
  membership: {
    membershipFieldBytes,
    fixtureMembershipIndexBytes: membershipSplit,
    estimates: {
      listingWithMembershipFieldBytes: listingFieldBytes,
      listingWithoutMembershipFieldBytes: round(listingFieldBytes - membershipFieldBytes),
      membershipDocumentFieldBytes: membershipFieldBytes,
      totalFootprintDelta: 0,
    },
    note:
      'Splitting membership into its own document does not reduce total bytes — every id is still ' +
      'stored once. It reduces the per-row size (and therefore city-document parse and card ' +
      'serialization) for heavy groups; see groupMembershipTail.',
  },
  groupMembershipTail: tailRows,
  estimates: {
    listingFieldBytes,
    listingRatioToFieldBytes: round(listingFieldBytes / totalFieldBytes, 4),
    scheduleFieldBytes,
    scheduleRatioToFieldBytes: round(scheduleFieldBytes / totalFieldBytes, 4),
    detailFieldBytes: totalFieldBytes,
    detailRatioToFieldBytes: 1,
  },
  scenarioInputs: {
    fixtureListingBytesPerRow: round(
      collectionBytes(fixtureRows.map((row) => toListingRow(row))) / fixtureRows.length,
      1,
    ),
    fixtureScheduleBytesPerRow: round(
      collectionBytes(fixtureRows.map((row) => toScheduleRow(row))) / fixtureRows.length,
      1,
    ),
    fixtureFullBytesPerRow: round(collectionBytes(fixtureRows) / fixtureRows.length, 1),
    fixtureListingWithoutMembershipBytes: collectionBytes(
      fixtureRows.map((row) => toListingRow(row, { dropMembership: true })),
    ),
    fixtureMembershipIndexBytes: collectionBytes(toMembershipIndex(fixtureRows)),
    fixtureWorstRow: {
      full: Math.max(...fixtureRows.map(rowBytes)),
      listing: Math.max(...fixtureRows.map((row) => rowBytes(toListingRow(row)))),
      schedule: Math.max(...fixtureRows.map((row) => rowBytes(toScheduleRow(row)))),
    },
  },
};

if (args.out) writeJson(args.out, budget);
console.log(JSON.stringify(budget, null, 2));
