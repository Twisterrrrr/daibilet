import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

type MediaRole = 'event-cover' | 'place-hero';
type MediaReference = { objectId: string; role: MediaRole; url: string };
type StoredAsset = { sha256: string; mime: string; bytes: number };
type MediaApproval = MediaReference & {
  assetId: string;
  original: StoredAsset;
  delivery: StoredAsset;
  status: 'ACCEPTED';
  rights: 'ACTIVE';
  license: string;
  attribution: string;
};
/** Source-provided remote images are never local copied assets or open-license claims.
 * A separately trusted receipt must explicitly permit direct display of this exact URL. */
export type ProviderUrlApproval = MediaReference & {
  kind: 'PROVIDER_URL'; provider: 'TICKETSCLOUD'; role: 'event-cover';
  status: 'ACCEPTED'; rights: 'ACTIVE'; use: 'DIRECT_DISPLAY_ONLY';
  permissionRef: string; sourceRunId: string; sourceEventId: string; acquisitionSha256: string;
  verifiedAt: number; validUntil: number;
};
export type VerifiedCutMedia = {
  cutDigest: string;
  bindings: MediaApproval[];
  providerUrls?: ProviderUrlApproval[];
};

const formats = new Map([['image/jpeg', 'jpeg'], ['image/png', 'png'], ['image/webp', 'webp']]);
const checksums = /^[a-f0-9]{64}$/;
const maxAssetBytes = 12 * 1024 * 1024;
const maxPixels = 12_000_000;
const keyOf = ({ role, objectId }: MediaReference) => role + ':' + objectId;
const web = createRequire(new URL('../../apps/web/package.json', import.meta.url));
const maxProviderAge=48*3600_000;
export function hasCutMedia(review:VerifiedCutMedia|undefined):boolean {
  return Boolean(review && (review.bindings.length || review.providerUrls?.length));
}
function providerUrls(media:VerifiedCutMedia):ProviderUrlApproval[] {
  if (media.providerUrls===undefined) return [];
  if (!Array.isArray(media.providerUrls)) throw Error('MEDIA_PROVIDER_URL_HOLD');
  return media.providerUrls;
}
/** Strict known TC source URL syntax. No redirects, credential fields, query aliases,
 * encoded path traversal, nonstandard ports or arbitrary host suffixes. */
export function isExactTcMediaUrl(url:string):boolean {
  return typeof url==='string' && /^https:\/\/ticketscloud-prod\.storage\.yandexcloud\.net(?::443)?\/production\/image\/\d{4}-\d{2}\/[a-fA-F0-9]+\.(?:jpg|jpeg|png|webp)(?:\?versionId=[A-Za-z0-9._~-]{1,256})?$/.test(url);
}
function eventIndex(dto:Record<string,unknown>) {
  return new Map<string,{id:string;offerSourceCode?:string;groupEventIds?:string[]}>(Array.isArray(dto.sessions)?dto.sessions.map(row=>[row.id,row]):[]);
}
function assertProviderUrl(events:ReturnType<typeof eventIndex>, ref:MediaReference, approval:ProviderUrlApproval, now:number) {
  const row=events.get(ref.objectId);
  if (!approval || ref.role!=='event-cover' || approval.role!==ref.role || approval.objectId!==ref.objectId ||
      approval.url!==ref.url || approval.kind!=='PROVIDER_URL' || approval.provider!=='TICKETSCLOUD' ||
      row?.offerSourceCode!=='TICKETSCLOUD' || !(row.groupEventIds??[row.id]).includes(approval.sourceEventId) ||
      typeof approval.sourceEventId!=='string' || !approval.sourceEventId.trim() || !isExactTcMediaUrl(approval.url) ||
      approval.status!=='ACCEPTED' || approval.rights!=='ACTIVE' || approval.use!=='DIRECT_DISPLAY_ONLY' ||
      typeof approval.permissionRef!=='string' || !approval.permissionRef.trim() ||
      typeof approval.sourceRunId!=='string' || !approval.sourceRunId.trim() || !checksums.test(approval.acquisitionSha256) ||
      !Number.isSafeInteger(now) || !Number.isSafeInteger(approval.verifiedAt) || !Number.isSafeInteger(approval.validUntil) ||
      approval.verifiedAt>now || now>=approval.validUntil || approval.validUntil-approval.verifiedAt>maxProviderAge ||
      Object.hasOwn(approval,'original') || Object.hasOwn(approval,'delivery')) throw Error('MEDIA_PROVIDER_URL_HOLD');
}
/** Bind the separately reviewed provider references to the same independently
 * verified acquisition. Mere presence of a CDN hostname is not source proof. */
