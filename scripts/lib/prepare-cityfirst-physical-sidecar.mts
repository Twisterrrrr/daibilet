/** Only the disposable CityFirst review path may call this helper.
 * Production admission remains unchanged until durable sidecar delivery is independently accepted. */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { writePhysicalProjection, syncPhysicalDirectory } from '../../apps/backend/src/cityfirst-physical-projection.js';
import { prepareTypedCityProjection, serializeProjectionReferences } from '../../apps/backend/src/cityfirst-typed-projection.js';
import { matchesCatalogQuery, prepareHomeCatalogRead } from '../../apps/backend/src/public-catalog.dto.js';
import { isPublicCatalogExcludedMuseumAdmission, isTemporaryHpComboListingExcluded } from '../../apps/backend/src/public-catalog-exclusions.js';
import { sessionHasCoverImage } from '../../apps/backend/src/public-catalog-grouping.js';
import { valueHash } from '../../apps/backend/src/places-list-admission.mjs';
import type { PublicSessionDto } from '../../apps/backend/src/types/public.js';

type PhysicalInput={builtAt:number;sessions:PublicSessionDto[];placesV1?:unknown;indexes?:Record<string,unknown>};
export function prepareAdmittedPhysicalSidecar(
  dto: PhysicalInput,
  root: string,
  allowWithoutCover: boolean,
) {
  if (process.env.NODE_ENV !== 'test' || !path.isAbsolute(root) || !fs.lstatSync(root).isDirectory())
    throw Error('disposable review directory and NODE_ENV=test required');
  return preparePhysicalSidecar(dto,root,allowWithoutCover,process.platform==='linux');
}

/** Approved-delivery only, called after independent cut and media verification
 * by the existing single native publisher. Root must be a dedicated trusted
 * filesystem directory, not a symlink or group/world-writable. */
export function prepareApprovedPhysicalSidecar(dto:PhysicalInput,root:string){
  const uid=process.getuid?.(),stat=path.isAbsolute(root)?fs.lstatSync(root):null;
  if(process.env.NODE_ENV!=='production'||process.env.DAIBILET_CATALOG_DELIVERY_ROLE!=='consumer'||
     process.env.DAIBILET_PG_TRANSACTIONAL_CATALOG!=='1'||process.platform!=='linux'||uid===undefined||uid===0||
     !stat?.isDirectory()||stat.uid!==uid||(stat.mode&0o022)!==0||fs.realpathSync(root)!==path.resolve(root)||!dto.placesV1)
    throw Error('approved physical delivery root rejected');
  return preparePhysicalSidecar(dto,root,true,true);
}
function preparePhysicalSidecar(dto:PhysicalInput,root:string,allowWithoutCover:boolean,durable:boolean){
  const sessions = dto.sessions.map(row => {
    const publicPageSlug = row.eventPagePublishedSlug || row.eventPageIndexableSlug;
    return row.eventPageSlug && row.eventPageSlug !== publicPageSlug
      ? { ...row, eventPageSlug: publicPageSlug ?? null } : row;
  });
  const sourceSessionsSha256 = createHash('sha256').update(JSON.stringify(sessions)).digest('hex');
  const visible = sessions.filter(r=>!isPublicCatalogExcludedMuseumAdmission(r)&&!isTemporaryHpComboListingExcluded(r)&&(allowWithoutCover||sessionHasCoverImage(r)));
  const target = path.join(root,'review-'+randomUUID());
  const {manifestBody} = writePhysicalProjection(target,{builtAt:dto.builtAt,sessions,placesV1:dto.placesV1,home:prepareHomeCatalogRead(visible)},sourceSessionsSha256,visible,matchesCatalogQuery,durable);
  const manifestSha256 = createHash('sha256').update(manifestBody).digest('hex');
  fs.renameSync(target,path.join(root,manifestSha256));
  if(durable)syncPhysicalDirectory(root);
  return {
    ...dto,
    indexes: {
      ...dto.indexes,
      typedCityV1: serializeProjectionReferences(prepareTypedCityProjection(sessions,matchesCatalogQuery)),
      physicalCityV1: {schemaVersion:1,manifestSha256,sourceSessionsSha256,...(dto.placesV1?{sourcePlacesSha256:valueHash(dto.placesV1)}:{})},
    },
  };
}
