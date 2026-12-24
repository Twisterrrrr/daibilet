/**
 * MEDIA.STUDIO.V1 server: local-only (127.0.0.1:4177) web UI for the V3 search
 * engine and the pilot acceptance queue.
 *
 * - no external dependencies (node:http), no Docker, no DB, no keys required;
 * - reuses scripts/media-search-v3.mjs (spawn, fixed script, no shell) for
 *   search and batch runs, and scripts/lib/media-studio-store.mjs for state;
 * - all data stays in var/media-studio (gitignored); production is never touched.
 *
 *   pnpm media:studio
 *   open http://localhost:4177
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  STUDIO_VERSION,
  acceptedArchive,
  buildProgress,
  buildStudioDecisionRows,
  decisionsCsv,
  defaultDataDir,
  exportSourcesMarkdown,
  importPilotPack,
  loadPilot,
  loadState,
  resolvePilotSourceDir,
  setAssignment,
  setDecision,
  setSettings,
} from '../lib/media-studio-store.mjs';
import { loadSourceRegistry } from '../lib/media-source-registry.mjs';
import { PROVIDER_ENV_KEYS } from '../lib/open-photo-providers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const DATA_DIR = defaultDataDir(ROOT);
const PILOT_DIR = path.join(DATA_DIR, 'pilot');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const JOBS_DIR = path.join(DATA_DIR, 'jobs');
const EXPORTS_DIR = path.join(DATA_DIR, 'exports');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const HTTP_CACHE = path.join(DATA_DIR, 'http-cache');
const PUBLIC_DIR = path.join(__dirname, 'public');
const HOST = '127.0.0.1';
const PORT = Number(process.env.MEDIA_STUDIO_PORT) || 4177;

const ALLOWED_PROFILES = new Set(['hero', 'gallery', 'article', 'historical', 'card']);
const AUTO_PROVIDERS = new Set([
  'wikidata', 'commons', 'openverse', 'pastvu', 'archive', 'loc', 'panoramax', 'aic', 'cleveland',
  'wellcome', 'flickr', 'europeana', 'pixabay', 'unsplash', 'pexels',
]);
const ALLOWED_INPUT_FILES = [
  path.join(ROOT, 'data/places/pdp.json'),
  path.join(ROOT, 'data/places/pdp-review-queue.json'),
];

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(JOBS_DIR, { recursive: true });
fs.mkdirSync(EXPORTS_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

let pilot = null;
const jobs = new Map();

/* ------------------------------------------------------------------ */
/* Pilot import                                                        */
/* ------------------------------------------------------------------ */

function ensurePilot({ force = false } = {}) {
  const hasLocal = fs.existsSync(path.join(PILOT_DIR, 'recalc.json'));
  if (!hasLocal || force) {
    const source = resolvePilotSourceDir(ROOT);
    if (source && path.resolve(source) !== path.resolve(PILOT_DIR)) {
      importPilotPack({ sourceDir: source, destDir: DATA_DIR });
    }
  }
  pilot = fs.existsSync(path.join(PILOT_DIR, 'recalc.json')) ? loadPilot(PILOT_DIR) : null;
  return pilot;
}

/* ------------------------------------------------------------------ */
/* Jobs (spawn the existing V3 CLI; no shell, fixed script)            */
/* ------------------------------------------------------------------ */

function newJob(kind, args, outFile) {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const job = {
    id,
    kind,
    status: 'running',
    lines: [],
    createdAt: new Date().toISOString(),
    outFile,
    error: null,
    result: null,
  };
  jobs.set(id, job);
  const child = spawn(process.execPath, ['scripts/media-search-v3.mjs', ...args], {
    cwd: ROOT,
    shell: false,
    windowsHide: true,
  });
  job.child = child;
  const pushLines = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (line.trim()) job.lines.push(line.slice(0, 500));
    }
    if (job.lines.length > 400) job.lines = job.lines.slice(-400);
  };
  child.stdout.on('data', pushLines);
  child.stderr.on('data', pushLines);
  child.on('error', (error) => {
    job.status = 'failed';
    job.error = String(error?.message || error);
  });
  child.on('close', (code) => {
    if (job.status === 'stopped') return;
    if (code === 0 && outFile && fs.existsSync(outFile)) {
      try {
        job.result = JSON.parse(fs.readFileSync(outFile, 'utf8'));
        job.status = 'done';
      } catch (error) {
        job.status = 'failed';
        job.error = `result parse: ${error?.message || error}`;
      }
    } else {
      job.status = code === 0 ? 'done' : 'failed';
      if (code !== 0) job.error = `exit code ${code}`;
    }
  });
  return job;
}

