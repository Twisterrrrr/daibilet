/** Compact after-sync editorial diff. No DB writes or source text; only versioned native identities/hashes.
 * The adapter must supply source hashes from the existing editorial source-hash contract.
 */
export interface RewriteIdentity {
 eventPageId:string; groupKey:string; sourceEventIds:readonly string[];
 sourceHash:string|null;sourceHashVersion:number;
 rewriteSourceHash?:string|null;rewriteSourceHashVersion?:number|null;
 sourceHashStatus?:string; rewriteStatus?:string; publicationState?:'DRAFT'|'READY'|'PUBLISHED'|'HIDDEN';
 active:boolean; // from a confirmed complete provider sync, not a failed or partial fetch
}
export type RewriteDiffState='MISSING'|'STALE'|'CURRENT'|'READY_TO_PUBLISH'|'HOLD_IDENTITY'|'HOLD_SOURCE'|'HOLD_LEGACY'|'EXPIRED';
export interface RewriteDiffRow {eventPageId:string;groupKey:string;sourceEventIds:readonly string[];sourceHash:string|null;sourceHashVersion:number;state:RewriteDiffState}
const sha=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{64}$/i.test(x);
const sorted=(a:readonly string[])=>[...new Set(a)].sort();
const sameIds=(a:readonly string[],b:readonly string[])=>JSON.stringify(sorted(a))===JSON.stringify(sorted(b));
const stable=(r:RewriteIdentity)=>Boolean(r.eventPageId&&r.groupKey&&r.sourceEventIds.length&&r.sourceEventIds.length===new Set(r.sourceEventIds).size);
export function buildRewriteDiff(current:readonly RewriteIdentity[],previous:readonly RewriteIdentity[],completeSync:boolean){
 if(!completeSync)throw Error('incomplete sync cannot determine missing or expired events');
 const prior=new Map<string,RewriteIdentity>(),seen=new Set<string>(),group=new Map<string,string>();
 for(const p of previous){if(prior.has(p.eventPageId))throw Error('duplicate previous EventPage');prior.set(p.eventPageId,p)}
 for(const r of current){if(seen.has(r.eventPageId))throw Error('duplicate current EventPage');seen.add(r.eventPageId);const existing=group.get(r.groupKey);if(existing&&existing!==r.eventPageId)group.set(r.groupKey,'!conflict');else if(!existing)group.set(r.groupKey,r.eventPageId)}
 const counts:Record<RewriteDiffState,number>={MISSING:0,STALE:0,CURRENT:0,READY_TO_PUBLISH:0,HOLD_IDENTITY:0,HOLD_SOURCE:0,HOLD_LEGACY:0,EXPIRED:0};
 const rows:RewriteDiffRow[]=current.map(r=>{
  const old=prior.get(r.eventPageId);let state:RewriteDiffState;
  if(!stable(r)||group.get(r.groupKey)==='!conflict'||old&&(old.groupKey!==r.groupKey||!sameIds(old.sourceEventIds,r.sourceEventIds)))state='HOLD_IDENTITY';
  else if(!r.active)state='EXPIRED';
  else if(!sha(r.sourceHash)||!Number.isSafeInteger(r.sourceHashVersion)||r.sourceHashVersion<=0||r.sourceHashStatus==='NO_SOURCE')state='HOLD_SOURCE';
  else if(r.sourceHashStatus==='LEGACY_UNVERIFIED'||r.rewriteSourceHash&&(!sha(r.rewriteSourceHash)||r.rewriteSourceHashVersion!==r.sourceHashVersion))state='HOLD_LEGACY';
  else if(!r.rewriteSourceHash)state='MISSING';
  else if(r.rewriteSourceHash!==r.sourceHash||r.sourceHashStatus==='SOURCE_CHANGED')state='STALE';
  else if(r.rewriteStatus==='APPROVED'&&r.publicationState==='READY'&&r.sourceHashStatus==='MATCH')state='READY_TO_PUBLISH';
  else if(r.rewriteStatus==='APPROVED'&&r.sourceHashStatus==='MATCH')state='CURRENT';
  else state='HOLD_LEGACY'; // matching hash alone is not editorial acceptance
  counts[state]++;return {eventPageId:r.eventPageId,groupKey:r.groupKey,sourceEventIds:sorted(r.sourceEventIds),sourceHash:r.sourceHash,sourceHashVersion:r.sourceHashVersion,state};
 });
 // A disappeared identity needs reconciliation; never infer removal/auto-unpublish from absence.
 const absentPrevious=previous.filter(r=>!seen.has(r.eventPageId)).map(r=>({eventPageId:r.eventPageId,groupKey:r.groupKey,state:'HOLD_IDENTITY' as const}));
 return {rows,counts,absentPrevious,queue:rows.filter(r=>r.state==='MISSING'||r.state==='STALE'),publicationCandidates:rows.filter(r=>r.state==='READY_TO_PUBLISH')};
}