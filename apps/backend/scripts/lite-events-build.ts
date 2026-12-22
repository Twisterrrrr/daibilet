/**
 * DAIBILET Lite (Events read path): build and publish one generation.
 *
 * Runs outside MSK. Reads one immutable R2 catalog snapshot, hydrates the same
 * slot preview the R2 request path hydrates, then publishes one immutable
 * generation directory and swaps the pointer atomically.
 *
 * Usage:
 *   tsx scripts/lite-events-build.ts --out <dir> [--snapshot <public-catalog-dto.json>]
 *     [--lease-ms 900000] [--sequence <n>] [--no-hydrate]
 */
import path from 'node:path';
import { parseArgs } from 'node:util';
import { disconnectPrisma } from '@daibilet/db';
import { loadPublicCatalogDiskCacheAsync } from '../src/public-catalog-disk-cache.js';
import { readLiteEventsPointer, publishLiteEventsGeneration } from '../src/lite-events-generation.js';
import { buildLiteEventsProjection, prepareLiteEventsSessions } from '../src/lite-events-projection.js';
import { resolveLiteEventsDir } from '../src/lite-events-service.js';

const DEFAULT_LEASE_MS = 15 * 60 * 1000;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      out: { type: 'string' },
      snapshot: { type: 'string' },
      'lease-ms': { type: 'string' },
      sequence: { type: 'string' },
      'no-hydrate': { type: 'boolean', default: false },
      'print-plan': { type: 'boolean', default: false },
    },
  });
  const out = path.resolve(values.out ?? resolveLiteEventsDir());
  if (values.snapshot) {
    process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE = path.resolve(values.snapshot);
  }
  const startedAt = performance.now();
  const snapshot = await loadPublicCatalogDiskCacheAsync();
  if (!snapshot?.sessions?.length) {
    throw new Error('catalog snapshot is missing or empty; pass --snapshot <public-catalog-dto.json>');
  }
  const loadMs = Math.round(performance.now() - startedAt);
  const hydrateStartedAt = performance.now();
  const sessions = values['no-hydrate'] ? snapshot.sessions : await prepareLiteEventsSessions(snapshot.sessions);
  const hydrateMs = Math.round(performance.now() - hydrateStartedAt);

  const pointer = readLiteEventsPointer(out);
  const watermark = Math.max(pointer?.current?.sequence ?? 0, pointer?.previous?.sequence ?? 0);
  const sequence = values.sequence ? Number(values.sequence) : watermark + 1;
  if (!Number.isSafeInteger(sequence) || sequence <= watermark) {
    throw new Error(`sequence ${values.sequence ?? sequence} must be newer than ${watermark}`);
  }
  const builtAt = Date.now();
  const buildStartedAt = performance.now();
  // The card/ranking rows come from the hydrated sessions, but the filter inputs
  // stay those of the snapshot: R2 filters before it hydrates (`hydrateCatalogBeforeRanking`).
  // `sourceBuiltAt` is the snapshot's own build time: the reader bounds the age of
  // the data by it, so an old snapshot cannot be published as fresh.
  const sourceBuiltAt = typeof snapshot.builtAt === 'number' && snapshot.builtAt > 0 ? snapshot.builtAt : builtAt;
  const projection = buildLiteEventsProjection({
    sessions,
    filterSessions: snapshot.sessions,
    sourceBuiltAt,
    sequence,
    builtAt,
  });
  const buildMs = Math.round(performance.now() - buildStartedAt);

  const leaseMs = values['lease-ms']
    ? Number(values['lease-ms'])
    : Number(process.env.DAIBILET_LITE_EVENTS_LEASE_MS || DEFAULT_LEASE_MS);
  let bytes = 0;
  for (const body of projection.files.values()) bytes += Buffer.byteLength(body);
  const summary = {
    event: 'lite_events_generation_published',
    out,
    sequence,
    builtAt,
    snapshotVersion: snapshot.version,
    snapshotBuiltAt: snapshot.builtAt,
    catalogSessions: snapshot.sessions.length,
    projectedEvents: projection.manifest.facets.events,
    cityKeys: Object.keys(projection.manifest.cities).length,
    files: projection.files.size,
    bytes,
    leaseMs,
    loadMs,
    hydrateMs,
    buildMs,
    publishMs: 0,
    manifestSha256: null as string | null,
    printPlan: values['print-plan'] === true,
  };
  if (values['print-plan']) {
    console.log(JSON.stringify(summary));
    return;
  }
  const publishStartedAt = performance.now();
  const published = publishLiteEventsGeneration(out, {
    manifest: projection.manifest,
    files: projection.files,
    leaseMs,
    now: builtAt,
  });
  summary.publishMs = Math.round(performance.now() - publishStartedAt);
  summary.manifestSha256 = published.ref.manifestSha256;
  console.log(JSON.stringify(summary));
}

try {
  await main();
} finally {
  await disconnectPrisma().catch(() => undefined);
}