function stopJob(id) {
  const job = jobs.get(id);
  if (!job || job.status !== 'running') return false;
  job.status = 'stopped';
  try {
    job.child.kill();
  } catch {
    // already dead
  }
  return true;
}

function publicJob(job) {
  return {
    id: job.id,
    kind: job.kind,
    status: job.status,
    lines: job.lines.slice(-80),
    error: job.error,
    result: job.result,
  };
}

function buildSearchArgs(payload) {
  const id = `search-${Date.now().toString(36)}`;
  const dir = path.join(JOBS_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  const aliases = String(payload.aliases || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const place = {
    sourceKey: id,
    name: String(payload.name || payload.text || '').trim().slice(0, 200),
    city: String(payload.city || '').trim().slice(0, 120),
    address: String(payload.address || '').trim().slice(0, 200),
    aliases,
    description: String(payload.article || '').slice(0, 2000),
  };
  if (payload.lat !== '' && payload.lat !== undefined && Number.isFinite(Number(payload.lat))) {
    place.latitude = Number(payload.lat);
  }
  if (payload.lon !== '' && payload.lon !== undefined && Number.isFinite(Number(payload.lon))) {
    place.longitude = Number(payload.lon);
  }
  if (!place.name && !aliases.length && !Number.isFinite(place.latitude)) {
    throw new Error('Укажите название, текст, альтернативное название или координаты');
  }
  const inputFile = path.join(dir, 'input.json');
  fs.writeFileSync(inputFile, JSON.stringify([place]), 'utf8');
  const outFile = path.join(dir, 'out.json');
  const profile = ALLOWED_PROFILES.has(payload.profile) ? payload.profile : 'gallery';
  const args = [
    '--input', inputFile,
    '--profile', profile,
    '--out', outFile,
    '--report', path.join(dir, 'report.md'),
    '--state', path.join(dir, 'state.json'),
    '--cache-dir', HTTP_CACHE,
    '--force',
    '--threshold', String(Number.isFinite(Number(payload.threshold)) ? Number(payload.threshold) : 40),
  ];
  const providers = (payload.providers || []).filter((p) => AUTO_PROVIDERS.has(p));
  if (providers.length) args.push('--providers', providers.join(','));
  return { args, outFile, id };
}

function buildBatchArgs(payload) {
  const id = `batch-${Date.now().toString(36)}`;
  const dir = path.join(JOBS_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  const outFile = path.join(dir, 'out.json');
  const profile = ALLOWED_PROFILES.has(payload.profile) ? payload.profile : 'gallery';
  const args = ['--profile', profile, '--out', outFile, '--report', path.join(dir, 'report.md')];
  const providers = (payload.providers || []).filter((p) => AUTO_PROVIDERS.has(p));
  if (providers.length) args.push('--providers', providers.join(','));
  args.push('--state', path.join(DATA_DIR, 'batch-state.json'), '--cache-dir', HTTP_CACHE);
  const source = String(payload.source || 'all');
  if (source === 'pdp') {
    if (!payload.pdp) throw new Error('Выберите PDP');
    args.push('--pdp', String(payload.pdp).slice(0, 120));
  } else if (source === 'city') {
    if (!payload.city) throw new Error('Укажите город');
    args.push('--city', String(payload.city).slice(0, 120));
  } else if (source === 'review') {
    args.push('--queue', 'review');
  } else if (source === 'none') {
    // PDP without usable candidates from the pilot snapshot.
    const inputRows = JSON.parse(fs.readFileSync(path.join(PILOT_DIR, 'pilot-input.json'), 'utf8'));
    const noneIds = new Set((pilot?.places || []).filter((p) => p.bucket === 'none').map((p) => p.id));
    const subset = inputRows.filter((row) => noneIds.has(row.sourceKey || row.id));
    const inputFile = path.join(dir, 'input.json');
    fs.writeFileSync(inputFile, JSON.stringify(subset), 'utf8');
    args.push('--input', inputFile);
  } else if (source === 'upload') {
    const file = path.join(UPLOADS_DIR, path.basename(String(payload.upload || '')));
    if (!fs.existsSync(file)) throw new Error('Загруженный файл не найден');
    args.push('--input', file);
  } else {
    args.push('--input', ALLOWED_INPUT_FILES[0]);
  }
  if (!payload.resume) args.push('--force');
  if (payload.resume) args.push('--resume');
  if (Number.isFinite(Number(payload.limit)) && Number(payload.limit) > 0) {
    args.push('--limit', String(Math.min(Number(payload.limit), 200)));
  }
  return { args, outFile, id };
}

/* ------------------------------------------------------------------ */
/* HTTP helpers                                                        */
/* ------------------------------------------------------------------ */

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

function readBody(req, limitBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error('bad json'));
      }
    });
    req.on('error', reject);
  });
}

