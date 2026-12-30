import {readProtectedCurrentMediaAuthority} from './media-inventory.mts';
import {verifyCurrentCatalogMedia,type VerifiedCutMedia} from './review-catalog-media.mts';
import {readExactServedMedia} from './current-media-preflight.mts';
import {requireCommercialBindings} from '../build-spb-completed-cut.mts';

type MediaConfig={authorityPath:string;authoritySha256:string;generation:string;servingRoot:string};
const sha=/^[a-f0-9]{64}$/;
/** Build a private proposed body from a previously transport-verified cut.
 * This is NOT an approval. Only the independent, native DB authority can admit
 * this exact body (including any later physical sidecar descriptor). */
export async function prepareApprovedNativeV2Cut(dto:Record<string,unknown>,cutDigest:string,
  review:VerifiedCutMedia,config:MediaConfig,now=Date.now()){
  if(Object.hasOwn(dto,'localAdmissionV1')||Object.hasOwn(dto,'localMediaAuthorityV2'))
    throw Error('UNTRUSTED_NATIVE_ADMISSION_METADATA');
  if(!config?.authorityPath||!config.servingRoot||!sha.test(config.authoritySha256||'')||
     !sha.test(config.generation||'')||!review||review.cutDigest!==cutDigest)
    throw Error('CURRENT_MEDIA_AUTHORITY_HOLD');
  requireCommercialBindings(dto);
  const authority=await readProtectedCurrentMediaAuthority(config.authorityPath,config.authoritySha256);
  await verifyCurrentCatalogMedia(dto,cutDigest,review,authority,config.generation,now,
    (url,max)=>readExactServedMedia(config.servingRoot,url,max));
  // Preserve exact images/CTA/slots; native admission still must accept the
  // independent body digest and recompute current witness in the same txn.
  return {...dto,localAdmissionV1:'current-offers-and-media-v2',localMediaAuthorityV2:{
    generation:config.generation,authoritySha256:config.authoritySha256
  }};
}
