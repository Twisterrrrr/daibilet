import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

const hex = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const hash = x => createHash('sha256').update(x).digest('hex');
const clock = x => Number.isSafeInteger(x) && x >= 0;
const schema = 'eventpage-prepared-public-v1';
const maxLease = 15 * 60 * 1000;

async function readBounded(path, max) {
  const file = await open(path, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size <= 0 || stat.size > max) throw new Error('invalid size');
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const {bytesRead} = await file.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new Error('file changed');
    return bytes.subarray(0, offset);
  } finally { await file.close(); }
}

function validGeneration(value) {
  return value && typeof value.epoch === 'string' && /^[1-9]\d{0,19}$/.test(value.epoch)
    && hex(value.catalogSha256) && hex(value.inputsSha256);
}

function sameGeneration(left, right) {
  return validGeneration(left) && validGeneration(right)
    && left.epoch === right.epoch && left.catalogSha256 === right.catalogSha256
    && left.inputsSha256 === right.inputsSha256;
}

export function parseEventPagePreparedAuthority(raw) {
  const r = JSON.parse(raw);
  if (r?.schema !== schema || !validGeneration(r.generation) || !Array.isArray(r.bundles)
    || r.bundles.length < 1 || r.bundles.length > 2) throw new Error('invalid authority');
  for (const x of r.bundles) {
    if (!x || !hex(x.sha256) || !clock(x.validFrom) || !clock(x.validUntil)
      || x.validUntil <= x.validFrom || x.validUntil - x.validFrom > maxLease) throw new Error('invalid lease');
  }
  if (new Set(r.bundles.map(x => x.sha256)).size !== r.bundles.length) throw new Error('duplicate bundle');
  return r;
}

function parseBundle(raw, generation) {
  const x = JSON.parse(raw);
  if (x?.schema !== schema || !sameGeneration(x.generation, generation)
    || !Array.isArray(x.destinations) || !x.destinations.length || x.destinations.length > 1500
    || !x.destinations.every(d => d && ['city','region'].includes(d.type) &&
      typeof d.name === 'string' && Array.isArray(d.categories))
    || !Array.isArray(x.recommendations) || x.recommendations.length > 6
    || !x.recommendations.every(d => d && typeof d.id === 'string' && typeof d.title === 'string')) {
    throw new Error('invalid bundle');
  }
  return x;
}

/** The process may read but must never write either local mount (authority and payload). */
export async function readEventPagePrepared({authorityPath, bundleDir, now=Date.now, read=readBounded} = {}) {
  try {
    if (!isAbsolute(authorityPath ?? '') || !isAbsolute(bundleDir ?? '')) return null;
    const authority = await read(authorityPath, 4096);
    const r = parseEventPagePreparedAuthority(authority);
    for (const item of r.bundles) {
      try {
        const t = now();
        if (!clock(t) || t < item.validFrom || t >= item.validUntil) continue;
        const raw = await read(join(bundleDir, item.sha256 + '.json'), 512 * 1024);
        if (hash(raw) !== item.sha256) continue;
        const out = parseBundle(raw, r.generation);
        // Never serve a verified file after a concurrent authority change or lease expiry.
        const observed = await read(authorityPath, 4096);
        if (hash(observed) !== hash(authority)) return null;
        const last = now();
        if (!clock(last) || last < item.validFrom || last >= item.validUntil) return null;
        return out;
      } catch { /* Try only the other independently authorized compatible file. */ }
    }
  } catch { /* No authority, or invalid current authority: hold closed. */ }
  return null;
}

/** OFF/foreign calls follow old path; ON never calls the stock catalogue even if null. */
export async function eventPagePreparedOrLegacy({enabled, scope, field, prepared, legacy}) {
  if (!enabled || scope !== 'event-page') return legacy();
  const value = await prepared().catch(() => null);
  return value?.[field] ?? [];
}