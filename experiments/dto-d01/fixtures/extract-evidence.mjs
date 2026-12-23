#!/usr/bin/env node
/**
 * D01 evidence extractor.
 *
 * Reads the audit evidence.json (outside the repository, never committed) and
 * writes a trimmed aggregate file that the experiment needs:
 *
 *   node experiments/dto-d01/fixtures/extract-evidence.mjs <path-to-evidence.json>
 *
 * The aggregate file is deterministic: same input sha256 => same output.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = process.argv[2];

if (!source) {
  console.error('usage: extract-evidence.mjs <path-to-evidence.json>');
  process.exit(2);
}

const raw = fs.readFileSync(source);
const sha256 = crypto.createHash('sha256').update(raw).digest('hex');
const evidence = JSON.parse(raw.toString('utf8'));

const r2 = evidence.r2 ?? {};
const total = r2.total ?? {};
const snapshot = r2.snapshot ?? {};

const sample = evidence.sample_database?.rows ?? [];

const out = {
  extractedFrom: {
    file: path.basename(source),
    sha256,
    bytes: raw.length,
    method: evidence.method ?? null,
  },
  snapshot: {
    version: snapshot.version ?? null,
    size: snapshot.size ?? null,
    builtAt: snapshot.builtAt ?? null,
    builtAtIso: snapshot.builtAt ? new Date(snapshot.builtAt).toISOString() : null,
    mtime: snapshot.mtime ?? null,
    sha256: snapshot.sha256 ?? null,
    sessionsBytes: snapshot.sessionsBytes ?? null,
    expiresAt: snapshot.expiresAt ?? null,
    staleUntil: snapshot.staleUntil ?? null,
    // The audit could not prove this file is the one the serving pointer points to.
    pointerProven: false,
  },
  totals: {
    rows: total.rows ?? null,
    uniqueRowIds: total.unique_row_ids ?? null,
    distinctGroupMemberEventIds: total.distinct_group_member_event_ids ?? null,
    distinctPreviewSlotIds: total.distinct_preview_slot_ids ?? null,
    distinctEventPageSlug: total.distinct_eventPageSlug ?? null,
    distinctEventPageIndexableSlug: total.distinct_eventPageIndexableSlug ?? null,
    sumSessionCountNotDistinct: total.sumSessionCountNotDistinct ?? null,
    cities: total.cities ?? null,
    venues: total.venues ?? null,
    stats: total.stats ?? null,
  },
  providers: r2.providers ?? null,
  fieldBytes: r2.field_bytes ?? null,
  cityCounts: r2.city_counts ?? null,
  sourceCategory: r2.source_category ?? null,
  taxonomy: r2.taxonomy ?? null,
  heaviestBySessionCount: (r2.heaviest_by_sessionCount ?? []).slice(0, 20),
  heaviestByBytes: (r2.heaviest_by_bytes ?? []).slice(0, 20),
  lexicalDiscovery: r2.lexical_discovery ?? null,
  databaseCounts: evidence.database_counts ?? null,
  databaseDistributions: evidence.database_distributions ?? null,
  databaseTypes: evidence.database_types ?? null,
  sampleDatabase: {
    at: evidence.sample_database?.at ?? null,
    snapshotId: evidence.sample_database?.snapshotId ?? null,
    rowCount: sample.length,
    // Only structural counters are kept: identity-free _id for joins, no titles.
    rows: sample.map((row) => ({
      id: row.id,
      slug: row.slug,
      status: row.status,
      isIndexable: row.isIndexable,
      physicalSessions: row.physical_sessions,
      futureSessions: row.future,
      availableSessions: row.available,
      unknownVacancy: row.unknown_vacancy,
      totalOffers: row.total_offers,
      activeOffers: row.active_offers,
      activeTariffTitles: row.active_tariff_titles,
      minPrice: row.min_price,
      maxPrice: row.max_price,
      offerProviders: row.offer_providers,
      tcOrganizers: row.tc_organizers,
      tcMetadataMatched: row.tc_metadata_matched,
      tcMetadataUnmatched: row.tc_metadata_unmatched,
    })),
  },
  sourceReportVerdict:
    'Audit 23.12.2026: PASS inventory / HOLD on decomposition. Snapshot identity vs serving pointer not proven.',
};

const target = path.join(here, 'evidence-aggregates.json');
fs.writeFileSync(target, `${JSON.stringify(out, null, 1)}\n`, 'utf8');
console.log(JSON.stringify({ target, bytes: fs.statSync(target).size, evidenceSha256: sha256 }, null, 2));
