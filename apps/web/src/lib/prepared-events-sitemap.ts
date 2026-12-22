import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rename, rmdir, lstat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

export const preparedChunks = ['events'] as const;
export type PreparedChunk = typeof preparedChunks[number];
type ChunkMap<T> = Record<PreparedChunk, T>;
const sourceNames = ['r2', 'freshness', 'eventPage', 'calendar'] as const;
const maxXmlBytes = 8 * 1024 * 1024;
const identifier = /^[A-Za-z0-9_-]{1,96}$/;
const digest = /^[a-f0-9]{64}$/;
type Source = typeof sourceNames[number];

export type SitemapReceipt = {
  scope: string;
  sequence: number;
  validFrom: number;
  validUntil: number;
  revisions: Record<Source, string>;
  counts: { catalogItems: number; freshness: number; eventPages: number };
};
type Manifest = SitemapReceipt & {
  version: 1;
  xml: ChunkMap<{ sha256: string; bytes: number }>;
};
type Ref = { sequence: number; directory: string; manifestSha256: string };
type Pointer = { version: 1; watermark: number; current: Ref; previous: Ref | null };

function requireValue(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function record(value: unknown): Record<string, unknown> {
  requireValue(value && typeof value === 'object' && !Array.isArray(value), 'Invalid sitemap record');
  return value as Record<string, unknown>;
}
function uint(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function key(value: unknown): value is string {
  return typeof value === 'string' && identifier.test(value);
}
function revision(value: unknown): value is string {
  return typeof value === 'string' && digest.test(value);
}
function sha(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}
function requireRoot(dir: string) {
  requireValue(isAbsolute(dir), 'Sitemap bundle directory must be absolute');
}
function parseReceipt(value: unknown): SitemapReceipt {
  const v = record(value);
  const revisions = record(v.revisions);
  const counts = record(v.counts);
  requireValue(key(v.scope) && uint(v.sequence) && uint(v.validFrom) && uint(v.validUntil)
    && v.validUntil > v.validFrom, 'Invalid sitemap receipt');
  requireValue(Object.keys(revisions).length === sourceNames.length
    && sourceNames.every(name => revision(revisions[name])), 'Incomplete sitemap source revisions');
  requireValue(Object.keys(counts).length === 3 && ['catalogItems', 'freshness', 'eventPages']
    .every(name => uint(counts[name])), 'Incomplete sitemap proof counts');
  return {
    scope: v.scope, sequence: v.sequence, validFrom: v.validFrom, validUntil: v.validUntil,
    revisions: Object.fromEntries(sourceNames.map(name => [name, revisions[name]])) as SitemapReceipt['revisions'],
    counts: {
      catalogItems: counts.catalogItems as number, freshness: counts.freshness as number,
      eventPages: counts.eventPages as number,
    },
  };
}
function eligible(receipt: SitemapReceipt, scope: string, now: number) {
  return receipt.scope === scope && receipt.validFrom <= now && now < receipt.validUntil;
}
function ref(value: unknown): Ref {
  const v = record(value);
  requireValue(uint(v.sequence) && key(v.directory) && revision(v.manifestSha256), 'Invalid sitemap pointer reference');
  return { sequence: v.sequence, directory: v.directory, manifestSha256: v.manifestSha256 };
}
async function boundedRead(file: string, max: number) {
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    requireValue(stat.isFile() && stat.size > 0 && stat.size <= max, 'Invalid sitemap file size');
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      requireValue(bytesRead > 0, 'Incomplete sitemap file read');
      offset += bytesRead;
    }
    requireValue((await handle.stat()).size === stat.size, 'Sitemap file changed during read');
    return bytes;
  } finally {
    await handle.close();
  }
}
async function pointer(dir: string): Promise<Pointer> {
  const v = record(JSON.parse((await boundedRead(join(dir, 'pointer.json'), 8192)).toString('utf8')));
  requireValue(v.version === 1 && uint(v.watermark), 'Invalid sitemap pointer');
  const current = ref(v.current);
  const previous = v.previous === null ? null : ref(v.previous);
  requireValue(current.sequence <= v.watermark
    && (!previous || (previous.sequence <= v.watermark && previous.sequence !== current.sequence
      && previous.directory !== current.directory)), 'Invalid sitemap pointer watermark');
  return { version: 1, watermark: v.watermark, current, previous };
}
async function readBundle(dir: string, selected: Ref, scope: string, now: number) {
  const folder = join(dir, selected.directory);
  const bytes = await boundedRead(join(folder, 'manifest.json'), 8192);
  requireValue(sha(bytes) === selected.manifestSha256, 'Sitemap manifest fingerprint mismatch');
  const raw = record(JSON.parse(bytes.toString('utf8')));
  const manifest = parseReceipt(raw);
  requireValue(raw.version === 1 && selected.sequence === manifest.sequence && eligible(manifest, scope, now),
    'Sitemap manifest does not match selected eligible generation');
  const declared = record(raw.xml);
  requireValue(Object.keys(declared).length === 1, 'Incomplete Events sitemap bundle');
  const result = {} as ChunkMap<Buffer>;
  for (const chunk of preparedChunks) {
    const item = record(declared[chunk]);
    requireValue(revision(item.sha256) && uint(item.bytes) && item.bytes <= maxXmlBytes, 'Invalid XML manifest');
    const xml = await boundedRead(join(folder, chunk + '.xml'), maxXmlBytes);
    requireValue(xml.length === item.bytes && sha(xml) === item.sha256, 'Sitemap XML digest mismatch');
    result[chunk] = xml;
  }
  return { result, validUntil: manifest.validUntil, manifestBytes: bytes };
}
export async function readPreparedSitemap(dir: string, scope: string, chunk: PreparedChunk, clock = Date.now) {
  try {
    requireRoot(dir);
    requireValue(key(scope), 'Missing expected sitemap routing scope');
    const p = await pointer(dir);
    for (const selected of [p.current, p.previous]) {
      if (!selected) continue;
      try {
        const pair = await readBundle(dir, selected, scope, clock());
        const remainingSeconds = Math.floor((pair.validUntil - clock()) / 1000);
        if (remainingSeconds > 0) return { xml: pair.result[chunk], remainingSeconds };
      } catch {
        // A corrupt or expired candidate cannot replace a still-eligible reserve.
      }
    }
  } catch {
    // With no validated pointer, never fall back to an HTTP or database build.
  }
  return null;
}
/** Read-only observation; never extends a lease or makes an upstream request. */
export async function inspectPreparedEventsSitemapLease(
  dir: string, scope: string, warningSeconds = 900, clock = Date.now,
) {
  requireValue(uint(warningSeconds) && warningSeconds > 0, 'Invalid sitemap lease warning threshold');
  let watermark: number | null = null;
  let current: number | null = null;
  let lockPresent: boolean | null = null;
  let lockAgeSeconds: number | null = null;
  try {
    requireRoot(dir);
    requireValue(key(scope), 'Missing expected sitemap routing scope');
    try { const lock=await lstat(join(dir,'publisher.lock')); lockPresent=true; lockAgeSeconds=Math.max(0,Math.floor((clock()-lock.mtimeMs)/1000)); }
    catch(e) { if((e as NodeJS.ErrnoException).code==='ENOENT')lockPresent=false; }
    const p = await pointer(dir);
    watermark = p.watermark;
    current = p.current.sequence;
    for (const [role, selected] of [['current', p.current], ['previous', p.previous]] as const) {
      if (!selected) continue;
      try {
        const pair = await readBundle(dir, selected, scope, clock());
        const remainingSeconds = Math.floor((pair.validUntil - clock()) / 1000);
        if (remainingSeconds <= 0) continue;
        return { watermark, current, selected: selected.sequence, role, remainingSeconds,lockPresent,lockAgeSeconds,
          severity: role === 'previous' || remainingSeconds <= warningSeconds || lockPresent===null || (lockAgeSeconds??0)>300 ? 'warning' : 'ok' };
      } catch { /* only a verified, unexpired generation counts */ }
    }
  } catch { /* a missing or corrupt pointer is an alert, not a dynamic fallback */ }
  return { watermark, current, selected: null, role: null, remainingSeconds: 0,lockPresent,lockAgeSeconds,severity: 'critical' };
}

