/** Explicit capture-only policy: retain original TC display URLs with exact
 * provider acquisition membership; otherwise emit no image, never a false
 * photograph. Does NOT grant display rights or issue an independent receipt. */
import {createHash} from 'node:crypto';
import {open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {isAbsolute} from 'node:path';
import type {PlacesObservation} from './prepare-places-r4.mts';
import {isExactTcMediaUrl} from './review-catalog-media.mts';

export type TcMediaProjectionProof={
  policy:'TC_DIRECT_EVENTS_ONLY';
  catalogPath:string;catalogSha256:string;metadataSha256:string;
};
type Source={source:string;runId:string;acquisitionSha256:string;sourceCount:number};
type CatalogEntry={externalId?:unknown;imageUrl?:unknown;status?:unknown};
type Card={id:string;imageUrl?:string|null;groupEventIds?:string[];offerSourceCode?:string|null};
const sha=(x:Uint8Array|string)=>createHash('sha256').update(x).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const must=(ok:unknown)=>{if(!ok)throw Error('TC_MEDIA_ACQUISITION_HOLD');};
export function indexTcOriginalMedia(rows:CatalogEntry[],sourceCount:number){
  must(Array.isArray(rows)&&rows.length===sourceCount&&sourceCount>0);
  const members=new Set<string>(), images=new Map<string,string>();
  for(const e of rows){
    const external=typeof e.externalId==='string'?e.externalId.trim():'';
    const key='evt_'+external.replace(/[^a-zA-Z0-9_]+/g,'_').slice(0,80);
    must(external&& !members.has(key));members.add(key);
    if(e.status==='PUBLIC'&&typeof e.imageUrl==='string'&&isExactTcMediaUrl(e.imageUrl))images.set(key,e.imageUrl);
  }
  return images;
}
export async function readTcOriginalMedia(proof:TcMediaProjectionProof,source:Source){
  must(proof?.policy==='TC_DIRECT_EVENTS_ONLY'&&source.source==='ticketscloud'&&
    isAbsolute(proof.catalogPath)&&digest.test(proof.catalogSha256)&&digest.test(proof.metadataSha256)&&
    sha(JSON.stringify([proof.catalogSha256,proof.metadataSha256]))===source.acquisitionSha256);
  const h=await open(proof.catalogPath,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try{
    const st=await h.stat();must(st.isFile()&&st.size>0&&st.size<=512*1024*1024);
    const bytes=await h.readFile();const after=await h.stat();
    must(bytes.byteLength===st.size&&after.size===st.size&&after.mtimeMs===st.mtimeMs&&sha(bytes)===proof.catalogSha256);
    const catalog=JSON.parse(bytes.toString('utf8'));
    return {images:indexTcOriginalMedia(catalog.events,source.sourceCount),sourceRunId:source.runId,acquisitionSha256:source.acquisitionSha256,catalogSha256:proof.catalogSha256};
  }finally{await h.close();}
}
export function projectTcDirectMedia(cards:Card[],observed:PlacesObservation,source:{images:ReadonlyMap<string,string>;sourceRunId:string;acquisitionSha256:string;catalogSha256:string}){
  const retained:Array<{role:'event-cover';objectId:string;url:string;sourceEventId:string;sourceRunId:string;acquisitionSha256:string}>=[];
  let heldEvents=0,heldPlaces=0,recoveredOwnSource=0,alreadyEmpty=0;
  for(const card of cards){
    const members=card.groupEventIds??[card.id];
    let url=card.imageUrl;
    let sourceEventId=card.offerSourceCode==='TICKETSCLOUD'&&typeof url==='string'&&isExactTcMediaUrl(url)?
      members.find(id=>source.images.get(id)===url):undefined;
    // If a legacy override does not match this acquisition, use only the
    // representative's own original provider image, not an unrelated photo.
    if(!sourceEventId&&card.offerSourceCode==='TICKETSCLOUD'){
      const own=source.images.get(card.id);
      if(own&&members.includes(card.id)&&isExactTcMediaUrl(own)){url=own;sourceEventId=card.id;card.imageUrl=own;recoveredOwnSource++;}
    }
    if(sourceEventId&&typeof url==='string')retained.push({role:'event-cover',objectId:card.id,url,sourceEventId,sourceRunId:source.sourceRunId,acquisitionSha256:source.acquisitionSha256});
    else if(card.imageUrl){card.imageUrl=null;heldEvents++;}
    else alreadyEmpty++;
  }
  // A poster is not proof of place identity. Until separate Media Studio QA
  // and rights authority exist, Places use the UI's neutral fallback.
  for(const rows of Object.values(observed.rowsByCity))for(const row of rows)if(row.heroImageUrl){row.heroImageUrl=null;heldPlaces++;}
  const evidence={policy:'TC_DIRECT_EVENTS_ONLY',status:'OBSERVED_SOURCE_URLS_NOT_RIGHTS_APPROVAL',sourceRunId:source.sourceRunId,
    acquisitionSha256:source.acquisitionSha256,catalogSha256:source.catalogSha256,retainedEvents:retained.length,recoveredOwnSource,heldEvents,alreadyEmpty,heldPlaces,
    providerCandidatesSha256:sha(JSON.stringify(retained))};
  observed.inputEvidence={original:observed.inputEvidence,mediaProjection:evidence};
  return {evidence,providerCandidates:retained};
}
