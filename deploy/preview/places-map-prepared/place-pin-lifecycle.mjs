
import { publishPlacesPinArtifact, createPlacesPinArtifactReader } from './place-pin-artifact.mjs';

const sameRevision=(a,b)=>Boolean(a?.placesRevision && a?.catalogGeneration &&
  a.placesRevision===b?.placesRevision && a.catalogGeneration===b?.catalogGeneration);

export function createPlacesPinLifecycle({path,readRevision,buildScopes,clock=Date.now,ttlMs=300000}) {
  if(!path || typeof readRevision!=='function' || typeof buildScopes!=='function') throw Error('Places lifecycle configuration is incomplete');
  if(!Number.isInteger(ttlMs) || ttlMs<1000 || ttlMs>900000) throw Error('Places lifecycle TTL is invalid');
  const reader=createPlacesPinArtifactReader(clock);
  let active=null;
  let refreshing;
  let loading;
  const revisionNow=async()=>{
    const raw=await readRevision();
    return raw && {placesRevision:String(raw.placesRevision??''),catalogGeneration:String(raw.catalogGeneration??'')};
  };
  async function refreshImpl() {
    const before=await revisionNow();
    if(!sameRevision(before,before)) return {state:'revision_unavailable'};
    const scopes=await buildScopes(before);
    if(!Array.isArray(scopes)||!scopes.length) return {state:'no_valid_scopes'};
    const after=await revisionNow();
    if(!sameRevision(before,after)) return {state:'source_changed'};
    const builtAt=clock();
    await publishPlacesPinArtifact(path,{version:1,...before,builtAt,validUntil:builtAt+ttlMs,scopes});
    return {state:'published',revision:before,scopeCount:scopes.length};
  }
  async function pollImpl() {
    const wanted=await revisionNow();
    if(!sameRevision(wanted,wanted)){active=null;return false;}
    if(!sameRevision(active,wanted)) active=null;
    const loaded=await reader.reload(path,wanted);
    const now=await revisionNow();
    if(!sameRevision(wanted,now)){active=null;return false;}
    if(loaded)active=wanted;
    return loaded;
  }
  return {
    refresh() {
      if(refreshing) return refreshing;
      refreshing=refreshImpl().finally(()=>{refreshing=undefined;});
      return refreshing;
    },
    poll() {
      if(loading)return loading;
      loading=pollImpl().catch(()=>{active=null;return false;}).finally(()=>{loading=undefined;});
      return loading;
    },
    read(query) { return active ? reader.read(query,active) : null; },
  };
}
