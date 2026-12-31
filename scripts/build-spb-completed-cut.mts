import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, mkdir, rename, symlink, unlink, lstat, readlink, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareCombinedPublicCut, type VerifiedPublicCut } from './lib/prepare-combined-public-cut.mts';
import { assertProviderMediaSource, verifyCatalogMedia } from './lib/review-catalog-media.mts';
import { resolveCutMediaProof, MEDIA_INVENTORY_FILE, MAX_MEDIA_INVENTORY, type CutMediaProof } from './lib/media-delivery-proof.mts';
import { parseDeliveryPlacesScope } from '../apps/backend/src/places-list-admission.mjs';
import {parseCatalogSourceScope, requireCatalogSourceScope, catalogScopeSources, assertCatalogScopeDto, type CatalogSourceScope} from './lib/catalog-source-scope.mts';

const MAX_MANIFEST = 256 * 1024, MAX_DTO = 64 * 1024 * 1024, MAX_TOTAL = 250 * 1024 * 1024;
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const isSha = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const req = (condition: unknown, code: string) => { if (!condition) throw new Error(code); };
const int = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);
const equalKeys = (a: string[], b: string[]) => a.length === b.length && [...a].sort().every((value, i) => value === [...b].sort()[i]);

type SourceProof = { source: 'ticketscloud' | 'teplohod', runId: string, mode: 'FULL', status: 'SUCCESS',
  startedAt: number, finishedAt: number, acquisitionSha256: string, complete: true, rejected: 0,
  sourceCount: number, importedCount: number };
export type CompletedCutProof = VerifiedPublicCut & { media: CutMediaProof; sourceProofs: SourceProof[]; sourceScope?: CatalogSourceScope };

/** Independent acquisition/capture receipt required. A local DB SUCCESS alone is insufficient. */
export function validateSourceProofs(proof: CompletedCutProof, scope: string, now: number, maxAgeMs: number, sourceScope:CatalogSourceScope='ALL') {
  requireCatalogSourceScope(sourceScope,proof.sourceScope);
  const sources=catalogScopeSources(sourceScope);
  req(int(maxAgeMs) && maxAgeMs > 0 && maxAgeMs <= 48 * 3600_000, 'SOURCE_FRESHNESS_POLICY');
  req(int(proof.builtAt) && proof.builtAt <= now && Array.isArray(proof.sourceProofs) && proof.sourceProofs.length === sources.length,
    'SOURCE_PROOFS_REQUIRED');
  req(equalKeys(proof.sourceProofs.map(p => p.source), [...sources]) &&
    new Set(proof.sourceProofs.map(p => p.runId)).size === sources.length, 'SOURCE_SCOPE');
  for (const p of proof.sourceProofs) {
    req(p.mode === 'FULL' && p.status === 'SUCCESS' && p.complete === true && p.rejected === 0 &&
      typeof p.runId === 'string' && p.runId.trim() !== '' && isSha(p.acquisitionSha256) &&
      int(p.startedAt) && p.startedAt > 0 && int(p.finishedAt) && p.startedAt <= p.finishedAt && p.finishedAt <= proof.builtAt &&
      now - p.finishedAt <= maxAgeMs && int(p.sourceCount) && p.sourceCount > 0 &&
      p.importedCount === p.sourceCount, 'SOURCE_INCOMPLETE_OR_STALE');
  }
  req(equalKeys(Object.keys(proof.placesCounts ?? {}), [...parseDeliveryPlacesScope(scope)]), 'PLACES_EXPECTED_CITY_SCOPE');
  req(proof.cutDigest === proof.eventsNativeSha256 && proof.media?.cutDigest === proof.cutDigest, 'CUT_MISMATCH');
}

/** Structural producer gate from the verified P0.4 commercial identity contract.
 * Independent receipt binds the exact native bytes; MSK still reconciles offers
 * against its current authoritative commercial source. No offers synthesized. */
export function requireCommercialBindings(dto: Record<string, unknown>) {
  req(Array.isArray(dto.sessions), 'COMMERCIAL_SCOPE_HOLD');
  const ids = new Set<string>();
  for (const item of dto.sessions as Array<{id:string;groupEventIds?:string[]}>) {
    req(item && typeof item.id === 'string' && !!item.id.trim(), 'COMMERCIAL_SCOPE_HOLD');
    const members = item.groupEventIds === undefined ? [item.id] : item.groupEventIds;
    req(Array.isArray(members) && members.includes(item.id), 'COMMERCIAL_GROUP_REPRESENTATIVE_HOLD');
    for (const member of members) {
      req(typeof member === 'string' && !!member.trim() && !ids.has(member), 'COMMERCIAL_GROUP_MEMBERSHIP_HOLD');
      ids.add(member);
    }
  }
  const seen = new Set<string>();
  const records = dto.commercialOffers;
  req(Array.isArray(records) && records.length === ids.size && records.every(record => {
    if (!record || typeof record.eventId !== 'string' || !ids.has(record.eventId) || seen.has(record.eventId)) return false;
    seen.add(record.eventId);
    return record.offerId === null ? record.sha256 === null : typeof record.offerId === 'string' && !!record.offerId && isSha(record.sha256);
  }), 'COMMERCIAL_IDENTITY_HOLD');
}