function sendFile(res, file, headers = {}) {
  if (!fs.existsSync(file)) {
    sendJson(res, 404, { error: 'not found' });
    return;
  }
  const ext = path.extname(file).toLowerCase();
  const types = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
    '.csv': 'text/csv; charset=utf-8',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.zip': 'application/zip',
  };
  res.writeHead(200, {
    'Content-Type': types[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
    ...headers,
  });
  fs.createReadStream(file).pipe(res);
}

function providerStatus(provider) {
  const keyEnv = PROVIDER_ENV_KEYS[provider] || null;
  return { key_env: keyEnv, has_key: keyEnv ? Boolean(process.env[keyEnv]) : true };
}

/* ------------------------------------------------------------------ */
/* Router                                                              */
/* ------------------------------------------------------------------ */

function runTarZip(folderPath, zipPath) {
  return new Promise((resolve) => {
    const child = spawn(
      'tar',
      ['-a', '-c', '-f', zipPath, '-C', path.dirname(folderPath), path.basename(folderPath)],
      { shell: false, windowsHide: true },
    );
    child.on('close', (code) => resolve(code === 0));
    child.on('error', () => resolve(false));
  });
}

async function handleApi(req, res, url) {
  const { pathname, searchParams } = url;
  const state = loadState(STATE_FILE);
  const places = pilot?.places || [];

  if (req.method === 'GET' && pathname === '/api/status') {
    return sendJson(res, 200, {
      version: STUDIO_VERSION,
      host: HOST,
      port: PORT,
      pilot: {
        loaded: Boolean(pilot),
        places: places.length,
        imported_at: pilot?.meta?.imported_at || null,
        source: pilot?.meta?.source || null,
      },
      progress: buildProgress(places, state),
    });
  }
  if (req.method === 'GET' && pathname === '/api/pilot') {
    return sendJson(res, 200, {
      loaded: Boolean(pilot),
      places,
      progress: buildProgress(places, state),
      decisions: state.decisions,
      assignments: state.assignments,
      coverage: pilot?.coverage || null,
      funnel: pilot?.funnel || null,
      meta: pilot?.meta || null,
    });
  }
  if (req.method === 'POST' && pathname === '/api/decision') {
    const body = await readBody(req);
    const saved = setDecision(STATE_FILE, body);
    return sendJson(res, 200, { ok: true, progress: buildProgress(places, saved) });
  }
  if (req.method === 'POST' && pathname === '/api/assign') {
    const body = await readBody(req);
    setAssignment(STATE_FILE, body);
    return sendJson(res, 200, { ok: true, assignments: loadState(STATE_FILE).assignments });
  }
  if (req.method === 'GET' && pathname === '/api/decisions') {
    return sendJson(res, 200, { rows: buildStudioDecisionRows(places, state) });
  }
  if (req.method === 'GET' && pathname === '/api/export') {
    return handleExport(res, state, places, searchParams);
  }
  if (req.method === 'POST' && pathname === '/api/search') {
    const body = await readBody(req);
    const { args, outFile, id } = buildSearchArgs(body);
    const job = newJob('search', args, outFile);
    return sendJson(res, 200, { jobId: job.id, searchId: id });
  }
  if (req.method === 'POST' && pathname === '/api/batch') {
    const body = await readBody(req);
    const { args, outFile } = buildBatchArgs(body);
    const job = newJob('batch', args, outFile);
    return sendJson(res, 200, { jobId: job.id });
  }
  const jobMatch = pathname.match(/^\/api\/job\/([\w-]+)(\/stop)?$/);
  if (jobMatch) {
    const job = jobs.get(jobMatch[1]);
    if (!job) return sendJson(res, 404, { error: 'job not found' });
    if (jobMatch[2] && req.method === 'POST') return sendJson(res, 200, { stopped: stopJob(job.id) });
    return sendJson(res, 200, publicJob(job));
  }
  if (req.method === 'GET' && pathname === '/api/sources') {
    return sendJson(res, 200, { sources: listSources(state) });
  }
  if (req.method === 'POST' && pathname === '/api/settings') {
    const body = await readBody(req);
    const patch = {};
    if (Array.isArray(body.disabledProviders)) {
      patch.disabledProviders = body.disabledProviders.map(String).slice(0, 200);
    }
    const saved = setSettings(STATE_FILE, patch);
    return sendJson(res, 200, { ok: true, settings: saved.settings });
  }
  if (req.method === 'GET' && pathname === '/api/stats') {
    return sendJson(res, 200, buildStats(places, state, pilot));
  }
  if (req.method === 'POST' && pathname === '/api/import-pilot') {
    ensurePilot({ force: true });
    return sendJson(res, 200, { ok: true, places: pilot?.places?.length || 0 });
  }
  if (req.method === 'POST' && pathname === '/api/upload') {
    const body = await readBody(req, 6 * 1024 * 1024);
    const name = path.basename(String(body.name || 'upload.json')).replace(/[^\w.\-]+/g, '_');
    fs.writeFileSync(path.join(UPLOADS_DIR, name), String(body.content || ''), 'utf8');
    return sendJson(res, 200, { ok: true, name });
  }
  return sendJson(res, 404, { error: 'unknown api' });
}

