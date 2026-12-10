#!/usr/bin/env node
/**
 * Pre-authoring identity screen for a claimed EventPage rewrite batch.
 * Flags repeated source descriptions and matching active rewrites, plus
 * repeated programme titles at one venue and title matches across cities.
 * This is a review gate only: it never changes EventPage links or groups.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = process.argv[2];
if (!dir) throw new Error('Usage: node scripts/audit-rewrite-batch-identity.mjs <claimed-batch-directory>');
const archiveArg = process.argv.slice(3).find((argument) => argument.startsWith('--archive-json='));
const archivePath = archiveArg ? path.resolve(root, archiveArg.slice('--archive-json='.length)) : null;
const batchDir = path.resolve(root, dir);
const tasksPath = path.join(batchDir, 'tasks.jsonl');
const registerPath = path.join(root, 'data/ticketscloud/editorial/rewrite-register.json');
const outputPath = path.join(root, 'data/editorial/review', `${path.basename(batchDir)}-preauthoring-identity.csv`);
const tasks = fs.readFileSync(tasksPath, 'utf8').trim().split(/\r?\n/u).map((line) => JSON.parse(line));
const registry = JSON.parse(fs.readFileSync(registerPath, 'utf8'));
const archiveItems = archivePath ? JSON.parse(fs.readFileSync(archivePath, 'utf8')).items : [];
const archiveById = new Map(archiveItems.map((item) => [item.eventPageId, item]));
const activePages = registry.entries.filter((entry) => entry.hasActiveRewriteMarker);

const months = new Set('января февраля марта апреля мая июня июля августа сентября октября ноября декабря'.split(' '));
const weekdays = new Set('пн вт ср чт пт сб вс понедельник вторник среда четверг пятница суббота воскресенье'.split(' '));
const tokens = (value) => String(value || '').normalize('NFKC').toLocaleLowerCase('ru')
  .split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const escapeCsv = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;

function programmeKey(task) {
  let title = String(task.title || '').normalize('NFKC').toLocaleLowerCase('ru');
  for (const city of task.city || []) title = title.replaceAll(String(city).toLocaleLowerCase('ru'), ' ');
  for (const product of task.facts?.products || []) {
    for (const name of [product.venue?.name, product.venue?.address]) {
      if (name) title = title.replaceAll(String(name).normalize('NFKC').toLocaleLowerCase('ru'), ' ');
    }
  }
  title = title.replace(/[0-9]{1,2}\s*(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)(?:\s*\([^)]*\))?/giu, ' ')
    .replace(/[0-9]{1,2}[./][0-9]{1,2}(?:[./][0-9]{2,4})?/gu, ' ')
    .replace(/[0-9]{1,2}:[0-9]{2}/gu, ' ');
  const cityTokens = new Set((task.city || []).flatMap(tokens));
  const venueTokens = new Set((task.facts?.products || []).flatMap((product) => [
    ...tokens(product.venue?.name), ...tokens(product.venue?.address),
  ]));
  return tokens(title).filter((token) => !months.has(token) && !weekdays.has(token)
    && !cityTokens.has(token) && !venueTokens.has(token) && !/^\d+$/u.test(token)).join(' ');
}

function venueKey(task) {
  const venues = (task.facts?.products || []).map((product) => product.venue || {});
  return venues.map((venue) => String(venue.address || venue.name || '').normalize('NFKC').toLocaleLowerCase('ru').trim())
    .filter(Boolean).sort().join(' | ');
}

const groupBy = (rows, keyFor) => {
  const map = new Map();
  for (const row of rows) {
    const key = keyFor(row);
    if (!key) continue;
    const group = map.get(key) || [];
    group.push(row);
    map.set(key, group);
  }
  return map;
};
const batchSourceGroups = groupBy(tasks, (task) => task.sourceHash);
const batchProgrammeGroups = groupBy(tasks, (task) => {
  const name = programmeKey(task);
  if (!name) return null;
  return `${(task.city || []).join(',').toLocaleLowerCase('ru')}|${venueKey(task)}|${name}`;
});
const crossCityTitleGroups = groupBy(tasks, programmeKey);
const activeByHash = groupBy(activePages, (page) => page.sourceHash);
const activeBySlug = new Map(activePages.map((page) => [page.eventPageId, page]));

const columns = ['eventPageId', 'title', 'city', 'slug', 'sourceHash', 'batchSourceGroupSize',
  'sameVenueProgrammeGroupSize', 'crossCityProgrammeGroupSize', 'activeRewriteSourceMatches',
  'activeRewriteExamples', 'tourGroupId', 'archiveStatus', 'archiveSourceHashMatch',
  'archiveWriteAllowed', 'prewriteDisposition', 'reason'];
const lines = [columns.join(',')];
let held = 0; let draftReuseReview = 0; let freshTextReview = 0;
for (const task of tasks) {
  const sourceGroup = batchSourceGroups.get(task.sourceHash) || [];
  const sameVenueGroup = batchProgrammeGroups.get(`${(task.city || []).join(',').toLocaleLowerCase('ru')}|${venueKey(task)}|${programmeKey(task)}`) || [];
  const crossCityGroup = crossCityTitleGroups.get(programmeKey(task)) || [];
  const activeMatches = (activeByHash.get(task.sourceHash) || []).filter((page) => page.eventPageId !== task.eventPageId);
  const archive = archiveById.get(task.eventPageId) || null;
  const archiveSourceHashMatch = Boolean(archive && archive.sourceHash === task.sourceHash);
  const archiveStatus = archive?.editorialStatus || '';
  const archiveBlocks = ['HOLD', 'NOT_STANDALONE', 'REVISE'].includes(archiveStatus);
  const archiveSourceChanged = Boolean(archive && !archiveSourceHashMatch);
  const reuseDraft = Boolean(archive && archiveStatus === 'PREFLIGHT_CANDIDATE' && archiveSourceHashMatch);
  const hasIdentitySignal = sourceGroup.length > 1 || sameVenueGroup.length > 1 || crossCityGroup.some((item) =>
    (item.city || []).join(',') !== (task.city || []).join(',')) || activeMatches.length > 0;
  const reasons = [];
  if (sourceGroup.length > 1) reasons.push('same effective source hash across claimed EventPages');
  if (sameVenueGroup.length > 1) reasons.push('same normalized programme, city, and venue across EventPages');
  if (crossCityGroup.some((item) => (item.city || []).join(',') !== (task.city || []).join(','))) reasons.push('possible shared programme across cities; check TourGroup');
  if (activeMatches.length) reasons.push('same effective source hash exists on active rewritten EventPage');
  if (archiveBlocks) reasons.push(`archive decision is ${archiveStatus}`);
  if (archiveSourceChanged) reasons.push('archive text source hash differs from current task; do not reuse archived text');
  if (reuseDraft) reasons.push('exact-source archived draft exists; review/reuse instead of authoring a duplicate');
  if (hasIdentitySignal || archiveBlocks) held += 1;
  else if (reuseDraft) draftReuseReview += 1;
  else freshTextReview += 1;
  const entry = registry.entries.find((item) => item.eventPageId === task.eventPageId);
  const values = [task.eventPageId, task.title, (task.city || []).join('; '), task.slug, task.sourceHash,
    sourceGroup.length, sameVenueGroup.length, crossCityGroup.length, activeMatches.length,
    activeMatches.slice(0, 5).map((page) => page.slug).join('; '), entry?.tourGroupId || '', archiveStatus,
    archive ? archiveSourceHashMatch : '', archive?.productionWriteAllowed ?? '',
    hasIdentitySignal || archiveBlocks ? 'HOLD_IDENTITY_OR_ARCHIVE_REVIEW'
      : reuseDraft ? 'REUSE_ARCHIVED_DRAFT_REVIEW' : 'NEW_TEXT_EDITORIAL_REVIEW', reasons.join('; ')];
  lines.push(values.map(escapeCsv).join(','));
}
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${lines.join('\r\n')}\r\n`, 'utf8');
console.log(JSON.stringify({ batch: path.basename(batchDir), tasks: tasks.length, heldForIdentityOrArchiveReview: held,
  archivedDraftsForEditorialReview: draftReuseReview, newTextsForEditorialReview: freshTextReview,
  repeatedSourceGroups: [...batchSourceGroups.values()].filter((group) => group.length > 1).length,
  repeatedVenueProgrammeGroups: [...batchProgrammeGroups.values()].filter((group) => group.length > 1).length,
  crossCityProgrammeGroups: [...crossCityTitleGroups.values()].filter((group) => new Set(group.map((item) => (item.city || []).join(','))).size > 1).length,
  output: path.relative(root, outputPath) }, null, 2));
