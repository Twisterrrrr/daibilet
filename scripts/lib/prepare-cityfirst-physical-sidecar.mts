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
/** A retry may find a generation written before pointer commit. It is reusable
 * only after exact manifest, every shard, and directory shape are verified.
 * Never replace or repair an existing content-addressed generation in place. */
function verifyExistingPhysicalProjection(dir:string,manifestBody:Buffer,files:Record<string,{size:number;sha:string}>){
  const stat=fs.lstatSync(dir);
  if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('existing physical generation is not a regular directory');
  const expected=new Set(['manifest.json',...Object.keys(files)]);
  const actual=new Set<string>();
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
    if(entry.isDirectory()&&['records','cities','places'].includes(entry.name)){
      for(const shard of fs.readdirSync(path.join(dir,entry.name),{withFileTypes:true})){
        if(!shard.isFile()||shard.isSymbolicLink())throw Error('unexpected physical shard type');
        actual.add(entry.name+'/'+shard.name);
      }
    }else{
      if(!entry.isFile()||entry.isSymbolicLink())throw Error('unexpected physical generation entry');
      actual.add(entry.name);
    }
  }
  if(actual.size!==expected.size||[...actual].some(x=>!expected.has(x)))throw Error('existing physical generation file set differs');
  const manifestPath=path.join(dir,'manifest.json');
  const manifestStat=fs.lstatSync(manifestPath);
  if(!manifestStat.isFile()||manifestStat.isSymbolicLink()||manifestStat.size!==manifestBody.length||
     !fs.readFileSync(manifestPath).equals(manifestBody))throw Error('existing physical generation manifest differs');
  for(const [rel,expectedFile] of Object.entries(files)){
    if(!/^(records|cities|places)\/[a-f0-9]{24}\.json$|^(facet-basis|home)\.json$/.test(rel))throw Error('invalid physical shard name');
    const target=path.join(dir,rel),info=fs.lstatSync(target);
    if(!info.isFile()||info.isSymbolicLink()||info.size!==expectedFile.size||
       createHash('sha256').update(fs.readFileSync(target)).digest('hex')!==expectedFile.sha)
      throw Error('existing physical generation shard differs');
  }
}
/** Cleanup is restricted to our freshly created UUID stage directly inside root. */
function discardPhysicalStage(root:string,target:string){
  if(path.dirname(path.resolve(target))!==path.resolve(root)||
     !/^review-[a-f0-9-]{36}$/.test(path.basename(target))||
     !fs.lstatSync(target).isDirectory()||
     fs.realpathSync(target)!==path.resolve(target))throw Error('physical stage cleanup path rejected');
  fs.rmSync(target,{recursive:true,force:false});
}
function commitPhysicalStage(root:string,target:string,finalDir:string,manifestBody:Buffer,files:Record<string,{size:number;sha:string}>,durable:boolean){
  try{
    // On Unix rename can replace an empty destination; explicitly inspect any
    // pre-existing target first, and check races if another writer won.
    if(fs.existsSync(finalDir)){
      verifyExistingPhysicalProjection(finalDir,manifestBody,files);
      discardPhysicalStage(root,target);
    }else{
      try{fs.renameSync(target,finalDir)}catch(error){
        if(!fs.existsSync(finalDir))throw error;
        verifyExistingPhysicalProjection(finalDir,manifestBody,files);
        discardPhysicalStage(root,target);
      }
    }
    if(durable)syncPhysicalDirectory(root);
  }catch(error){
    if(fs.existsSync(target))discardPhysicalStage(root,target);
    throw error;
  }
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
  const {manifest,manifestBody} = writePhysicalProjection(target,{builtAt:dto.builtAt,sessions,placesV1:dto.placesV1,home:prepareHomeCatalogRead(visible)},sourceSessionsSha256,visible,matchesCatalogQuery,durable);
  const manifestSha256 = createHash('sha256').update(manifestBody).digest('hex');
  commitPhysicalStage(root,target,path.join(root,manifestSha256),manifestBody,manifest.files,durable);
  return {
    ...dto,
    indexes: {
      ...dto.indexes,
      typedCityV1: serializeProjectionReferences(prepareTypedCityProjection(sessions,matchesCatalogQuery)),
      physicalCityV1: {schemaVersion:1,manifestSha256,sourceSessionsSha256,...(dto.placesV1?{sourcePlacesSha256:valueHash(dto.placesV1)}:{})},
    },
  };
}
