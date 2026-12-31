/** SPB capture-only entrypoint. Produces Events V3 and Places R4 from one DB
 * RepeatableRead + READ ONLY transaction. Never approves, delivers or publishes. */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, rename, lstat, rm, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createRequire } from 'node:module';
import { parseDeliveryPlacesScope } from '../apps/backend/src/places-list-admission.mjs';
import {projectTcDirectMedia,readTcOriginalMedia,type TcMediaProjectionProof} from './lib/project-tc-direct-media.mts';
import { prepareObservedPlacesR4, type PlacesObservation } from './lib/prepare-places-r4.mts';
import {parseCatalogSourceScope, requireCatalogSourceScope, catalogScopeSources, assertCatalogScopeDto, type CatalogSourceScope} from './lib/catalog-source-scope.mts';

import {qaProducerCapture,QA_LEASE_MS,QA_LEASE_POLICY,QA_PRODUCER_DB} from './lib/catalog-qa-lease.mts';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const backendRequire=createRequire(new URL('../apps/backend/package.json',import.meta.url));
const sha=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const text=(x:unknown)=>Buffer.from(JSON.stringify(x));
function need(ok:unknown,code:string):asserts ok{if(!ok)throw new Error(code)}
type Witness={snapshot:string;builtAt:bigint;readOnly:string;isolation:string};
type SourceRun={id:string;sourceId:string;status:string;mode:string;startedAt:Date;finishedAt:Date|null;stats:{acquisition?:{mode?:string;acquisitionSha256?:string;sourceCount?:number};importedEvents?:number;partial?:boolean;rejectedCount?:number}};
type ExpectedSource= {source:'ticketscloud'|'teplohod';runId:string;acquisitionSha256:string;sourceCount:number;importedCount:number;complete:true;status:'SUCCESS';mode:'FULL';startedAt:number;finishedAt:number;rejected:0};
const sourceIds={ticketscloud:'src_ticketscloud',teplohod:'src_teplohod'} as const;
const sourceModes={ticketscloud:'FULL_STREAM_OBSERVED',teplohod:'LIVE_ARRAY_OBSERVED'} as const;
/** Explicit operator-reviewed source proofs are matched to the latest catalog runs
 * visible to this transaction. DB observation does not establish completeness. */