function listSources(state) {
  const registry = loadSourceRegistry();
  const disabled = new Set(state.settings?.disabledProviders || []);
  return registry.sources.map((source) => ({
    id: source.source_id,
    name: source.source_name,
    url: source.source_url,
    type: source.source_type,
    priority: source.priority,
    automation: source.automation,
    api_available: source.api_available,
    api_url: source.api_url,
    default_decision: source.default_license_decision,
    verification: source.verification_status,
    policy_url: source.license_policy_url,
    notes: source.notes,
    enabled: !disabled.has(source.source_id),
    ...providerStatus(source.source_id),
  }));
}

async function handleExport(res, state, places, searchParams) {
  const type = String(searchParams.get('type') || 'decisions-json');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  if (type === 'sources-md') {
    res.writeHead(200, {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': 'attachment; filename="SOURCES.md"',
    });
    return res.end(exportSourcesMarkdown(places, state));
  }
  if (type === 'decisions-csv') {
    const csv = decisionsCsv(buildStudioDecisionRows(places, state));
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="decisions.csv"',
    });
    return res.end(`${csv}\n`);
  }
  if (type === 'decisions-json') {
    const rows = buildStudioDecisionRows(places, state);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="decisions.json"',
    });
    return res.end(`${JSON.stringify(rows, null, 1)}\n`);
  }
  if (type === 'accepted-json') {
    const archive = acceptedArchive(places, state);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="accepted-${stamp}.json"`,
    });
    return res.end(`${JSON.stringify(archive, null, 1)}\n`);
  }
  if (type === 'qa-pack') {
    const folder = path.join(EXPORTS_DIR, `qa-pack-${stamp}`);
    fs.mkdirSync(folder, { recursive: true });
    const rows = buildStudioDecisionRows(places, state);
    fs.writeFileSync(path.join(folder, 'decisions.json'), `${JSON.stringify(rows, null, 1)}\n`, 'utf8');
    fs.writeFileSync(path.join(folder, 'decisions.csv'), `${decisionsCsv(rows)}\n`, 'utf8');
    fs.writeFileSync(path.join(folder, 'SOURCES.md'), exportSourcesMarkdown(places, state), 'utf8');
    fs.writeFileSync(
      path.join(folder, 'accepted.json'),
      `${JSON.stringify(acceptedArchive(places, state), null, 1)}\n`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(folder, 'progress.json'),
      `${JSON.stringify(buildProgress(places, state), null, 2)}\n`,
      'utf8',
    );
    for (const file of ['pilot-input.json', 'coverage.json', 'funnel.json', 'manifest.sha256']) {
      const from = path.join(PILOT_DIR, file);
      if (fs.existsSync(from)) fs.copyFileSync(from, path.join(folder, file));
    }
    const zipPath = path.join(EXPORTS_DIR, `qa-pack-${stamp}.zip`);
    const zipped = await runTarZip(folder, zipPath);
    if (zipped) {
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="qa-pack-${stamp}.zip"`,
      });
      return fs.createReadStream(zipPath).pipe(res);
    }
    return sendJson(res, 200, { ok: true, folder, zip: null });
  }
  return sendJson(res, 400, { error: `unknown export type: ${type}` });
}