async function readBounded(file: string, max: number): Promise<Buffer> {
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    req(info.isFile() && info.size > 0 && info.size <= max, 'CUT_INPUT_SIZE');
    const buffer = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      req(bytesRead > 0, 'CUT_INPUT_CHANGED'); offset += bytesRead;
    }
    const after = await handle.stat();
    req(after.size === info.size && after.mtimeMs === info.mtimeMs, 'CUT_INPUT_CHANGED');
    return buffer;
  } finally { await handle.close(); }
}
async function writeExclusive(file: string, bytes: Uint8Array) {
  const handle = await open(file, 'wx', 0o400);
  try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
}
async function syncDir(dir: string) {
  if (process.platform === 'win32') return;
  const handle = await open(dir, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
  try { await handle.sync(); } finally { await handle.close(); }
}

/** Assemble an immutable producer artifact, never a runtime generation. No DB/network calls. */
export async function buildCompletedCut({ input, output, approval, scope, maxAgeMs, publishCurrent = true, sourceScope='ALL' }: {
  input: string, output: string, approval: string, scope: string, maxAgeMs: number, publishCurrent?: boolean, sourceScope?: CatalogSourceScope,
}) {
  const proofBytes = await readBounded(approval, MAX_MANIFEST);
  const proof = JSON.parse(proofBytes.toString('utf8')) as CompletedCutProof;
  validateSourceProofs(proof, scope, Date.now(), maxAgeMs,sourceScope);
  const native = await readBounded(path.join(input, 'native.json'), MAX_DTO);
  const places = await readBounded(path.join(input, 'places.json'), MAX_DTO);
  // Reuse exact existing consumer contract only for producer validation, not publication.
  const { dto } = prepareCombinedPublicCut(native, places, proof);
  requireCommercialBindings(dto);
  assertCatalogScopeDto(dto,sourceScope);
  const asset = (digest: string, max: number) => {
    req(isSha(digest), 'MEDIA_DIGEST');
    return readBounded(path.join(input, 'media', digest), max);
  };
  const {review, inventoryBytes} = await resolveCutMediaProof(proof.media, proof.cutDigest,
    limit => readBounded(path.join(input, MEDIA_INVENTORY_FILE), limit));
  assertProviderMediaSource(review,proof.sourceProofs,proof.builtAt);
  await verifyCatalogMedia(dto, proof.cutDigest, review, asset);
  const token = sha(proofBytes);
  const cutName = `cut-${token}`;
  const finalDir = path.join(output, cutName);
  await mkdir(output, { recursive: true, mode: 0o700 });
  const building = path.join(output, `.building-${randomUUID()}`);
  await mkdir(building, { mode: 0o700 });
  const tempPointer = path.join(output, `.current-${randomUUID()}`);
  try {
    const media = path.join(building, 'media');
    await mkdir(media, { mode: 0o700 });
    await writeExclusive(path.join(building, 'native.json'), native);
    await writeExclusive(path.join(building, 'places.json'), places);
    let total = native.length + places.length + proofBytes.length + (inventoryBytes?.byteLength ?? 0);
    req(total <= MAX_TOTAL, 'CUT_TOTAL_SIZE');
    if (inventoryBytes) await writeExclusive(path.join(building, MEDIA_INVENTORY_FILE), inventoryBytes);
    const seen = new Set<string>();
    for (const binding of review.bindings) for (const item of [binding.original, binding.delivery]) {
      if (seen.has(item.sha256)) continue;
      const bytes = await asset(item.sha256, item.bytes);
      req(bytes.length === item.bytes && sha(bytes) === item.sha256, 'MEDIA_CHANGED_DURING_CAPTURE');
      total += bytes.length; req(total <= MAX_TOTAL, 'CUT_TOTAL_SIZE');
      await writeExclusive(path.join(media, item.sha256), bytes); seen.add(item.sha256);
    }
    await writeExclusive(path.join(building, 'manifest.json'), proofBytes);
    await syncDir(media); await syncDir(building);
    validateSourceProofs(proof, scope, Date.now(), maxAgeMs,sourceScope);
    req(Date.now() < proof.expiresAt, 'CUT_EXPIRED');
    try { await rename(building, finalDir); }
    catch (e: unknown) {
      // Idempotence is based on all exact bytes, not a matching directory name.
      if (!(await lstat(finalDir).catch(() => null))?.isDirectory()) throw e;
      req((await readBounded(path.join(finalDir, 'manifest.json'), MAX_MANIFEST)).equals(proofBytes) &&
        sha(await readBounded(path.join(finalDir, 'native.json'), MAX_DTO)) === proof.eventsNativeSha256 &&
        sha(await readBounded(path.join(finalDir, 'places.json'), MAX_DTO)) === proof.placesExtensionSha256, 'EXISTING_CUT_MISMATCH');
      if (inventoryBytes) req((await readBounded(path.join(finalDir, MEDIA_INVENTORY_FILE), MAX_MEDIA_INVENTORY)).equals(inventoryBytes), 'EXISTING_CUT_MEDIA_MISMATCH');
      for (const binding of review.bindings) for (const item of [binding.original, binding.delivery]) {
        const bytes = await readBounded(path.join(finalDir, 'media', item.sha256), item.bytes);
        req(bytes.length === item.bytes && sha(bytes) === item.sha256, 'EXISTING_CUT_MEDIA_MISMATCH');
      }
    }
    await syncDir(output);
    if (publishCurrent) {
      // Producer-only pointer. Never replace a runtime publisher or a regular directory.
      const current = path.join(output, 'current');
      const currentInfo = await lstat(current).catch(e => e.code === 'ENOENT' ? null : Promise.reject(e));
      req(!currentInfo || currentInfo.isSymbolicLink(), 'CURRENT_NOT_ARTIFACT_POINTER');
      if (currentInfo) {
        const previousName = await readlink(current);
        req(/^cut-[a-f0-9]{64}$/.test(previousName), 'CURRENT_INVALID');
        const previous = JSON.parse((await readBounded(path.join(output, previousName, 'manifest.json'), MAX_MANIFEST)).toString('utf8'));
        req(previousName === cutName || previous.builtAt < proof.builtAt, 'CURRENT_CUT_NOT_NEWER');
      }
      req(Date.now() < proof.expiresAt, 'CUT_EXPIRED');
      await symlink(cutName, tempPointer, 'dir');
      await rename(tempPointer, current); await syncDir(output);
    }
    return { cutId: proof.cutId, cutDigest: proof.cutDigest, events: proof.eventsCount, cities: Object.keys(proof.placesCounts).length, directory: finalDir };
  } finally {
    await unlink(tempPointer).catch(e => { if (e.code !== 'ENOENT') throw e; });
    await rm(building, { recursive: true, force: true });
  }
}

/** The operational CLI only trusts an independently written, protected receipt.
 * The testable assembly function receives already authorized inputs from its caller. */
async function requireProtectedApproval(file: string) {
  req(process.platform !== 'win32' && process.getuid?.() !== 0 && path.isAbsolute(file), 'PROTECTED_APPROVAL_REQUIRED');
  let current = file;
  while (true) {
    const info = await lstat(current);
    req(info.uid === 0 && (info.mode & 0o022) === 0 && !info.isSymbolicLink() &&
      (current === file ? info.isFile() : info.isDirectory()), 'PROTECTED_APPROVAL_REQUIRED');
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    req(process.env.DAIBILET_CATALOG_DELIVERY_ROLE === 'producer' && process.env.DAIBILET_PG_TRANSACTIONAL_CATALOG !== '1', 'PRODUCER_REQUIRED');
    const args = Object.fromEntries(process.argv.slice(2).map(arg => { const i = arg.indexOf('='); req(i > 0, 'ARGUMENT'); return [arg.slice(0,i),arg.slice(i+1)]; }));
    req(args['--input'] && args['--output'] && args['--approval'], 'INPUT_OUTPUT_APPROVAL_REQUIRED');
    await requireProtectedApproval(args['--approval']);
    console.log(JSON.stringify({ ok: true, ...(await buildCompletedCut({input: args['--input'], output: args['--output'], approval: args['--approval'],
      scope: process.env.DAIBILET_DELIVERY_PLACES_SCOPE || '', maxAgeMs: Number(process.env.DAIBILET_COMPLETED_CUT_MAX_SOURCE_AGE_MS), sourceScope:parseCatalogSourceScope(process.env.DAIBILET_CATALOG_SOURCE_SCOPE) })) }));
  } catch (error) { console.error(JSON.stringify({ ok: false, code: error instanceof Error ? error.message : 'CUT_FAILED' })); process.exitCode = 1; }
}
