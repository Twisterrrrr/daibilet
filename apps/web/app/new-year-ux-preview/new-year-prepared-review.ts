/** Review-only reader of a pinned local thematic first-page projection.
 * Public index and deduced membership authority are still owned by the native generation. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { normalizeKnownCitySlug } from '@/lib/landing-routes';
import type { buildPreparedThematicPreviewData, PreviewCatalogSnapshot } from './preview-data';
import type { NewYearLandingGeo } from './new-year-landing-data';
type Data=ReturnType<typeof buildPreparedThematicPreviewData>;
type Entry={file:string;sha256:string;bytes:number};
type Manifest={schema:1;expiresAt:number;sourceSha256:string;sourceSnapshot?:Entry;scopes:Record<string,Entry>};
type Scope={data:Data;geo:NewYearLandingGeo};
const hash=(x:Buffer)=>createHash('sha256').update(x).digest('hex');
function readManifest(root:string,pin:string):Manifest{
  if(!path.isAbsolute(root)||!/^[a-f0-9]{64}$/.test(pin))throw Error('Invalid review pin');
  const manifest=fs.readFileSync(path.join(root,'manifest.json'));
  if(hash(manifest)!==pin)throw Error('Thematic manifest mismatch');
  const m=JSON.parse(manifest.toString('utf8')) as Manifest;
  if(m.schema!==1||!Number.isSafeInteger(m.expiresAt)||Date.now()>=m.expiresAt||!/^[a-f0-9]{64}$/.test(m.sourceSha256))throw Error('Thematic snapshot expired or invalid');
  return m;
}
function readEntry(root:string,e:Entry):unknown{
  if(!/^[a-f0-9]{24}\.json$/.test(e.file))throw Error('Thematic scope path rejected');
  const b=fs.readFileSync(path.join(root,e.file));
  if(b.length!==e.bytes||hash(b)!==e.sha256)throw Error('Thematic scope integrity failed');
  return JSON.parse(b.toString('utf8'));
}
export function readPreparedNewYearFromRoot(root:string,pin:string,geoSlug?:string|null){
  const m=readManifest(root,pin);
  const read=(key:string):Scope|null=>{
    if(!Object.hasOwn(m.scopes,key))return null;
    const e=m.scopes[key];
    const value=readEntry(root,e) as Scope;
    if(!Array.isArray(value.data.items)||value.data.items.length>30||value.data.total<value.data.items.length)throw Error('Thematic scope shape rejected');
    return value;
  };
  const key=geoSlug?normalizeKnownCitySlug(geoSlug):'all';
  if(!key)return null;
  const scope=read(key);if(!scope)return null;
  // Only one compact scope is needed for SSR and metadata.
  return {data:scope.data,geo:scope.geo,prepared:true as const};
}
export function readPreparedNewYearReview(geoSlug?:string|null){
  if(process.env.DAIBILET_NEW_YEAR_PREPARED_REVIEW!=='1')return null;
  const root=process.env.DAIBILET_NEW_YEAR_PREPARED_ROOT,pin=process.env.DAIBILET_NEW_YEAR_PREPARED_SHA;
  if(!root||!pin)throw Error('Missing prepared New Year review settings');
  return readPreparedNewYearFromRoot(root,pin,geoSlug);
}

export function readPreparedNewYearSnapshot():PreviewCatalogSnapshot|null{
  if(process.env.DAIBILET_NEW_YEAR_PREPARED_REVIEW!=='1')return null;
  const root=process.env.DAIBILET_NEW_YEAR_PREPARED_ROOT,pin=process.env.DAIBILET_NEW_YEAR_PREPARED_SHA;
  if(!root||!pin)throw Error('Missing prepared New Year review settings');
  const m=readManifest(root,pin);
  if(!m.sourceSnapshot)throw Error('Thematic source missing');
  const snap=readEntry(root,m.sourceSnapshot) as PreviewCatalogSnapshot;
  if(!Array.isArray(snap.events)||snap.events.length!==snap.total)throw Error('Thematic source shape rejected');
  return snap;
}