export function preparedSitemapUnavailable() {
  return new Response('Sitemap temporarily unavailable', {
    status: 503, headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
export async function preparedSitemapResponse(dir: string, scope: string, chunk: PreparedChunk,
  headers: Record<string, string>, ttl: number) {
  const result = await readPreparedSitemap(dir, scope, chunk);
  if (!result) return preparedSitemapUnavailable();
  return new Response(Uint8Array.from(result.xml), {
    headers: { ...headers, 'Cache-Control': 'public, s-maxage=' + Math.min(ttl, result.remainingSeconds) + ', must-revalidate' },
  });
}
async function readReceipt(file: string, expected: string) {
  const bytes = await boundedRead(file, 8192);
  requireValue(revision(expected) && sha(bytes) === expected, 'Sitemap receipt fingerprint mismatch');
  return parseReceipt(JSON.parse(bytes.toString('utf8')));
}
async function serialized<T>(dir: string, task: () => Promise<T>) {
  const lock = join(dir, 'publisher.lock');
  await mkdir(lock);
  try { return await task(); } finally { await rmdir(lock); }
}
async function syncWrite(file: string, content: string | Buffer) {
  const handle = await open(file, 'wx', 0o640);
  try { await handle.writeFile(content); await handle.sync(); } finally { await handle.close(); }
}
async function switchPointer(dir: string, result: Pointer) {
  const temp = join(dir, '.pointer-' + randomUUID());
  await syncWrite(temp, JSON.stringify(result));
  await rename(temp, join(dir, 'pointer.json'));
}
export async function buildPreparedEventsSitemap(input: {
  dir: string;
  receiptFile: string;
  receiptSha256: string;
  scope: string;
  build: (receipt: SitemapReceipt) => Promise<ChunkMap<string>>;
  clock?: () => number;
  minRemainingSeconds?: number;
}) {
  const { dir, receiptFile, receiptSha256, scope, build, clock = Date.now,
    minRemainingSeconds = 0 } = input;
  requireValue(uint(minRemainingSeconds), 'Invalid minimum lease remaining');
  const enoughLease = (receipt: SitemapReceipt) =>
    eligible(receipt, scope, clock()) && receipt.validUntil - clock() > minRemainingSeconds * 1000;
  requireRoot(dir);
  requireRoot(receiptFile);
  return serialized(dir, async () => {
    const accepted = await readReceipt(receiptFile, receiptSha256);
    requireValue(enoughLease(accepted), 'Receipt expired, future, wrong routing scope or insufficient remaining lease');
    let old: Pointer | null = null;
    try { old = await pointer(dir); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    requireValue(!old || accepted.sequence > old.watermark, 'Sitemap generation is not newer');
    const xml = await build(accepted);
    requireValue(JSON.stringify(accepted) === JSON.stringify(await readReceipt(receiptFile, receiptSha256)),
      'Sitemap source revisions changed while generating');
    requireValue(enoughLease(accepted), 'Sitemap source expired or insufficient remaining lease during generation');
    const directory = 'events-' + randomUUID();
    const dirNext = join(dir, directory);
    await mkdir(dirNext, { mode: 0o750 });
    const declared = {} as Manifest['xml'];
    for (const chunk of preparedChunks) {
      const bytes = Buffer.from(xml[chunk], 'utf8');
      requireValue(bytes.length > 0 && bytes.length <= maxXmlBytes
        && /^<\?xml[^\n]*\?>\n<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/.test(xml[chunk])
        && /<\/urlset>\n?$/.test(xml[chunk]), 'Malformed sitemap XML');
      declared[chunk] = { sha256: sha(bytes), bytes: bytes.length };
      await syncWrite(join(dirNext, chunk + '.xml'), bytes);
    }
    const manifest: Manifest = { version: 1, ...accepted, xml: declared };
    const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
    const next = { sequence: accepted.sequence, directory, manifestSha256: sha(manifestBytes) };
    await syncWrite(join(dirNext, 'manifest.json'), manifestBytes);
    await readBundle(dir, next, scope, clock());
    const previousCandidates = old ? [old.current, old.previous] : [];
    let previous: Ref | null = null;
    for (const candidate of previousCandidates) {
      if (!candidate) continue;
      try { await readBundle(dir, candidate, scope, clock()); previous = candidate; break; } catch { /* invalid */ }
    }
    requireValue(enoughLease(accepted)
      && JSON.stringify(accepted) === JSON.stringify(await readReceipt(receiptFile, receiptSha256)), 'Receipt changed before activation');
    await switchPointer(dir, { version: 1, watermark: accepted.sequence, current: next, previous });
    return manifest;
  });
}
export async function rollbackPreparedEventsSitemap(dir: string, scope: string, clock = Date.now) {
  requireRoot(dir);
  return serialized(dir, async () => {
    const current = await pointer(dir);
    requireValue(current.previous, 'No previous sitemap generation');
    await readBundle(dir, current.previous, scope, clock());
    await switchPointer(dir, { ...current, current: current.previous, previous: current.current });
    return current.previous.sequence;
  });
}

/** A periodic isolated producer may consume a NEW independently pinned receipt.
 * No stale-lease extension, retiming, or source generation occurs here. */
export async function renewPreparedEventsSitemap(input: Parameters<typeof buildPreparedEventsSitemap>[0]) {
  const { dir, scope, receiptFile, receiptSha256, clock = Date.now } = input;
  requireRoot(dir);
  requireRoot(receiptFile);
  const accepted = await readReceipt(receiptFile, receiptSha256);
  const state = await inspectPreparedEventsSitemapLease(dir, scope, 900, clock);
  requireValue(eligible(accepted, scope, clock()), 'Renewal receipt expired, future or wrong routing scope');
  if (state.watermark !== null && accepted.sequence <= state.watermark) return null;
  return buildPreparedEventsSitemap({ ...input, minRemainingSeconds: input.minRemainingSeconds ?? 900 });
}

/** Receive a transferred bundle without API/DB reads or changing its lease.
 * The trusted publisher must provide the manifest SHA independently of the inbox. */
export async function acceptPreparedEventsSitemapBundle(input: {
  dir: string; sourceDir: string; scope: string; manifestSha256: string;
  clock?: () => number; minRemainingSeconds?: number;
}) {
  const {dir, sourceDir, scope, manifestSha256, clock=Date.now, minRemainingSeconds=900}=input;
  requireRoot(dir); requireRoot(sourceDir);
  requireValue(dir!==sourceDir && revision(manifestSha256) && uint(minRemainingSeconds), 'Invalid sitemap receiver configuration');
  return serialized(dir, async()=>{
    const source=await pointer(sourceDir);
    requireValue(source.current.manifestSha256===manifestSha256,'Untrusted transferred manifest');
    const received=await readBundle(sourceDir,source.current,scope,clock());
    const enough=()=>received.validUntil-clock()>minRemainingSeconds*1000;
    requireValue(enough(),'Transferred sitemap lease too short');
    let old:Pointer|null=null;
    try { old=await pointer(dir); } catch(error) {
      if((error as NodeJS.ErrnoException).code!=='ENOENT') throw error;
    }
    requireValue(!old||source.current.sequence>old.watermark,'Transferred sitemap generation not newer');
    const directory='events-'+randomUUID();
    const folder=join(dir,directory);
    await mkdir(folder,{mode:0o750});
    await syncWrite(join(folder,'events.xml'),received.result.events);
    await syncWrite(join(folder,'manifest.json'),received.manifestBytes);
    const next={...source.current,directory};
    await readBundle(dir,next,scope,clock());
    let previous:Ref|null=null;
    for(const candidate of old?[old.current,old.previous]:[]) {
      if(!candidate) continue;
      try { await readBundle(dir,candidate,scope,clock()); previous=candidate; break; } catch { /* invalid */ }
    }
    requireValue(enough(),'Transferred sitemap lease expired before activation');
    await switchPointer(dir,{version:1,watermark:next.sequence,current:next,previous});
    return next.sequence;
  });
}
