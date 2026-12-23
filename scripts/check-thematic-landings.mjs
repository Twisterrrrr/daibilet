#!/usr/bin/env node
/**
 * Post-deploy verification for thematic landings (new-year / concerts-genre / family-kids).
 * Read-only: only HTTP GET to the public base. No writes, no revalidation.
 *
 * Checks:
 *  - HTTP 200 and non-zero "Найдено N" for national + geo pages;
 *  - robots meta is not "noindex" on non-empty pages;
 *  - reports x-nextjs-cache / ETag so a stuck STALE page can be spotted;
 *  - Saint Petersburg is present in the city list of /novyj-god.
 *
 * Usage: node scripts/check-thematic-landings.mjs [--base https://daibilet.ru]
 * Exit code 1 if any check fails.
 */

const args = process.argv.slice(2);
const baseArg = args.indexOf('--base');
const BASE = (baseArg >= 0 ? args[baseArg + 1] : 'https://daibilet.ru').replace(/\/$/, '');

const PATHS = [
  '/novyj-god',
  '/novyj-god/saint-petersburg',
  '/novyj-god/moscow',
  '/novyj-god/kazan',
  '/novyj-god/ekaterinburg',
  '/kontserty',
  '/kontserty/moscow',
  '/kontserty/saint-petersburg',
  '/detyam-i-semyam',
  '/detyam-i-semyam/moscow',
  '/detyam-i-semyam/saint-petersburg',
];

function parseTotal(html) {
  const m = /Найдено\s*<strong>(\d+)<\/strong>/.exec(html || '');
  return m ? Number(m[1]) : null;
}

function parseRobots(html) {
  const m = /<meta name="robots" content="([^"]*)"/.exec(html || '');
  return m ? m[1] : '';
}

let failed = 0;
for (const path of PATHS) {
  try {
    const res = await fetch(`${BASE}${path}`, { headers: { 'User-Agent': 'daibilet-landing-check' } });
    const html = await res.text();
    const total = parseTotal(html);
    const robots = parseRobots(html);
    const cache = res.headers.get('x-nextjs-cache') || '-';
    const etag = res.headers.get('etag') || '-';
    const problems = [];
    if (res.status !== 200) problems.push(`http=${res.status}`);
    if (total == null) {
      if (!html.includes('Найдено')) problems.push('no "Найдено" marker');
    } else if (total === 0) {
      problems.push('total=0');
    }
    if (total != null && total > 0 && /noindex/i.test(robots)) problems.push(`robots=${robots}`);
    if (problems.length) failed += 1;
    console.log(
      `${problems.length ? 'FAIL' : 'ok  '} ${path} | http=${res.status} total=${total ?? 'n/a'} robots="${robots}" cache=${cache} etag=${etag}${problems.length ? ` | ${problems.join('; ')}` : ''}`,
    );
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${path} | error=${String(error && error.message ? error.message : error)}`);
  }
}

const national = await fetch(`${BASE}/novyj-god`, { headers: { 'User-Agent': 'daibilet-landing-check' } }).then((r) => r.text());
const hasSpb = national.includes('Санкт-Петербург');
console.log(`${hasSpb ? 'ok  ' : 'FAIL'} /novyj-god city list contains "Санкт-Петербург"`);
if (!hasSpb) failed += 1;

console.log(failed ? `\nRESULT: ${failed} problem(s)` : '\nRESULT: OK');
process.exit(failed ? 1 : 0);
