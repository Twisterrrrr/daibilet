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
export type VerifiedCutMedia = {
  cutDigest: string;
  bindings: MediaApproval[];
};

const formats = new Map([['image/jpeg', 'jpeg'], ['image/png', 'png'], ['image/webp', 'webp']]);
const checksums = /^[a-f0-9]{64}$/;
const maxAssetBytes = 12 * 1024 * 1024;
const maxPixels = 12_000_000;
const keyOf = ({ role, objectId }: MediaReference) => role + ':' + objectId;
const web = createRequire(new URL('../../apps/web/package.json', import.meta.url));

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
): Promise<void> {
  const refs = references(dto);
  if (!refs.length && review === undefined) return;
  if (!review || !checksums.test(cutDigest) || review.cutDigest !== cutDigest || !Array.isArray(review.bindings)) {
    throw new Error('MEDIA_CUT_HOLD');
  }
  const bindings = new Map(review.bindings.map(binding => [keyOf(binding), binding]));
  const liveKeys = new Set(refs.map(keyOf));
  if (bindings.size !== review.bindings.length || bindings.size !== liveKeys.size) throw new Error('MEDIA_BINDING_HOLD');

  const checked = new Set<string>();
  for (const ref of refs) {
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
  if(current.size!==authority.bindings.length || reviewed.size!==review.bindings.length ||
     current.size!==liveKeys.size || reviewed.size!==liveKeys.size) throw new Error('CURRENT_MEDIA_BINDING_HOLD');
  const sameAsset = (a: StoredAsset,b: StoredAsset) => Boolean(a && b && checksums.test(a.sha256) &&
      a.sha256===b.sha256 && a.mime===b.mime && formats.has(a.mime) && Number.isSafeInteger(a.bytes) &&
      a.bytes>0 && a.bytes<=maxAssetBytes && a.bytes===b.bytes);
  for(const ref of refs){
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