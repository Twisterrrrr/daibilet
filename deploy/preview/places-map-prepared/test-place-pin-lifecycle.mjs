
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createPlacesPinLifecycle} from './place-pin-lifecycle.mjs';
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'places-pin-lifecycle-'));
const target=path.join(dir,'pins.json');
let revision={placesRevision:'a',catalogGeneration:'496'};
let builds=0,revisionReads=0,advanceDuring=false;
const svc=createPlacesPinLifecycle({path:target,readRevision:async()=>{revisionReads++;return revision;},
 buildScopes:async ({placesRevision})=>{builds++;if(advanceDuring)revision={placesRevision:'c',catalogGeneration:'497'};return [{city:'moskva',type:'',pins:[{id:placesRevision,latitude:55.7,longitude:37.6}]}];}});
const q={city:'moskva',limit:1};
try{
 assert.equal(svc.read(q),null);
 const [x,y]=await Promise.all([svc.refresh(),svc.refresh()]);
 assert.equal(x.state,'published'); assert.deepEqual(x,y); assert.equal(builds,1);
 assert.equal(await svc.poll(),true);
 const mark=revisionReads;
 assert.equal(svc.read(q).pins[0].id,'a');assert.equal(svc.read({city:'all'}),null);
 assert.equal(revisionReads,mark,'read must not read revision or storage');
 revision={placesRevision:'b',catalogGeneration:'497'};
 assert.equal(await svc.poll(),false);assert.equal(svc.read(q),null);
 let original=await fs.readFile(target,'utf8');
 advanceDuring=true;
 assert.equal((await svc.refresh()).state,'source_changed');
 assert.equal(await fs.readFile(target,'utf8'),original);
 advanceDuring=false;
 assert.equal((await svc.refresh()).state,'published');
 assert.equal(await svc.poll(),true);assert.equal(svc.read(q).pins[0].id,'c');
 assert.equal(svc.read({city:'spb'}),null);
 console.log('PASS: cold stop, ready, concurrent refresh coalesced, source changes reject stale build, rollover, request does not read source/storage');
}finally{await fs.unlink(target).catch(()=>{});await fs.rmdir(dir);}
