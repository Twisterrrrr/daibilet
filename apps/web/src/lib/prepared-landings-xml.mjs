import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

export const LANDINGS_XML_LIMIT = 256 * 1024;
export const LANDINGS_AUTHORITY_LIMIT = 8192;
const schema = 'prepared-landings-xml-v1';
const digest = /^[a-f0-9]{64}$/;
const scopeName = /^[A-Za-z0-9_-]{1,96}$/;
const leaseLimit = 15 * 60 * 1000;
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const uint = x => Number.isSafeInteger(x) && x >= 0;

export async function readLandingsFile(path, limit) {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await file.stat();
    const { size } = stat;
    if (!stat.isFile() || size <= 0 || size > limit) throw Error('Invalid Landings input size');
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== size) throw Error('Landings input changed during read');
    return bytes.subarray(0, size);
  } finally { await file.close(); }
}

export function readLandingsReceipt(raw, expectedScope, expectedChunk = 'landings') {
  const x = JSON.parse(raw);
  if (x?.schema !== schema || !['landings', 'landings-v2'].includes(expectedChunk) || x.chunk !== expectedChunk || !scopeName.test(expectedScope) || x.scope !== expectedScope ||
      !uint(x.sequence) || !uint(x.validFrom) || !uint(x.validUntil) || x.validUntil <= x.validFrom ||
      x.validUntil - x.validFrom > leaseLimit ||
      ![x.inputSha256, x.xmlSha256].every(s => typeof s === 'string' && digest.test(s)) ||
      !uint(x.xmlBytes) || x.xmlBytes < 1 || x.xmlBytes > LANDINGS_XML_LIMIT ||
      !uint(x.locations) || x.locations < 1 || x.locations > 500 ||
      x.lastmods !== 0) throw Error('Invalid Landings authority');
  return x;
}

export function checkLandingsXml(bytes, receipt) {
  if (bytes.length !== receipt.xmlBytes || sha256(bytes) !== receipt.xmlSha256) throw Error('Landings XML digest mismatch');
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const locs = [...xml.matchAll(/<loc>([^<>]+)<\/loc>/g)].map(match => match[1]);
  if (!xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n') ||
      !xml.endsWith('</urlset>\n') || /<!DOCTYPE|<!ENTITY/i.test(xml) ||
      locs.length !== receipt.locations || new Set(locs).size !== locs.length ||
      [...xml.matchAll(/<url>/g)].length !== locs.length ||
      [...xml.matchAll(/<lastmod>[^<>]+<\/lastmod>/g)].length !== receipt.lastmods) throw Error('Invalid Landings XML shape');
}

export async function readPreparedLandings({ dir, authorityPath, scope, chunk, clock = Date.now }) {
  try {
    if (!isAbsolute(dir ?? '') || !isAbsolute(authorityPath ?? '')) return null;
    const auth = await readLandingsFile(authorityPath, LANDINGS_AUTHORITY_LIMIT);
    const admitted = readLandingsReceipt(auth, scope, chunk);
    const before = clock();
    if (before < admitted.validFrom || before >= admitted.validUntil) return null;
    const bytes = await readLandingsFile(join(dir, admitted.xmlSha256 + '.xml'), LANDINGS_XML_LIMIT);
    checkLandingsXml(bytes, admitted);
    if (!auth.equals(await readLandingsFile(authorityPath, LANDINGS_AUTHORITY_LIMIT))) return null;
    const after = clock();
    const remainingSeconds = Math.floor((admitted.validUntil - after) / 1000);
    return after >= admitted.validFrom && remainingSeconds > 0 ? { bytes, remainingSeconds } : null;
  } catch { return null; }
}

export async function preparedLandingsResponse(options, headers) {
  const result = await readPreparedLandings(options);
  if (!result) return new Response('Sitemap temporarily unavailable', {
    status: 503, headers: { ...headers, 'Cache-Control': 'no-store' },
  });
  return new Response(Uint8Array.from(result.bytes), {
    headers: { ...headers, 'Cache-Control': 'public, s-maxage=' + Math.min(900, result.remainingSeconds) + ', must-revalidate' },
  });
}