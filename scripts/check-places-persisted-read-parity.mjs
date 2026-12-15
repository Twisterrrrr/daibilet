import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const fields = ['kind', 'family', 'canonical', 'placeType', 'placeSubtype', 'hubEligible', 'scale', 'logistics'];
const routes = ['places:list', 'venues:list', 'locations:list', 'places:pdp', 'venues:pdp', 'locations:pdp', 'places:sitemap'];

export function validatePlacesReadParity(baseline, candidate) {
  const failures = [];
  const byId = new Map();
  const baselineRoutes = new Set();
  function index(rows, label) {
    const indexed = new Map();
    for (const row of rows) {
      if (!row?.id || !row.context || fields.some(field => !Object.hasOwn(row, field) || row[field] === undefined)) {
        failures.push({ problem: 'invalid-row', label });
        continue;
      }
      const key = JSON.stringify([row.context, row.id]);
      if (indexed.has(key)) failures.push({ problem: 'duplicate-row', key, label });
      indexed.set(key, row);
      if (label === 'baseline') {
        baselineRoutes.add(row.context.split('?')[0]);
        if (!byId.has(row.id)) byId.set(row.id, new Set());
        if (row.kind != null) byId.get(row.id).add(row.kind);
      }
    }
    return indexed;
  }
  const before = index(baseline, 'baseline'), after = index(candidate, 'candidate');
  for (const route of routes) if (!baselineRoutes.has(route)) failures.push({ problem: 'missing-route', route });
  for (const [id, values] of byId) if (values.size !== 1) failures.push({ problem: 'unresolved-effective-kind', id, kinds: [...values] });
  for (const [key, row] of before) {
    const next = after.get(key);
    if (!next) { failures.push({ problem: 'missing-id', key }); continue; }
    for (const field of fields) if (row[field] !== next[field]) failures.push({ problem: 'field-drift', key, field });
    if (next.classifiedBy !== 'persisted') failures.push({ problem: 'unproven-persisted-read', key });
  }
  for (const key of after.keys()) if (!before.has(key)) failures.push({ problem: 'unexpected-id', key });
  const beforeOrder = [...before.keys()].filter(key => JSON.parse(key)[0].split('?')[0].endsWith(':list'));
  const afterOrder = [...after.keys()].filter(key => JSON.parse(key)[0].split('?')[0].endsWith(':list'));
  if (JSON.stringify(beforeOrder) !== JSON.stringify(afterOrder)) failures.push({ problem: 'list-order-drift' });
  return { status: failures.length ? 'HOLD' : 'GO', baseline: before.size, candidate: after.size, failures };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [baseline, candidate] = process.argv.slice(2);
  if (!baseline || !candidate) {
    console.error('Usage: node scripts/check-places-persisted-read-parity.mjs baseline.json candidate.json');
    process.exitCode = 2;
  } else {
    const load = path => JSON.parse(readFileSync(path, 'utf8'));
    const result = validatePlacesReadParity(load(baseline), load(candidate));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.status === 'GO' ? 0 : 1;
  }
}