export function assertProviderMediaSource(review:VerifiedCutMedia|undefined, proofs:unknown, builtAt:number) {
  if(!review || !providerUrls(review).length) return;
  if(!Array.isArray(proofs) || !Number.isSafeInteger(builtAt)) throw Error('MEDIA_PROVIDER_SOURCE_HOLD');
  for(const binding of providerUrls(review)) {
    const matches=proofs.filter(p=>p && p.source==='ticketscloud' && p.runId===binding.sourceRunId &&
      p.acquisitionSha256===binding.acquisitionSha256 && p.complete===true && p.status==='SUCCESS' &&
      p.mode==='FULL' && p.rejected===0 && Number.isSafeInteger(p.sourceCount) && p.sourceCount>0 &&
      p.sourceCount===p.importedCount && Number.isSafeInteger(p.finishedAt) &&
      p.finishedAt<=builtAt && binding.verifiedAt>=p.finishedAt && binding.validUntil<=p.finishedAt+maxProviderAge);
    if(matches.length!==1)throw Error('MEDIA_PROVIDER_SOURCE_HOLD');
  }
}
function providerMap(review:VerifiedCutMedia) {
  const rows=providerUrls(review);const result=new Map(rows.map(binding=>[keyOf(binding),binding]));
  if(result.size!==rows.length)throw Error('MEDIA_PROVIDER_URL_HOLD');
  return result;
}


function references(dto: Record<string, unknown>): MediaReference[] {
  const result: MediaReference[] = [];
  if (Array.isArray(dto.sessions)) {
    for (const session of dto.sessions) {
      if (session.imageUrl) result.push({ role: 'event-cover', objectId: session.id, url: session.imageUrl });
    }
  }
  const places = dto.placesV1 as { cities?: Record<string, { cards: Array<{ row: { id: string; heroImageUrl?: string } }> }> } | undefined;
  for (const slice of Object.values(places?.cities ?? {})) {
    for (const { row } of slice.cards) {
      if (row.heroImageUrl) result.push({ role: 'place-hero', objectId: row.id, url: row.heroImageUrl });
    }
  }
  return result;
}

export async function verifyCatalogMedia(
  dto: Record<string, unknown>,
  cutDigest: string,
  review: VerifiedCutMedia | undefined,
  readAsset: (sha256: string, maxBytes: number) => Promise<Uint8Array>,
  now=Date.now(),
): Promise<void> {
  const refs = references(dto);
  if (!refs.length && review === undefined) return;
  if (!review || !checksums.test(cutDigest) || review.cutDigest !== cutDigest || !Array.isArray(review.bindings)) {
    throw new Error('MEDIA_CUT_HOLD');
  }
  const bindings = new Map(review.bindings.map(binding => [keyOf(binding), binding]));
  const liveKeys = new Set(refs.map(keyOf));
  const direct=providerMap(review), events=eventIndex(dto);
  if (bindings.size !== review.bindings.length || bindings.size+direct.size !== liveKeys.size ||
      [...direct.keys()].some(key=>bindings.has(key))) throw new Error('MEDIA_BINDING_HOLD');

  const checked = new Set<string>();
  for (const ref of refs) {
    const remote=direct.get(keyOf(ref));
    if(remote){assertProviderUrl(events,ref,remote,now);continue;}
    const binding = bindings.get(keyOf(ref));
    if (!binding || binding.url !== ref.url || !binding.assetId ||
        !/^\/images\/[A-Za-z0-9][A-Za-z0-9_./-]+\.(?:jpg|jpeg|png|webp)$/.test(binding.url) ||
        binding.url.split('/').some(part => part === '..' || part === '.')) throw new Error('MEDIA_BINDING_HOLD');
    if (binding.status !== 'ACCEPTED' || binding.rights !== 'ACTIVE' ||
        typeof binding.license !== 'string' || !binding.license.trim() ||
        typeof binding.attribution !== 'string' || !binding.attribution.trim()) throw new Error('MEDIA_RIGHTS_HOLD');

    for (const asset of [binding.original, binding.delivery]) {
      if (!asset || typeof asset.sha256 !== 'string' || !checksums.test(asset.sha256) ||
          !formats.has(asset.mime) || !Number.isSafeInteger(asset.bytes) ||
          asset.bytes < 1 || asset.bytes > maxAssetBytes) throw new Error('MEDIA_ASSET_HOLD');
      const key = [asset.sha256, asset.mime, asset.bytes].join(':');
      if (checked.has(key)) continue;
      try {
        const bytes = await readAsset(asset.sha256, asset.bytes);
        if (bytes.byteLength !== asset.bytes ||
            createHash('sha256').update(bytes).digest('hex') !== asset.sha256) throw new Error('identity');
        const sharp: typeof import('sharp') = web('sharp');
        const image = sharp(bytes, { limitInputPixels: maxPixels, failOn: 'warning' });
        const metadata = await image.metadata();
        if (metadata.format !== formats.get(asset.mime) || !metadata.width || !metadata.height ||
            (metadata.pages ?? 1) !== 1) throw new Error('format');
        await image.raw().toBuffer();
      } catch {
        throw new Error('MEDIA_ASSET_HOLD');
      }
      checked.add(key);
    }
  }
}