function buildStats(places, state, pilotData) {
  const progress = buildProgress(places, state);
  const byStatus = {};
  const byLicense = {};
  const byCity = {};
  const byType = {};
  const bySource = {};
  const bump = (obj, key) => {
    obj[key] = (obj[key] || 0) + 1;
  };
  for (const place of places) {
    const city = place.city || 'unknown';
    byCity[city] = byCity[city] || { places: 0, accepted: 0, rejected: 0, pending: 0 };
    byCity[city].places += 1;
    bump(byType, place.placeType || 'UNKNOWN');
    for (const candidate of place.candidates || []) {
      bump(byStatus, candidate.publication_status);
      bump(byLicense, candidate.license_decision);
      bump(bySource, candidate.source);
      const decision = state.decisions[candidate.id]?.qa_decision || 'pending';
      if (decision === 'ACCEPTED') byCity[city].accepted += 1;
      else if (decision === 'REJECTED') byCity[city].rejected += 1;
      else byCity[city].pending += 1;
    }
  }
  return {
    progress,
    byStatus,
    byLicense,
    byCity,
    byType,
    bySource,
    coverage: pilotData?.coverage || null,
  };
}

/* ------------------------------------------------------------------ */
/* Server                                                              */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    const pathname = decodeURIComponent(url.pathname);
    if (pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method === 'GET' && pathname.startsWith('/previews/')) {
      const file = path.basename(pathname.slice('/previews/'.length));
      return sendFile(res, path.join(PILOT_DIR, 'previews', file));
    }
    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      return sendFile(res, path.join(PUBLIC_DIR, 'index.html'));
    }
    if (req.method === 'GET' && (pathname === '/app.js' || pathname === '/styles.css')) {
      return sendFile(res, path.join(PUBLIC_DIR, pathname.slice(1)));
    }
    return sendJson(res, 404, { error: 'not found' });
  } catch (error) {
    return sendJson(res, 500, { error: String(error?.message || error) });
  }
});

ensurePilot();
server.listen(PORT, HOST, () => {
  console.log(`DAIBILET Media Studio ${STUDIO_VERSION}`);
  console.log(`  url:   http://localhost:${PORT}`);
  console.log(
    `  pilot: ${pilot ? `${pilot.places.length} PDP (${pilot.meta?.source || 'local'})` : 'not loaded'}`,
  );
  console.log(`  data:  ${DATA_DIR}`);
});





