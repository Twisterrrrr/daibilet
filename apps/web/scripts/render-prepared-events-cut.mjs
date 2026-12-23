/** Offline only. Run as a disposable process in a private network namespace with no source/serving credentials. */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import {validatePreparedEventsSourceCut,MAX_EVENTS_SOURCE_WIRE_BYTES} from '../src/lib/prepared-events-source-cut.ts';
import {verifyRendererRelease,hashRendererBytes as hash} from '../src/lib/prepared-events-renderer-artifact.ts';
const [wireFile,manifestFile,pinFile,artifactFile,here]=process.argv.slice(2);
assert(process.env.DAIBILET_SITEMAP_OFFLINE_RENDERER==='1','explicit isolated renderer authorization required');
assert([wireFile,manifestFile,pinFile,artifactFile,here].every(p=>p&&path.isAbsolute(p)),'absolute private paths required');
async function bounded(p,max) {
 const s=await fsp.stat(p);assert(s.isFile()&&s.size>0&&s.size<=max,'file cap');const b=await fsp.readFile(p);assert(b.length<=max);return b;
}
const wire=await bounded(wireFile,MAX_EVENTS_SOURCE_WIRE_BYTES);
const cut=validatePreparedEventsSourceCut(wire);
const releaseManifest=await bounded(manifestFile,1024*1024);
const pin=(await bounded(pinFile,1024)).toString('utf8').trim();
const artifact=await bounded(artifactFile,16*1024*1024);
const release=verifyRendererRelease(releaseManifest,pin,artifact);
// Fresh private output, never overwrite an earlier attempt; no use of mutable release artifact after verification.
await fsp.mkdir(here,{mode:0o700});
const packet=path.join(here,'verified-renderer.mjs');await fsp.writeFile(packet,artifact,{flag:'wx',mode:0o600});
const full=cut.cut.toString('utf8').trimEnd().split('\n');
const prior=cut.nativeBytes.toString('utf8').trimEnd().split('\n',2);
const metadata=cut.metadata;
const map={"а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "e", "ж": "zh", "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m", "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t", "у": "u", "ф": "f", "х": "h", "ц": "c", "ч": "ch", "ш": "sh", "щ": "sch", "ъ": "", "ы": "y", "ь": "", "э": "e", "ю": "yu", "я": "ya"};
const publicFreshnessSlug=(value)=>String(value||'').trim().toLowerCase().split('')
  .map(c=>map[c]??c).join('').replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').replace(/-{2,}/g,'-');


const m=JSON.parse(full.shift()), marker=full.pop(), t=JSON.parse(full.pop());assert.equal(marker,'CUT_COMMITTED');assert.equal(m[1],t[1]);assert.deepEqual(m.slice(3,6),['repeatable read','on',metadata.epoch]);
const dtoString=JSON.parse(prior[1])[1];assert.equal(hash(dtoString),m[6]);assert.equal(m[6],metadata.dtoSha);assert.equal(Buffer.byteLength(dtoString),m[8]);
const dto=JSON.parse(dtoString), entries=new Map(), ov=new Map(), pages=[], H=new Map(), L=new Map();const cnt={};
const date=x=>{if(x===null)return null;assert(typeof x==='string'&&Number.isFinite(Date.parse(x)));return new Date(x);};
for(const ln of full){const v=JSON.parse(ln),[k,id,a,b,c,d,e,f]=v;cnt[k]=(cnt[k]||0)+1;
 if(k==='E'){assert(!entries.has(id));entries.set(id,[a,b]);}
 else if(k==='O'){assert(!ov.has(id));ov.set(id,a);}
 else if(k==='P'){pages.push({slug:id,updatedAt:date(a),publishedAt:date(b)});}
 else if(k==='H'){const list=H.get(a)??[];list.push({id,eventId:a,startsAt:date(b),endsAt:date(c),sourceStatus:d,isActive:e,cancelledAt:date(f)});H.set(a,list);}
 else if(k==='L'){assert(!L.has(id));L.set(id,a);}else throw Error('bad tag');}
for(const [k,n] of Object.entries({E:262144,O:100000,P:8192,H:100000,L:8192}))assert(Number.isInteger(cnt[k])&&cnt[k]>0&&cnt[k]<=n, k+' beyond bounds');assert.equal(Object.keys(cnt).length,5);
const freshness=Object.create(null);for(const [id,[slug,stamp]]of entries){const key=publicFreshnessSlug(slug);if(key){const d=ov.get(id);const best=d&&d>stamp?d:stamp;if(!freshness[key]||best>freshness[key])freshness[key]=best;}}
assert([...ov.keys()].every(k=>entries.has(k)));
const frozen=Date.parse(m[2]), Native=Date;
globalThis.Date=new Proxy(Native,{apply(){return new Native(frozen).toString();},construct(target,args,receiver){return Reflect.construct(target,args.length?args:[frozen],receiver);},get(target,key,receiver){return key==='now'?()=>frozen:Reflect.get(target,key,receiver);}});
process.env.DAIBILET_TEMP_HIDE_HP_COMBO=release.policy.hideHpCombo?'1':'0';process.env.DAIBILET_LOW_SIGNAL_KEEP_LEGACY_SEO=release.policy.keepLowSignalLegacySeo?'1':'0';process.env.DAIBILET_SITE_URL=release.policy.siteUrl;
const ids=new Set(dto.sessions.filter(s=>['TICKETSCLOUD','TEPLOHOD'].includes(s.purchaseProvider)&&(s.upcomingSlots?.length??0)<4).flatMap(s=>s.groupEventIds?.length?s.groupEventIds:[s.id]));assert.equal(ids.size,L.size);assert.equal(cnt.L,L.size);assert([...L.keys()].every(k=>ids.has(k)));assert([...H.keys()].every(k=>ids.has(k)));
const track={evtCalls:0,hCalls:0};
const denied=()=>{throw Error('uncaptured I/O');};
const prisma={
 event:{findMany: async args=>{track.evtCalls++;assert.deepEqual(Object.keys(args.where),['id']);assert.equal(args.select.providerLinks.where.entityKind,'EVENT');assert.equal(args.select.providerLinks.take,1);return args.where.id.in.map(id=>{assert(ids.has(id));const code=L.get(id);return{id,providerLinks:code?[{source:{code}}]:[]};});}},
 eventSession:{findMany: async args=>{track.hCalls++;const w=args.where;assert.equal(w.isActive,true);assert.equal(w.cancelledAt,null);assert(w.OR.every(x=>+Object.values(x)[0].gte===frozen));return w.eventId.in.flatMap(id=>{assert(ids.has(id));return H.get(id)??[];}).sort((a,b)=>(+a.startsAt||Infinity)-(+b.startsAt||Infinity)||(a.id<b.id?-1:a.id>b.id?1:0));}},
 eventPage:{findMany:async args=>{assert.equal(args.where.status,'READY');assert.deepEqual(args.where.events,{some:{}});assert.equal(args.where.isIndexable,true);assert.equal(args.orderBy.slug,'asc');return pages;}},
 $queryRaw:denied,$queryRawUnsafe:denied
};
globalThis.__fixturePrisma=prisma;globalThis.__snapshot=dto.sessions;

const mod=await import(pathToFileURL(packet).href);
const catalog=new Map(), limit=200;
for(let offset=0;offset<45000;offset+=limit){
 const page=await mod.buildPublicCatalogDto({limit,offset});
 assert.equal(page.offset,offset);assert.equal(page.limit,limit);
 catalog.set(offset,{offset,limit,total:page.total,hasMore:page.hasMore,items:page.items.map(({id,slug,eventPageSlug,eventPageIndexableSlug})=>({id,slug,eventPageSlug,eventPageIndexableSlug}))});
 if(!page.hasMore)break;
}
assert.equal([...catalog.values()].reduce((n,p)=>n+p.items.length,0),catalog.get(0).total);
globalThis.__fixtureHttp=async(name,opt)=>{if(name.endsWith('/freshness'))return {freshness};assert.equal(name,'/api/public/events');return catalog.get(opt.searchParams.offset);};
const proof={catalogItems:catalog.get(0).total,freshness:Object.keys(freshness).length,eventPages:pages.length};
const stock=mod.renderUrlsetXml(await mod.deployedStock());
const strict=mod.renderUrlsetXml(await mod.buildEventsSitemapEntries(proof));
assert.equal(strict,stock);
const locs=[...stock.matchAll(/<url>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([^<]+)<\/lastmod>)?/g)];
assert.equal(new Set(locs.map(x=>x[1])).size,locs.length);

assert.equal(locs.filter(x=>x[2]).length,locs.length,'missing lastmod');
assert(locs.length>0&&locs.length<=45000&&locs.every(x=>x[1].startsWith(release.policy.siteUrl+'/events/')),'loc policy');
const report={releaseId:release.releaseId,releaseManifestSha:pin,rendererSha:release.artifactSha256,
 scope:release.scope,stockSha:hash(stock),bytes:Buffer.byteLength(stock),locs:locs.length,lastmods:locs.filter(x=>x[2]).length,
 pages:catalog.size,...proof,track,captureAt:new Native(frozen).toISOString(),cutSha:metadata.cutSha,epoch:m[5],dtoSha:m[6],counts:cnt};
await fsp.writeFile(path.join(here,'events.xml'),strict,{flag:'wx',mode:0o600});
await fsp.writeFile(path.join(here,'render-result.json'),JSON.stringify(report),{flag:'wx',mode:0o600});
console.log(JSON.stringify(report));