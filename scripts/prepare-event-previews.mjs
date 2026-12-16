import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const sizes = [320, 640];
const inputLimit = 24 * 1024 * 1024;
// Offline worker only, one source at a time. The 40 MP ceiling admits 5472x7296 photography without unbounded decode.
const inputPixelLimit = 40_000_000;
export async function preparePreviews({rows, out, sharp, loadSource}) {
  if (!Array.isArray(rows) || rows.length > 1000) throw new Error('Expected at most 1000 selected cards');
  const keys = new Set();
  for (const { id, source, revision, imageUrl } of rows) {
    if (typeof id !== 'string' || !id || keys.has(id) || typeof source !== 'string' || !source || typeof revision !== 'string' || !revision || typeof imageUrl !== 'string' || !imageUrl) throw new Error('Invalid or duplicate card manifest entry');
    keys.add(id);
  }
  await mkdir(out, { recursive:true });
  const manifest = {};
  for (const { id, source, revision, imageUrl } of rows) {
    let tmp;
    try {
      const key = createHash('sha256').update(JSON.stringify(['v1-webp-82', imageUrl, revision])).digest('hex');
      const names = sizes.map(width => key+'-'+width+'.webp');
      if (!(await Promise.all(names.map(async(name,i)=>{try { const file=join(out,name); if ((await stat(file)).size>1024*1024) return false; const meta=await sharp(await readFile(file)).metadata(); return meta.format==='webp'&&meta.width===sizes[i]; } catch { return false; }}))).every(Boolean)) {
        const bytes = await loadSource(source);
        if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > inputLimit) throw new Error('Out-of-budget source');
        for (const [i,width] of sizes.entries()) {
          tmp = join(out,randomUUID()+'.tmp');
          await sharp(bytes,{limitInputPixels:inputPixelLimit}).rotate().resize({width}).webp({quality:82}).toFile(tmp);
          await rename(tmp,join(out,names[i]));
          tmp = undefined;
        }
      }
      Object.defineProperty(manifest,id,{enumerable:true,value:{source:imageUrl,revision,variants:Object.fromEntries(sizes.map((width,i)=>[width,'/images/events/prepared/'+names[i]]))}});
    } catch(e) {
      if (tmp) await rm(tmp,{force:true}).catch(()=>{});
      console.warn(JSON.stringify({id,status:'unprepared'}));
    }
  }
  return manifest;
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const [input,out,webPackage,outputManifest] = process.argv.slice(2);
  if (!input || !out || !webPackage) throw new Error('Usage: node prepare-event-previews.mjs manifest.json isolated-output-directory path/to/apps/web/package.json');
  const sharp = createRequire(resolve(webPackage))('sharp');
  const rows = JSON.parse(await readFile(input,'utf8'));
  const manifest = await preparePreviews({rows,out,sharp,loadSource:async(source)=>{
    const info=await stat(source);
    if (!info.isFile() || info.size>inputLimit) throw new Error('Out-of-budget staged source');
    return readFile(source);
  }});
  if (outputManifest) {
    const temporary = outputManifest+'.'+randomUUID()+'.tmp';
    try { await writeFile(temporary,JSON.stringify(manifest),{flag:'wx'}); await rename(temporary,outputManifest); }
    finally { await rm(temporary,{force:true}); }
  }
  console.log(JSON.stringify({prepared:Object.keys(manifest).length}));
}
