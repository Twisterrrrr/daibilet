/**
 * MEDIA.OPEN-SEARCH.V3 QA pack builder.
 *
 * Reads the saved pilot results (no network), recalculates every candidate with
 * the current gates (READY_FOR_QA semantics), and writes a self-contained QA
 * archive for independent visual acceptance.
 *
 *   node scripts/media-qa-pack.mjs \
 *     --results docs/reports/2026/media-open-search-v3-pilot-2026-12-24/results.json \
 *     --input docs/reports/2026/media-open-search-v3-pilot-2026-12-24/pilot-input.json \
 *     --out D:/coding/daibilet-media-v3-qa/pilot-1 --previews
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildDecisionRows,
  computeCoverage,
  computeFunnel,
  recalculateResults,
  renderQaContactSheets,
  writeDecisionTable,
  writeManifest,
} from './lib/media-v3-qa.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const USER_AGENT = 'DaibiletMediaOpenSearch/3.0 (https://daibilet.ru; editorial image sourcing)';

const HELP = `Usage: node scripts/media-qa-pack.mjs --results <results.json> --input <pilot-input.json> --out <dir> [options]

Options:
  --results <file>      saved pilot results.json (required)
  --input <file>        pilot-input.json with address/coords (optional)
  --out <dir>           QA pack directory (required)
  --previews            download Wikimedia thumbnails for contact sheets
  --max-previews <n>    preview download cap (default 220)
  --no-manifest         skip manifest.sha256
  --help`;

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[(i += 1)];
    switch (arg) {
      case '--help':
      case '-h':
        flags.help = true;
        break;
      case '--results':
        flags.results = next();
        break;
      case '--input':
        flags.input = next();
        break;
      case '--out':
        flags.out = next();
        break;
      case '--previews':
        flags.previews = true;
        break;
      case '--max-previews':
        flags.maxPreviews = Number(next());
        break;
      case '--no-manifest':
        flags.noManifest = true;
        break;
      default:
        if (arg.startsWith('--')) throw new Error(`Unknown option: ${arg}`);
    }
  }
  return flags;
}

function resolvePath(file) {
  return path.isAbsolute(file) ? file : path.join(rootDir, file);
}

/** Local preview URL for contact sheets: Wikimedia thumbnails at 1280px. */
export function previewUrlFor(candidate) {
  const url = String(candidate.directUrl || '');
  if (!url.includes('upload.wikimedia.org') && !url.includes('thumb.wikimedia.org')) return '';
  // Wikimedia only serves pre-rendered widths (1280/1920 work, 480/640/800 -> HTTP 400).
  return url.replace(/\/\d+px-/, '/1280px-');
}

function safeFileName(candidate) {
  return String(candidate.id || candidate.title || 'candidate')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .slice(0, 90);
}

async function downloadPreview(url, target) {
  const response = await globalThis.fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  fs.writeFileSync(target, buffer);
  return buffer.length;
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help || !flags.results || !flags.out) {
    console.log(HELP);
    if (!flags.help) process.exitCode = 1;
    return;
  }
  const outDir = resolvePath(flags.out);
  fs.mkdirSync(outDir, { recursive: true });

  const resultsPayload = JSON.parse(fs.readFileSync(resolvePath(flags.results), 'utf8'));
  const inputRows = flags.input ? JSON.parse(fs.readFileSync(resolvePath(flags.input), 'utf8')) : [];
  const addressByPlaceId = Object.fromEntries(
    inputRows.map((row) => [row.sourceKey || row.id, row.address || '']),
  );

  // 1. Recalculate with the current gates (READY_FOR_QA, commons category -> PROBABLE).
  const recalculated = recalculateResults(resultsPayload.results || []);
  const providerEmissions =
    resultsPayload.summary?.funnel?.provider_emissions ??
    resultsPayload.summary?.raw_candidates;
  const funnel = computeFunnel(recalculated, { providerEmissions });
  const coverage = computeCoverage(recalculated);

  // 2. Persist the raw snapshot and recalculation side by side.
  fs.writeFileSync(path.join(outDir, 'results.json'), `${JSON.stringify(resultsPayload)}\n`, 'utf8');
  if (flags.input) fs.copyFileSync(resolvePath(flags.input), path.join(outDir, 'pilot-input.json'));
  fs.writeFileSync(path.join(outDir, 'recalc.json'), `${JSON.stringify(recalculated)}\n`, 'utf8');
  fs.writeFileSync(path.join(outDir, 'funnel.json'), `${JSON.stringify(funnel, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(outDir, 'coverage.json'), `${JSON.stringify(coverage, null, 2)}\n`, 'utf8');

  // 3. Preview downloads (Wikimedia only, opt-in, parallel with a small worker pool).
  const previewsDir = path.join(outDir, 'previews');
  const previewMap = new Map();
  if (flags.previews) {
    fs.mkdirSync(previewsDir, { recursive: true });
    const cap = Number.isFinite(flags.maxPreviews) && flags.maxPreviews > 0 ? flags.maxPreviews : 220;
    const jobs = [];
    const seen = new Set();
    for (const result of recalculated) {
      for (const candidate of result.kept || []) {
        if (jobs.length >= cap) break;
        if (!['READY_FOR_QA', 'ACCEPTED', 'REVIEW'].includes(candidate.publication_status)) continue;
        if (seen.has(candidate.id)) continue;
        const url = previewUrlFor(candidate);
        if (!url) continue;
        seen.add(candidate.id);
        jobs.push({ id: candidate.id, url, file: `${safeFileName(candidate)}.jpg` });
      }
    }
    let downloaded = 0;
    let nextIndex = 0;
    const worker = async () => {
      while (nextIndex < jobs.length) {
        const job = jobs[nextIndex];
        nextIndex += 1;
        try {
          await downloadPreview(job.url, path.join(previewsDir, job.file));
          previewMap.set(job.id, `previews/${job.file}`);
          downloaded += 1;
        } catch (error) {
          console.error(`preview failed for ${job.id}: ${error?.message || error}`);
        }
      }
    };
    await Promise.all(Array.from({ length: 6 }, () => worker()));
    console.log(`previews downloaded: ${downloaded} of ${jobs.length}`);
  }

  // 4. Decision table for every kept candidate.
  const rows = buildDecisionRows(recalculated, { addressByPlaceId });
  writeDecisionTable(outDir, rows);

  // 5. Contact sheets grouped by PDP.
  const html = renderQaContactSheets(recalculated, {
    addressByPlaceId,
    previewFor: (candidate) => previewMap.get(candidate.id) || null,
  });
  fs.writeFileSync(path.join(outDir, 'contact-sheets.html'), html, 'utf8');

  // 6. Manifest.
  if (!flags.noManifest) {
    console.log(`manifest entries: ${writeManifest(outDir)}`);
  }

  console.log(
    JSON.stringify(
      {
        out: outDir,
        places: coverage.places_total,
        ready_for_qa_places: coverage.places_ready_for_qa,
        review_only_places: coverage.places_review_only,
        no_candidate_places: coverage.places_without_usable_candidates,
        ready_for_qa_candidates: coverage.ready_for_qa_candidates,
        review_candidates: coverage.review_candidates,
        decision_rows: rows.length,
        funnel,
      },
      null,
      1,
    ),
  );
}

main().catch((error) => {
  console.error(error?.stack || String(error));
  process.exitCode = 1;
});