export function assertSourceCut(runs:SourceRun[], expected:ExpectedSource[], builtAt:number, maxAgeMs:number, sourceScope:CatalogSourceScope='ALL'){
  const sources=catalogScopeSources(sourceScope);
  need(expected.length===sources.length && new Set(expected.map(x=>x.source)).size===sources.length && Number.isSafeInteger(maxAgeMs)&&maxAgeMs>0&&maxAgeMs<=48*3600000,'SOURCE_CUT_PROOF_REQUIRED');
  for(const source of sources){
    const approved=expected.find(p=>p.source===source), run=runs.find(p=>p.sourceId===sourceIds[source]);
    need(approved&&run&&run.id===approved.runId&&run.status==='SUCCESS'&&approved.mode==='FULL'&&approved.complete===true&&approved.status==='SUCCESS'&&approved.rejected===0,'SOURCE_CUT_RUN_MISMATCH');
    need(run.stats?.acquisition?.mode===sourceModes[source]&&/^[a-f0-9]{64}$/.test(approved.acquisitionSha256)&&run.stats.acquisition.acquisitionSha256===approved.acquisitionSha256&&
      Number.isSafeInteger(approved.sourceCount)&&approved.sourceCount>0&&run.stats.acquisition.sourceCount===approved.sourceCount&&approved.importedCount===approved.sourceCount&&run.stats.importedEvents===approved.importedCount&&
      run.stats.partial!==true&&(run.stats.rejectedCount??0)===0&&Number.isSafeInteger(approved.finishedAt)&&Number.isSafeInteger(approved.startedAt)&&approved.startedAt===run.startedAt.getTime()&&approved.finishedAt===run.finishedAt?.getTime()&&
      approved.startedAt<=approved.finishedAt&&approved.finishedAt<=builtAt&&builtAt-approved.finishedAt<=maxAgeMs,'SOURCE_CUT_ACQUISITION_MISMATCH');
  }
}
const witnessSql=`select txid_current_snapshot()::text as snapshot, floor(extract(epoch from transaction_timestamp())*1000)::bigint as "builtAt", current_setting('transaction_read_only') as "readOnly", current_setting('transaction_isolation') as isolation`;
async function runCapture(scope:string, expected:ExpectedSource[]|null, maxAgeMs:number, testObservation:boolean, quarantineIdentityConflicts:boolean,sourceScope:CatalogSourceScope,mediaSource?:Awaited<ReturnType<typeof readTcOriginalMedia>>,commercialHold?:CommercialHoldProof,qaLease=false){
  const { prisma, disconnectPrisma }=await import(pathToFileURL(backendRequire.resolve('@daibilet/db')).href) as typeof import('../packages/db/src/client.ts');
  const {captureNativeEventsFromTransaction}=await import('../apps/backend/src/public-catalog.dto.ts');
  const {capturePublicPlacesFromTransaction}=await import('../apps/backend/src/public-venue-read.js');
  try {
    return await prisma.$transaction(async tx=>{
      await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
      const before=(await tx.$queryRawUnsafe<Witness[]>(witnessSql))[0];
      need(before&&before.readOnly==='on'&&before.isolation==='repeatable read','SAME_SNAPSHOT_REQUIRED');
      if(qaLease){const db=(await tx.$queryRawUnsafe<{name:string}[]>('select current_database() as name'))[0];need(db?.name===QA_PRODUCER_DB,'ISOLATED_QA_DB_REQUIRED');}
      const builtAt=Number(before.builtAt);need(Number.isSafeInteger(builtAt)&&builtAt>0,'SAME_SNAPSHOT_CLOCK');
      const runs=await tx.$queryRawUnsafe<SourceRun[]>(`select distinct on ("sourceId") id, "sourceId", status::text as status,mode,"startedAt","finishedAt", stats from "SourceSyncRun" where "sourceId" in ('src_ticketscloud','src_teplohod') and mode not ilike '%order%' order by "sourceId", "startedAt" desc, id desc`);
      if(!testObservation){need(expected,'SOURCE_PROOFS_REQUIRED');assertSourceCut(runs,expected,builtAt,maxAgeMs,sourceScope);}
      const rawNative=await captureNativeEventsFromTransaction(tx,builtAt,sourceScope==='TC_ONLY',commercialHold?.excludedEventIds??[]);
      const native=qaLease?{...rawNative,expiresAt:builtAt+QA_LEASE_MS,qaLeasePolicy:QA_LEASE_POLICY}:rawNative;
      need(native.expiresAt<=native.staleUntil,'ISOLATED_QA_STALE_BOUND');
      assertCatalogScopeDto(native,sourceScope);
      const observed=await capturePublicPlacesFromTransaction(tx,native.sessions,parseDeliveryPlacesScope(scope),builtAt,{quarantineIdentityConflicts}) as PlacesObservation;
      const projectedMedia=mediaSource?projectTcDirectMedia(native.sessions,observed,mediaSource):undefined;
      if(projectedMedia)native.sessionsBytes=Buffer.byteLength(JSON.stringify(native.sessions),'utf8');
      const after=(await tx.$queryRawUnsafe<Witness[]>(witnessSql))[0];
      need(after&&after.snapshot===before.snapshot&&after.builtAt===before.builtAt&&after.readOnly===before.readOnly&&after.isolation===before.isolation,'SAME_SNAPSHOT_DRIFT');
      const snapshotIdentity=sha(text({snapshot:before.snapshot,builtAt}));
      const cutId=`spb-observed-${snapshotIdentity}`;
      const prepared=prepareObservedPlacesR4(observed,{builtAt,cutId,snapshotIdentity});
      need(Date.now()<native.expiresAt,'CAPTURE_EXPIRED');
      return {native,places:prepared.places,projectedMedia,evidence:{cutId,builtAt,snapshotIdentity,transaction:{snapshotBefore:before.snapshot,snapshotAfter:after.snapshot,builtAtBefore:builtAt,builtAtAfter:Number(after.builtAt),readOnly:before.readOnly,isolation:before.isolation},
        sourceRuns:runs.map(r=>({id:r.id,sourceId:r.sourceId,status:r.status,mode:r.mode,startedAt:r.startedAt,finishedAt:r.finishedAt,acquisitionSha256:r.stats?.acquisition?.acquisitionSha256??null})),
        ...prepared.evidence, ...(projectedMedia?{mediaProjection:projectedMedia.evidence}:{}), ...(commercialHold?{commercialHold}:{}), sourceScope, ...(qaLease?{qaLeasePolicy:QA_LEASE_POLICY}:{}), status:testObservation?'SYNTHETIC_OR_TEST_OBSERVATION_ONLY':'CAPTURE_ONLY_REQUIRES_INDEPENDENT_APPROVAL'}};
    },{isolationLevel:'RepeatableRead',maxWait:5000,timeout:150000});
  }finally{await disconnectPrisma();}
}
async function write(file:string,bytes:Buffer){const h=await open(file,'wx',0o400);try{await h.writeFile(bytes);await h.sync()}finally{await h.close()}}
async function syncDir(dir:string){if(process.platform==='win32')return;const h=await open(dir,'r');try{await h.sync()}finally{await h.close()}}
const sourcePaths=['apps/backend/src/public-catalog.dto.ts','apps/backend/src/public-catalog.mapper.ts','apps/backend/src/catalog-availability.ts','apps/backend/src/catalog-offer-identity.ts','apps/backend/src/public-catalog-grouping.ts','apps/backend/src/public-venue-read.js','apps/backend/src/public-venue-lean.ts','apps/backend/src/places-list-admission.mjs','apps/backend/src/legacy-facet-helpers.mjs','scripts/lib/prepare-places-r4.mts','scripts/capture-spb-same-snapshot.mts','scripts/lib/catalog-source-scope.mts','scripts/lib/project-tc-direct-media.mts','scripts/lib/review-catalog-media.mts','scripts/lib/catalog-qa-lease.mts'];
async function sourceDigests(){return Object.fromEntries(await Promise.all(sourcePaths.map(async p=>[p,sha(await readFile(path.join(root,p)))] as const)));}
/** Exact references from the captured DTOs; rights and bytes are not asserted. */
export function captureMediaReferences(sessions:readonly {id:string;imageUrl?:string|null}[], places:{cities:Record<string,{cards:{row:{id:string;heroImageUrl?:unknown}}[]}>}){
 const refs=new Map<string,{role:'event-cover'|'place-hero';objectId:string;url:string}>();
 function add(role:'event-cover'|'place-hero',objectId:string,url:unknown){
  if(!url)return;need(typeof objectId==='string'&&objectId.length>0&&typeof url==='string'&&url.length>0,'MEDIA_REFERENCE_INVALID');
  const key=`${role}:${objectId}`,existing=refs.get(key);need(!existing||existing.url===url,'MEDIA_REFERENCE_CONFLICT');refs.set(key,{role,objectId,url});
 }
 for(const row of sessions)add('event-cover',row.id,row.imageUrl);
 for(const slice of Object.values(places.cities))for(const {row} of slice.cards)add('place-hero',row.id,row.heroImageUrl);
 return [...refs.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,ref])=>ref);
}