/** Independent MSK authority, not part of or inferred from producer transport.
 * The caller must load it via an independently trusted current-generation
 * reader; this function neither establishes that trust nor publishes/rolls back.
 */
export type CurrentCatalogMediaAuthority = {
  generation: string;
  cutDigest: string;
  observedAt: number;
  validUntil: number;
  bindings: MediaApproval[];
  providerUrls?: ProviderUrlApproval[];
};

/** Proof boundary for future integration. Requires previous verifyCatalogMedia
 * success for the reviewed input; validates current authority and the actual
 * bytes served at their URLs, not merely staged files named by digest. */
export async function verifyCurrentCatalogMedia(
  dto: Record<string, unknown>,
  cutDigest: string,
  review: VerifiedCutMedia,
  authority: CurrentCatalogMediaAuthority,
  independentlyPinnedGeneration: string,
  now: number,
  readServedAsset: (url: string, maxBytes: number) => Promise<Uint8Array>,
): Promise<void> {
  if (!authority || !checksums.test(independentlyPinnedGeneration) ||
      authority.generation !== independentlyPinnedGeneration ||
      !checksums.test(cutDigest) || authority.cutDigest !== cutDigest || review?.cutDigest !== cutDigest ||
      !Number.isSafeInteger(now) || !Number.isSafeInteger(authority.observedAt) ||
      !Number.isSafeInteger(authority.validUntil) || authority.observedAt > now || now >= authority.validUntil ||
      !Array.isArray(authority.bindings) || !Array.isArray(review.bindings)) throw new Error('CURRENT_MEDIA_AUTHORITY_HOLD');
  const refs=references(dto);
  const liveKeys=new Set(refs.map(keyOf));
  const current=new Map(authority.bindings.map(binding=>[keyOf(binding),binding]));
  const reviewed=new Map(review.bindings.map(binding=>[keyOf(binding),binding]));
  const currentDirect=providerMap(authority), reviewedDirect=providerMap(review), events=eventIndex(dto);
  if(current.size!==authority.bindings.length || reviewed.size!==review.bindings.length ||
     current.size+currentDirect.size!==liveKeys.size || reviewed.size+reviewedDirect.size!==liveKeys.size ||
     [...currentDirect.keys()].some(key=>current.has(key)) || [...reviewedDirect.keys()].some(key=>reviewed.has(key)))
    throw new Error('CURRENT_MEDIA_BINDING_HOLD');
  const sameAsset = (a: StoredAsset,b: StoredAsset) => Boolean(a && b && checksums.test(a.sha256) &&
      a.sha256===b.sha256 && a.mime===b.mime && formats.has(a.mime) && Number.isSafeInteger(a.bytes) &&
      a.bytes>0 && a.bytes<=maxAssetBytes && a.bytes===b.bytes);
  for(const ref of refs){
    const remote=currentDirect.get(keyOf(ref)), prior=reviewedDirect.get(keyOf(ref));
    if(remote||prior){
      if(!remote||!prior)throw Error('CURRENT_MEDIA_PROVIDER_URL_HOLD');
      assertProviderUrl(events,ref,remote,now);assertProviderUrl(events,ref,prior,now);
      for(const key of ['kind','provider','role','objectId','url','status','rights','use','permissionRef','sourceRunId','sourceEventId','acquisitionSha256','verifiedAt','validUntil'] as const)
        if(remote[key]!==prior[key])throw Error('CURRENT_MEDIA_PROVIDER_URL_HOLD');
      continue; // direct browser display only; never fetch or copy the remote asset.
    }
    const a=current.get(keyOf(ref)), b=reviewed.get(keyOf(ref));
    if(!a || !b || a.url!==ref.url || b.url!==ref.url || !a.assetId || a.assetId!==b.assetId ||
       a.status!=='ACCEPTED' || a.rights!=='ACTIVE' || b.status!=='ACCEPTED' || b.rights!=='ACTIVE' ||
       typeof a.license!=='string' || !a.license.trim() || a.license!==b.license ||
       typeof a.attribution!=='string' || !a.attribution.trim() || a.attribution!==b.attribution ||
       !sameAsset(a.original,b.original) || !sameAsset(a.delivery,b.delivery)) throw new Error('CURRENT_MEDIA_BINDING_HOLD');
    try {
      const served=await readServedAsset(ref.url,a.delivery.bytes);
      if(served.byteLength!==a.delivery.bytes || createHash('sha256').update(served).digest('hex')!==a.delivery.sha256)
        throw new Error('identity');
    } catch { throw new Error('CURRENT_MEDIA_SERVED_ASSET_HOLD'); }
  }
}