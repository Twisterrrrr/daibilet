import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_EVENTS_SOURCE_WIRE_BYTES, validatePreparedEventsSourceCut } from '../src/lib/prepared-events-source-cut';

async function main() {
  const [dir, mode] = process.argv.slice(2);
  if (!dir || !isAbsolute(dir) || !['capture','validate-existing'].includes(mode)) {
    throw new Error('Expected absolute private cut directory and capture/validate-existing mode');
  }
  const start=Date.now();
  let wire:Buffer;
  if(mode==='validate-existing') {
    // Explicit offline verification, never source read.
    wire=await readFile(join(dir,'wire.ndjson'));
  } else {
    if(process.env.DAIBILET_SITEMAP_SOURCE_CAPTURE!=='1') throw new Error('Read-only source capture not explicitly authorized');
    const {PGHOST,PGPORT,PGDATABASE,PGUSER}=process.env;
    if(!PGHOST||!PGPORT||!PGDATABASE||!PGUSER||!/^\d+$/.test(PGPORT))
      throw new Error('Explicit narrow source PG connection required');
    // Only approved dedicated source connection fields; no ambient DATABASE_URL,
    // PGSERVICE or PGOPTIONS. Remote TCP must verify its TLS peer.
    if(!['127.0.0.1','::1'].includes(PGHOST)&&process.env.PGSSLMODE!=='verify-full')
      throw new Error('Remote source connection requires PGSSLMODE=verify-full');
    const env:NodeJS.ProcessEnv={NODE_ENV:"production",PATH:process.env.PATH, SystemRoot:process.env.SystemRoot,
      PGHOST,PGPORT,PGDATABASE,PGUSER,PGCLIENTENCODING:'UTF8',PGCONNECT_TIMEOUT:'3',
      PGAPPNAME:'prepared-events-sitemap-source-read-only'};
    for(const k of ['PGPASSFILE','PGPASSWORD','PGSSLMODE','PGSSLROOTCERT','PGSSLCERT','PGSSLKEY'])
      if(process.env[k]) env[k]=process.env[k];
    await mkdir(dir,{mode:0o700}); // one fresh private attempt directory, never overwrite
    const sql=fileURLToPath(new URL('./capture-prepared-events-source.sql',import.meta.url));
    const child=spawn('psql',['-X','-qAt','-v','ON_ERROR_STOP=1','-f',sql],{
      env,stdio:['ignore','pipe','pipe'],windowsHide:true,
    });
    const parts:Buffer[]=[];
    const errors:Buffer[]=[];
    let count=0,errCount=0,aborted=false;
    const clampError=(b:Buffer)=>{if(errCount<65536){const part=b.subarray(0,65536-errCount);errors.push(part);errCount+=part.length;}};
    child.stderr.on('data',clampError);
    child.stdout.on('data',(b:Buffer)=>{
      count+=b.length;
      if(count>MAX_EVENTS_SOURCE_WIRE_BYTES){aborted=true;child.kill();return;}
      if(!aborted)parts.push(b);
    });
    const timer=setTimeout(()=>{aborted=true;child.kill();},25_000);
    let code:number|null;
    try { code=await new Promise<number|null>((resolve,reject)=>{
      child.on('error',reject); child.on('close',resolve);
    }); } finally {clearTimeout(timer);}
    await writeFile(join(dir,'capture.stderr'),Buffer.concat(errors),{flag:'wx',mode:0o600});
    if(aborted||code!==0) throw new Error('Source cut failed/over budget; no automatic retry in this attempt');
    wire=Buffer.concat(parts);
    await writeFile(join(dir,'wire.ndjson'),wire,{flag:'wx',mode:0o600});
  }
  const validated=validatePreparedEventsSourceCut(wire);
  if(mode==='capture') {
    await writeFile(join(dir,'cut.ndjson'),validated.cut,{flag:'wx',mode:0o600});
    await writeFile(join(dir,'native.ndjson'),validated.nativeBytes,{flag:'wx',mode:0o600});
    // Commit marker for a complete local candidate; independent source/renderer authority
    // still must attest a receipt and publish its pin.
    await writeFile(join(dir,'capture-meta.json'),JSON.stringify(validated.metadata),{flag:'wx',mode:0o600});
  }
  console.info(JSON.stringify({event:'prepared_events_source_cut_validated',
    elapsedMs:Date.now()-start,...validated.metadata}));
}
main().catch(e=>{console.error(e instanceof Error?e.message:'source capture failed');process.exitCode=1;});