async function safeOutput(output:string,data:Awaited<ReturnType<typeof runCapture>>,sourceSha:Record<string,string>){
  const parent=path.dirname(output);await mkdir(parent,{recursive:true,mode:0o700});
  need(!(await lstat(output).catch(e=>e.code==='ENOENT'?null:Promise.reject(e))),'CAPTURE_OUTPUT_EXISTS');
  const tmp=path.join(parent,`.capturing-${randomUUID()}`);await mkdir(tmp,{mode:0o700});
  try{
    const native=text(data.native),places=text(data.places);
    const references=captureMediaReferences(data.native.sessions,data.places);
    const mediaReferences=text({status:'OBSERVED_REFERENCES_ONLY',cutDigest:sha(native),references,...(data.projectedMedia?{providerCandidates:data.projectedMedia.providerCandidates}: {})});
    need(native.length>0&&native.length<=64*1024**2&&places.length>0&&places.length<=64*1024**2,'CAPTURE_SIZE');
    need(mediaReferences.length<=64*1024**2,'MEDIA_REFERENCE_SIZE');

    const receipt={...data.evidence,eventsNativeSha256:sha(native),placesExtensionSha256:sha(places),eventsCount:data.native.sessions.length,mediaReferencesSha256:sha(mediaReferences),mediaReferencesCount:references.length,placesCounts:Object.fromEntries(Object.entries(data.places.cities).map(([city,slice])=>[city,slice.total])),sourceSha,node:process.version,icu:process.versions.icu};
    await write(path.join(tmp,'native.json'),native);await write(path.join(tmp,'places.json'),places);await write(path.join(tmp,'media-references.json'),mediaReferences);await write(path.join(tmp,'observation.json'),text(receipt));await syncDir(tmp);await rename(tmp,output);await syncDir(parent);return receipt;
  }finally{await rm(tmp,{force:true,recursive:true})}
}
type CommercialHoldProof={policy:'MSK_VERIFIED_MISMATCH_IDS';observedAt:number;evidenceSha256:string;excludedEventIds:string[]};
type CaptureSourceProof={sourceProofs:ExpectedSource[];placesIdentityPolicy?:unknown;sourceScope?:unknown;mediaProjection?:TcMediaProjectionProof;commercialHold?:CommercialHoldProof;qaLeasePolicy?:unknown};
export function assertCommercialHold(enabled:boolean,proof:CaptureSourceProof|null,sourceScope:CatalogSourceScope,now:number):CommercialHoldProof|undefined{
 if(!enabled)return;
 const hold=proof?.commercialHold;
 need(sourceScope==='TC_ONLY'&&hold?.policy==='MSK_VERIFIED_MISMATCH_IDS'&&Number.isSafeInteger(hold.observedAt)&&hold.observedAt<=now&&now-hold.observedAt<=2*3600000&&
   /^[a-f0-9]{64}$/.test(hold.evidenceSha256)&&Array.isArray(hold.excludedEventIds)&&hold.excludedEventIds.length>0&&hold.excludedEventIds.length<=1000&&
   new Set(hold.excludedEventIds).size===hold.excludedEventIds.length&&hold.excludedEventIds.every(id=>/^evt_[A-Za-z0-9_]{1,80}$/.test(id)), 'COMMERCIAL_HOLD_PROTECTED_POLICY_REQUIRED');
 return hold;
}
export function assertQuarantinePolicy(enabled:boolean,testObservation:boolean,proof:CaptureSourceProof|null){
  need(!enabled||testObservation||proof?.placesIdentityPolicy==='EXCLUDE_ALL_COLLIDING_PLACES','QUARANTINE_PROTECTED_POLICY_REQUIRED');
}
async function readExpectedProof(file:string){
  need(process.platform!=='win32'&&process.getuid?.()!==0&&path.isAbsolute(file),'PROTECTED_SOURCE_PROOF_REQUIRED');
  for(let current=file;;current=path.dirname(current)){const info=await lstat(current);need(info.uid===0&&(info.mode&0o022)===0&&!info.isSymbolicLink()&&(current===file?info.isFile():info.isDirectory()),'PROTECTED_SOURCE_PROOF_REQUIRED');if(path.dirname(current)===current)break;}
  const handle=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try {
    const info=await handle.stat();need(info.isFile()&&info.uid===0&&(info.mode&0o022)===0&&info.size>0&&info.size<=128*1024,'SOURCE_PROOF_SIZE');
    const proof=Buffer.alloc(info.size);let offset=0;
    while(offset<proof.length){const {bytesRead}=await handle.read(proof,offset,proof.length-offset,offset);need(bytesRead>0,'SOURCE_PROOF_CHANGED');offset+=bytesRead;}
    const after=await handle.stat();need(after.size===info.size&&after.mtimeMs===info.mtimeMs,'SOURCE_PROOF_CHANGED');
    const parsed=JSON.parse(proof.toString());need(Array.isArray(parsed.sourceProofs),'SOURCE_PROOFS_REQUIRED');return {sourceProofs:parsed.sourceProofs as ExpectedSource[],placesIdentityPolicy:parsed.placesIdentityPolicy,sourceScope:parsed.sourceScope,mediaProjection:parsed.mediaProjection,commercialHold:parsed.commercialHold,qaLeasePolicy:parsed.qaLeasePolicy};
  }finally{await handle.close()}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const args=Object.fromEntries(process.argv.slice(2).map(arg=>{const i=arg.indexOf('=');need(i>0,'ARGUMENT');return[arg.slice(0,i),arg.slice(i+1)]}));
    const testObservation=args['--test-observation']==='1';
    const quarantineIdentityConflicts=args['--quarantine-identity-conflicts']==='1';
    need(args['--output']&&args['--scope']&&process.env.DAIBILET_CATALOG_DELIVERY_ROLE==='producer'&&process.env.DAIBILET_PG_TRANSACTIONAL_CATALOG!=='1','PRODUCER_CAPTURE_REQUIRED');
    need(!testObservation||process.env.NODE_ENV==='test','TEST_OBSERVATION_REQUIRES_TEST_ENV');
    const proof=testObservation?null:await readExpectedProof(args['--source-proof']||'');
    const sourceScope=parseCatalogSourceScope(process.env.DAIBILET_CATALOG_SOURCE_SCOPE);
    if(!testObservation)requireCatalogSourceScope(sourceScope,proof?.sourceScope);
    assertQuarantinePolicy(quarantineIdentityConflicts,testObservation,proof);
    const expected=proof?.sourceProofs??null;
    if(testObservation){const db=new URL(process.env.DATABASE_URL||'');need(db.hostname==='127.0.0.1'&&db.pathname==='/dot_spb_msk_lab','TEST_OBSERVATION_DISPOSABLE_ONLY');}
    const sourceSha=await sourceDigests();
    const mediaRequested=args['--media-projection']==='TC_DIRECT_EVENTS_ONLY';
    need(!args['--media-projection']||mediaRequested,'MEDIA_PROJECTION_POLICY_REQUIRED');
    need(!mediaRequested||(!testObservation&&sourceScope==='TC_ONLY'&&proof?.mediaProjection?.policy==='TC_DIRECT_EVENTS_ONLY'&&expected?.length===1),'MEDIA_PROJECTION_PROTECTED_POLICY_REQUIRED');
    const mediaSource=mediaRequested?await readTcOriginalMedia(proof!.mediaProjection!,expected![0]!):undefined;
    const holdRequested=args['--commercial-hold']==='MSK_VERIFIED_MISMATCH_IDS';
    need(!args['--commercial-hold']||holdRequested,'COMMERCIAL_HOLD_POLICY_REQUIRED');
    const commercialHold=assertCommercialHold(holdRequested,proof,sourceScope,Date.now());
    const qaLease=qaProducerCapture(proof?.qaLeasePolicy,process.env);need(!qaLease||!testObservation,'ISOLATED_QA_CAPTURE_ONLY');
    const data=await runCapture(args['--scope'],expected,Number(process.env.DAIBILET_COMPLETED_CUT_MAX_SOURCE_AGE_MS),testObservation,quarantineIdentityConflicts,sourceScope,mediaSource,commercialHold,qaLease);
    need(JSON.stringify(sourceSha)===JSON.stringify(await sourceDigests()),'CAPTURE_SOURCE_CHANGED');
    const receipt=await safeOutput(path.resolve(args['--output']),data,sourceSha);console.log(JSON.stringify({ok:true,cutId:receipt.cutId,status:receipt.status,events:receipt.eventsCount,placesCounts:receipt.placesCounts,mediaReferences:receipt.mediaReferencesCount,transaction:receipt.transaction}));
  }catch(error){const code=error instanceof Error&&/^[A-Z][A-Z0-9_]{2,80}$/.test(error.message)?error.message:'CAPTURE_FAILED';console.error(JSON.stringify({ok:false,code}));process.exitCode=1;}
}
