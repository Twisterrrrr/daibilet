import path from 'node:path';
import { renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDb } from '../apps/backend/src/db.js';
import { importAdminEventPageEditorialBatch, recordAdminEventPageEditorialOutcome } from '../apps/backend/src/event-pages.js';
import { prepareEditorialImports, readEditorialTransfer } from './lib/editorial-transfer.mjs';
import {
  acquireEditorialRegistryLock,
  assertActiveEditorialClaim,
  releaseEditorialClaim,
} from './lib/editorial-claims.mjs';
import { scheduleEditorialRegistryRefresh } from './lib/editorial-registry-refresh.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Map(process.argv.slice(2).map((arg) => {
  const [key, ...rest] = arg.replace(/^--/u, '').split('=');
  return [key, rest.length ? rest.join('=') : true];
}));
const directoryArg = args.get('directory');
if (!directoryArg || args.has('help')) {
  console.log('Usage: node scripts/import-editorial-results.mjs --directory=<batch-dir> [--apply] [--allow-production]');
  process.exit(args.has('help') ? 0 : 2);
}

const directory = path.resolve(root, String(directoryArg));
const editorialDir = path.resolve(process.env.DAIBILET_EDITORIAL_DATA_DIR || path.join(root, 'data/ticketscloud/editorial'));
const releaseLock = await acquireEditorialRegistryLock(editorialDir);
let refreshRegistry = false;
try {
  const transfer = readEditorialTransfer(directory);
  const claimId = assertActiveEditorialClaim(editorialDir, transfer);
  const prepared = prepareEditorialImports(transfer);
  const apply = args.has('apply');
  const report = {
    schemaVersion: 1, batchId: transfer.manifest.batchId, generatedAt: new Date().toISOString(),
    mode: apply ? 'APPLY' : 'DRY_RUN', prepared: prepared.importable.length, accepted: 0,
    reviewed: 0, rejected: prepared.errors.length, unfinishedJobIds: prepared.unfinishedJobIds,
    externalUniqueness: 'NOT_CHECKED',
    errors: prepared.errors,
    validations: prepared.importable.map((item) => ({ jobId: item.jobId, eventPageId: item.eventPageId,
      reviewDecision: item.reviewDecision, qualityScore: item.qualityScore,
      uniquenessScore: item.uniquenessScore, attempts: item.attempts })),
    results: [], outcomes: [],
  };
  if (prepared.importable.length || prepared.outcomes.length) {
    const db = createDb(root);
    try {
      const identity = await db.query("SELECT current_database() AS database, current_setting('transaction_read_only') AS read_only");
      if (apply && identity.rows[0].read_only === 'on') throw new Error('Cannot apply editorial results through a read-only database connection');
      if (apply && identity.rows[0].database === 'daibilet' && !args.has('allow-production')) {
        throw new Error('Refusing production writes without --allow-production');
      }
      for (const item of prepared.importable) {
        try {
          const result = await importAdminEventPageEditorialBatch(db, {
            batchId: transfer.manifest.batchId,
            rulesVersion: transfer.manifest.rulesVersion,
            importable: [item],
          }, 'editorial-transfer-import', { dryRun: !apply });
          report.accepted += 1;
          report.results.push({ jobId: item.jobId, eventPageId: item.eventPageId,
            qualityScore: item.qualityScore, uniquenessScore: item.uniquenessScore,
            attempts: item.attempts, ...result });
        } catch (error) {
          report.rejected += 1;
          report.errors.push({ jobId: item.jobId, eventPageId: item.eventPageId, error: error.message });
        }
      }
      for (const outcome of prepared.outcomes) {
        try {
          const result = await recordAdminEventPageEditorialOutcome(db, outcome, transfer.manifest.batchId, { dryRun: !apply });
          report.reviewed += result.reviewed ? 1 : 0;
          report.outcomes.push({ jobId: outcome.jobId, eventPageId: outcome.eventPageId, status: outcome.status, ...result });
        } catch (error) {
          report.rejected += 1;
          report.errors.push({ jobId: outcome.jobId, eventPageId: outcome.eventPageId, error: error.message });
        }
      }
      report.database = identity.rows[0].database;
      refreshRegistry = apply && (report.results.some((result) => result.written > 0) || report.outcomes.some((outcome) => outcome.reviewed));
    } finally { await db.close(); }
  }

  const reportPath = path.join(directory, 'import-report.json');
  const tempPath = `${reportPath}.${process.pid}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  renameSync(tempPath, reportPath);
  if (args.has('apply')) releaseEditorialClaim(editorialDir, claimId);
  console.log(JSON.stringify(report, null, 2));
} finally {
  releaseLock();
}
if (refreshRegistry) scheduleEditorialRegistryRefresh(root, 'Content Intelligence result import');
