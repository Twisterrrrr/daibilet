import {createHash} from 'node:crypto';
import {mkdir,readFile,stat,writeFile} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import assert from 'node:assert/strict';
import {validatePreparedEventsSourceCut,MAX_EVENTS_SOURCE_WIRE_BYTES} from '../src/lib/prepared-events-source-cut';
import {verifyRendererRelease,hashRendererBytes as sha} from '../src/lib/prepared-events-renderer-artifact';
import {buildPreparedEventsSitemap,readPreparedSitemap} from '../src/lib/prepared-events-sitemap';

async function bounded(p:string,max:number) {
 const s=await stat(p);assert(s.isFile()&&s.size>0&&s.size<=max,'file cap');
 const b=await readFile(p);assert(b.length<=max);return b;
}
async function main() {
 const [wireFile,manifestFile,pinFile,artifactFile,renderDir,output]=process.argv.slice(2);
 assert(process.env.DAIBILET_SITEMAP_OFFLINE_RENDERER==='1','isolated staging authorization required');
 assert([wireFile,manifestFile,pinFile,artifactFile,renderDir,output].every(p=>p&&isAbsolute(p)),'absolute private paths required');
 const cut=validatePreparedEventsSourceCut(await bounded(wireFile,MAX_EVENTS_SOURCE_WIRE_BYTES));
 const releaseBytes=await bounded(manifestFile,1024*1024);
 const pin=(await bounded(pinFile,1024)).toString('utf8').trim();
 const release=verifyRendererRelease(releaseBytes,pin,await bounded(artifactFile,16*1024*1024));
 const report=JSON.parse((await bounded(join(renderDir,'render-result.json'),100000)).toString('utf8'));
 const xml=await bounded(join(renderDir,'events.xml'),16*1024*1024);
 const m=cut.metadata;
 assert(report.releaseManifestSha===pin&&report.rendererSha===release.artifactSha256&&report.scope===release.scope&&report.releaseId===release.releaseId
 &&report.cutSha===m.cutSha&&report.dtoSha===m.dtoSha&&report.captureAt===m.captureAt&&report.epoch===m.epoch
 &&report.stockSha===sha(xml)&&report.bytes===xml.length&&report.eventPages===m.counts.P&&report.freshness>0
 &&Number.isSafeInteger(report.catalogItems)&&report.catalogItems>0&&report.catalogItems<=45000
 &&report.locs===report.lastmods&&report.locs>0&&report.locs<=45000,'render evidence mismatches source or release');
 assert.deepEqual(report.counts,m.counts);
 const validFrom=Date.parse(m.captureAt),validUntil=validFrom+60*60*1000;
 assert(Date.now()>=validFrom&&validUntil-Date.now()>900000,'fresh cut must retain >15m before staging');
 const revisions={freshness:createHash('sha256'),eventPage:createHash('sha256'),calendar:createHash('sha256')};
 function frame(h:ReturnType<typeof createHash>,v:string){const b=Buffer.from(v),n=Buffer.alloc(8);n.writeBigUInt64BE(BigInt(b.length));h.update(n).update(b);}
 for(const [name,h] of Object.entries(revisions)){frame(h,'prepared-events-source-cut-v1:'+name);frame(h,m.cutSha);}
 for(const v of [pin,release.artifactSha256,m.captureAt,sha(xml)]) frame(revisions.calendar,v);
 for(const row of cut.cut.toString('utf8').trimEnd().split('\n').slice(1,-2)) {
  const k=row[2];frame(k==='E'||k==='O'?revisions.freshness:k==='P'?revisions.eventPage:revisions.calendar,row);
 }
 const receipt={scope:release.scope,sequence:validFrom,validFrom,validUntil,revisions:{r2:m.dtoSha,freshness:revisions.freshness.digest('hex'),eventPage:revisions.eventPage.digest('hex'),calendar:revisions.calendar.digest('hex')},
 counts:{catalogItems:report.catalogItems,freshness:report.freshness,eventPages:report.eventPages}};
 await mkdir(output,{mode:0o700});
 const rb=Buffer.from(JSON.stringify(receipt)),receiptFile=join(output,'receipt.json');
 await writeFile(receiptFile,rb,{flag:'wx',mode:0o600});
 // This is a PRIVATE candidate only. Serving receiver must obtain an independent
 // manifest pin over authenticated transport; do not treat this output as approval.
 await buildPreparedEventsSitemap({dir:output,scope:receipt.scope,receiptFile,receiptSha256:sha(rb),minRemainingSeconds:900,build:async()=>({events:xml.toString('utf8')})});
 const pointer=JSON.parse((await bounded(join(output,'pointer.json'),100000)).toString('utf8'));
 assert(pointer.current.sequence===receipt.sequence);
 const verified=await readPreparedSitemap(output,receipt.scope,'events');
 assert(verified?.xml.equals(xml));
 const evidence={event:'prepared_events_sitemap_candidate',active:false,scope:receipt.scope,sequence:receipt.sequence,validUntil,manifestSha256:pointer.current.manifestSha256,
 receiptSha256:sha(rb),xmlSha256:sha(xml),releaseManifestSha256:pin,cutSha256:m.cutSha,locs:report.locs,lastmods:report.lastmods};
 await writeFile(join(output,'candidate-evidence.json'),JSON.stringify(evidence),{flag:'wx',mode:0o600});
 console.info(JSON.stringify(evidence));
}
main().catch(e=>{console.error(e instanceof Error?e.message:'staging failed');process.exitCode=1;});
