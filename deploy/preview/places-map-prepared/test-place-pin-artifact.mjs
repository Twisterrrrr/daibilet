
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {publishPlacesPinArtifact,createPlacesPinArtifactReader} from './place-pin-artifact.mjs';
const root=await fs.mkdtemp(path.join(os.tmpdir(),'places-pins-stage-'));
const file=path.join(root,'pin.json');
let now=Date.now();
const rev={placesRevision:'places-71',catalogGeneration:'496'};
const manifest={version:1,...rev,builtAt:now,validUntil:now+60000,scopes:[{city:'spb',type:'',pins:[{id:'x',latitude:59.9,longitude:30.3}]}]};
const r=createPlacesPinArtifactReader(()=>now);
const q={city:'spb',type:'',limit:1};
try {
 assert.equal(r.read(q,rev),null);
 await publishPlacesPinArtifact(file,manifest);
 assert.equal(await r.reload(file,rev),true);
 assert.equal(r.read(q,rev).pins[0].id,'x');
 assert.equal(r.read(q,{...rev,placesRevision:'places-72'}),null);
 assert.equal(r.read(q,{...rev,catalogGeneration:'497'}),null);
 assert.equal(r.read({...q,city:'all'},rev),null);
 assert.equal(r.read({...q,type:'unknown'},rev),null);
 const snapshot=r.read(q,rev).snapshot;
 assert.equal(r.read({...q,snapshot},rev).pins[0].id,'x');
 assert.equal(r.read({...q,snapshot:'wrong'},rev),null);
 const prior=await fs.readFile(file,'utf8');
 await assert.rejects(publishPlacesPinArtifact(file,{...manifest,scopes:[{city:'all',pins:[]}]}),/explicit city/);
 assert.equal(await fs.readFile(file,'utf8'),prior);
 await fs.writeFile(file,'bogus');
 assert.equal(await r.reload(file,rev),false);
 assert.equal(r.read(q,rev).pins[0].id,'x');
 await publishPlacesPinArtifact(file,{...manifest,placesRevision:'places-72'});
 assert.equal(await r.reload(file,rev),false);
 assert.equal(await r.reload(file,{...rev,placesRevision:'places-72'}),true);
 assert.equal(r.read(q,rev),null);
 const changed={...rev,placesRevision:'places-72'};
 assert.equal(r.read({...q,snapshot},changed),null);
 const newSnapshot=r.read(q,changed).snapshot;
 assert.notEqual(newSnapshot,snapshot);
 // Republishing the same revisions must also invalidate an in-flight pagination cursor.
 await publishPlacesPinArtifact(file,{...manifest,...changed});
 assert.equal(await r.reload(file,changed),true);
 assert.equal(r.read({...q,snapshot:newSnapshot},changed),null);
 now+=60001;
 assert.equal(r.read(q,{...rev,placesRevision:'places-72'}),null);
 console.log('PASS: atomic write, same file preserved on invalid publication, absent/stale/mismatched scope fails closed');
} finally {
 await fs.unlink(file).catch(()=>{});await fs.rmdir(root);
}
