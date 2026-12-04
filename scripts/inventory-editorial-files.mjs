#!/usr/bin/env node
import { readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputPath = path.join(rootDir, 'data/ticketscloud/editorial/reports/editorial-file-inventory-2026-12-02.csv');
const roots = [
  'data/editorial',
  'data/ticketscloud/editorial',
  'data/teplohod/editorial',
];
const excludedNames = new Set([
  'rewrite-register.json',
  'rewrite-queue.csv',
  '.rewrite-register.lock',
]);

function csv(value) {
  return `"${String(value ?? '').replaceAll('"', '""')}"`;
}

function classify(relativePath) {
  const normalized = relativePath.replaceAll('\\', '/');
  if (normalized.includes('/batches/')) return 'batch_or_review_package';
  if (normalized.includes('/reports/')) return 'report_or_audit';
  if (normalized.includes('/archive/')) return 'source_archive';
  if (normalized.includes('/review/')) return 'review_queue';
  if (normalized.includes('/snapshots/')) return 'generated_snapshot';
  if (/source-archive|original|production-before/iu.test(path.basename(normalized))) return 'source_archive';
  if (/audit|report|manifest|verification|smoke/iu.test(path.basename(normalized))) return 'report_or_audit';
  if (/batch|rewrite|candidate/iu.test(path.basename(normalized))) return 'rewrite_or_candidate';
  return 'legacy_editorial_asset';
}

const files = [];
function walk(absoluteDir) {
  for (const entry of readdirSync(absoluteDir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'work' || entry.name === 'snapshots') continue;
    const absolutePath = path.join(absoluteDir, entry.name);
    if (entry.isDirectory()) {
      walk(absolutePath);
      continue;
    }
    const relativePath = path.relative(rootDir, absolutePath).replaceAll('\\', '/');
    if (!entry.isFile() || excludedNames.has(entry.name) || entry.name.endsWith('.lock') || relativePath === path.relative(rootDir, outputPath).replaceAll('\\', '/')) continue;
    const stat = statSync(absolutePath);
    files.push({
      path: relativePath,
      category: classify(relativePath),
      bytes: stat.size,
      modifiedAt: stat.mtime.toISOString(),
    });
  }
}

for (const root of roots) {
  const absoluteRoot = path.join(rootDir, root);
  try {
    walk(absoluteRoot);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

files.sort((a, b) => a.path.localeCompare(b.path));
const header = ['path', 'category', 'bytes', 'modifiedAt'];
const body = files.map((file) => header.map((key) => csv(file[key])).join(','));
writeFileSync(outputPath, `${[header.join(','), ...body].join('\r\n')}\r\n`, 'utf8');
console.log(JSON.stringify({ outputPath, indexedFiles: files.length }, null, 2));
