import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const CAPTURE = 'daibilet-seo-snapshot/v1';
const UNIVERSE = 'daibilet-seo-universe/v1';
const MIGRATION = 'daibilet-seo-migration/v1';
const FREEZE = new Set(['publication','text','dto-epoch','web-restart']);
const REDIRECT = new Set([301,302,303,307,308]);
const TERMINAL = new Set([200,404,410]);
const BOTS = ['default','googlebot','yandex'];
const PROTECTED = ['entityId','http','canonical','target','robots','sitemaps','internalLinks','migrationDecision','purchase'];
const fail = (path, message) => { throw Error(path + ': ' + message); };
function expect(ok, path, message) { if (!ok) fail(path,message); }
function obj(x, keys, p) {
  expect(x !== null && typeof x === 'object' && !Array.isArray(x), p, 'object required');
  const got = Object.keys(x).sort();
  expect(JSON.stringify(got) === JSON.stringify([...keys].sort()), p, 'unexpected/missing fields: ' + got.join(','));
}
function str(x,p) { expect(typeof x === 'string' && x.length > 0 && x.trim() === x, p, 'nonempty trimmed string required'); return x; }
function list(x,p) { expect(Array.isArray(x), p, 'array required'); return x; }
function bool(x,p) { expect(typeof x === 'boolean', p, 'boolean required'); return x; }
function uniq(xs,p,key=x=>x) { const seen=new Set(); for(const x of xs){const k=key(x); expect(!seen.has(k),p,'duplicate value '+k);seen.add(k);} return xs; }
function same(a,b) { return JSON.stringify(a) === JSON.stringify(b); }
function url(x,p,origin) {
  str(x,p);
  let u;
  try { u=new URL(x); } catch { fail(p,'invalid absolute URL'); }
  expect(u.protocol==='https:' && !u.username && !u.password && !u.hash && u.href===x, p, 'needs exact absolute HTTPS URL without fragments or credentials');
  if(origin) expect(u.origin===origin,p,'URL outside approved origin');
  return x;
}
function urlSet(xs,p,origin) {
  return uniq(list(xs,p).map((x,i)=>url(x,p+'['+i+']',origin)),p).sort();
}
function tokenList(xs,p) {
  return list(xs,p).map((x,i)=>str(x,p+'['+i+']').toLowerCase().replace(/\s+/g,' ')).sort();
}
function row(x,p,origin,sourceUrl) {
  obj(x,PROTECTED,p);
  const entityId=str(x.entityId,p+'.entityId');
  const migrationDecision=str(x.migrationDecision,p+'.migrationDecision');
  expect(new Set(['keep','redirect','gone','hold']).has(migrationDecision),p+'.migrationDecision','unknown decision');
  const steps=list(x.http,p+'.http');expect(steps.length>0,p+'.http','missing HTTP evidence');
  const http=steps.map((s,i)=>{
    const q=p+'.http['+i+']';
    obj(s,['url','status','location'],q); const from=url(s.url,q+'.url',origin);
    const terminal=i===steps.length-1;
    expect((terminal?TERMINAL:REDIRECT).has(s.status),q,'unexpected status or incomplete chain');
    const location=terminal ? null : url(s.location,q+'.location',origin);
    expect(terminal?s.location===null:steps[i+1]?.url===location,q,'redirect chain not connected');
    return {url:from,status:s.status,location};
  });
  expect(http[0].url===sourceUrl,p+'.http','chain does not begin at the requested URL');
  uniq(http,p+'.http',x=>x.url);
  const target=x.target===null?null:url(x.target,p+'.target',origin);
  expect(target===(http.length>1?http.at(-1).url:null),p+'.target','target must match redirect chain');
  expect(http.at(-1).status===200 || x.canonical===null,p+'.canonical','non-200 terminal may not have canonical');
  const canonical=x.canonical===null?null:url(x.canonical,p+'.canonical',origin);
  obj(x.robots,['meta','xRobotsTag','effective'],p+'.robots');
  obj(x.robots.effective,BOTS,p+'.robots.effective');
  const effective=Object.fromEntries(BOTS.map(b=>{
    const r=x.robots.effective[b], q=p+'.robots.effective.'+b;
    obj(r,['crawl','index','follow'],q);
    return [b,{crawl:bool(r.crawl,q+'.crawl'),index:bool(r.index,q+'.index'),follow:bool(r.follow,q+'.follow')}];
  }));
  const meta=tokenList(x.robots.meta,p+'.robots.meta');
  const xRobotsTag=tokenList(x.robots.xRobotsTag,p+'.robots.xRobotsTag');
  for(const bot of BOTS) {
    for (const directive of [...meta,...xRobotsTag]) {
      const scope = directive.match(/^([a-z0-9_-]+):\s*/);
      if(scope && !['robots','googlebot','yandex','yandexbot'].includes(scope[1])) continue;
      if(scope && scope[1]!=='robots' && scope[1]!==bot && !(bot==='yandex'&&scope[1]==='yandexbot')) continue;
      const tokens=(scope?directive.slice(scope[0].length):directive).split(/[,\s]+/);
      if(tokens.includes('none')||tokens.includes('noindex')) expect(!effective[bot].index,p+'.robots','effective '+bot+' ignores noindex');
      if(tokens.includes('none')||tokens.includes('nofollow')) expect(!effective[bot].follow,p+'.robots','effective '+bot+' ignores nofollow');
    }
    if(http.at(-1).status!==200) expect(!effective[bot].index,p+'.robots','non-200 terminal cannot be indexable');
  }
  const sitemaps=urlSet(x.sitemaps,p+'.sitemaps',origin);
  const internalLinks=urlSet(x.internalLinks,p+'.internalLinks',origin);
  const purchaseEntries=list(x.purchase,p+'.purchase').map((v,i)=>{
    const q=p+'.purchase['+i+']';
    const fields=['provider','eventId','physicalSessionId','tariffId','widgetId','endpoint','params'];
    obj(v,fields,q);
    const parameters=list(v.params,q+'.params').map((t,j)=>{
      const z=q+'.params['+j+']';
      expect(Array.isArray(t)&&t.length===2,z,'expected name/value tuple');
      return [str(t[0],z+'.name'),str(t[1],z+'.value')];
    }).sort((a,b)=>JSON.stringify(a)<JSON.stringify(b)?-1:JSON.stringify(a)>JSON.stringify(b)?1:0);
    const endpoint=url(v.endpoint,q+'.endpoint');
    expect(!new URL(endpoint).search,q+'.endpoint','encode query in params so duplicates remain visible');
    return [
      str(v.provider,q+'.provider').toLowerCase(),str(v.eventId,q+'.eventId'),
      str(v.physicalSessionId,q+'.physicalSessionId'),v.tariffId===null?null:str(v.tariffId,q+'.tariffId'),
      str(v.widgetId,q+'.widgetId'),endpoint,parameters,
    ];
  }).map(v=>JSON.stringify(v)).sort();
  uniq(purchaseEntries,p+'.purchase');
  expect(http.at(-1).status===200||purchaseEntries.length===0,p+'.purchase','non-200 terminal carries purchase');
  return {entityId,http,canonical,target,robots:{meta,xRobotsTag,effective},sitemaps,internalLinks,migrationDecision,purchase:createHash('sha256').update(JSON.stringify(purchaseEntries)).digest('hex')};
}
function validateUniverse(u, synthetic) {
  obj(u,['schema','fixtureId','inputSha256','kind','origin','enumeration','before','after'], 'universe');
  expect(u.schema===UNIVERSE,'universe.schema','unsupported schema');
  str(u.fixtureId,'universe.fixtureId');
  expect(typeof u.inputSha256==='string'&&/^[a-f0-9]{64}$/.test(u.inputSha256),'universe.inputSha256','pinned lowercase SHA256 required');
  expect(u.kind===(synthetic?'synthetic':'full-catalog'),'universe.kind','use explicit synthetic mode only for demo; release requires full-catalog');
  const o=url(u.origin+'/','universe.origin');
  expect(new URL(o).origin===u.origin,'universe.origin','origin only');
  obj(u.enumeration,['method','independentOfCaptures','complete','scope'], 'universe.enumeration');
  expect(u.enumeration.method==='authoritative-public-registry'
    && u.enumeration.independentOfCaptures===true
    && u.enumeration.complete===true
    && u.enumeration.scope==='full-public-catalog','universe.enumeration','complete independent authoritative full-public-catalog enumeration required');
  const before=urlSet(u.before,'universe.before',u.origin),after=urlSet(u.after,'universe.after',u.origin);
  expect(before.length>0&&after.length>0,'universe','empty fixture is not full coverage');
  return { before, after };
}
function capture(c, u, role, expected) {
  obj(c,['schema','fixtureId','inputSha256','captureId','rows'],role);
  expect(c.schema===CAPTURE,role+'.schema','unsupported schema');
  expect(c.fixtureId===u.fixtureId,role+'.fixtureId','fixture ID mismatch');
  expect(c.inputSha256===u.inputSha256,role+'.inputSha256','fixed input hash mismatch');
  str(c.captureId,role+'.captureId');
  const map=new Map();
  for(const [i,r] of list(c.rows,role+'.rows').entries()){
    const p=role+'.rows['+i+']';
    obj(r,['url',...PROTECTED],p);
    const {url:address,...fields}=r;
    url(address,p+'.url',u.origin);
    expect(!map.has(address),p,'duplicate URL '+address);
    map.set(address,row(fields,p,u.origin,address));
  }
  const missing=expected.filter(k=>!map.has(k));
  const expectedSet=new Set(expected);
  const extra=[...map.keys()].filter(k=>!expectedSet.has(k));
  expect(!missing.length&&!extra.length,role,'coverage mismatch: missing '+JSON.stringify(missing.slice(0,10))+'; extra '+JSON.stringify(extra.slice(0,10)));
  return map;
}
export function validateSeo({mode,universe,before,after,allowlist,rollback,synthetic=false}) {
  expect(FREEZE.has(mode)||mode==='migration','mode','use publication/text/dto-epoch/web-restart/migration');
  const inventory=validateUniverse(universe, synthetic);
  const A=capture(before,universe,'before',inventory.before);
  const B=capture(after,universe,'after',inventory.after);
  expect(before.captureId!==after.captureId,'captureId','before/after must be distinct capture artifacts');
  const permitted=new Map();
  if(mode==='migration'){
    obj(allowlist,['schema','fixtureId','changes'],'allowlist');
    expect(allowlist.schema===MIGRATION&&allowlist.fixtureId===universe.fixtureId,'allowlist','schema/fixture mismatch');
    for(const [i,c] of list(allowlist.changes,'allowlist.changes').entries()){
      const p='allowlist.changes['+i+']';obj(c,['url','fields','reason','before','after'],p);
      str(c.reason,p+'.reason');
      const address=url(c.url,p+'.url',universe.origin);
      expect(!permitted.has(address),p,'duplicate approval');
      const a=c.before===null?null:row(c.before,p+'.before',universe.origin,address);
      const b=c.after===null?null:row(c.after,p+'.after',universe.origin,address);
      expect(!same(a,b),p,'approval must describe a concrete change');
      const approvedFields=uniq(list(c.fields,p+'.fields').map(f=>str(f,p+'.fields')),p+'.fields').sort();
      const actualFields=(a&&b?PROTECTED.filter(k=>!same(a[k],b[k])):['presence']).sort();
      expect(same(approvedFields,actualFields),p+'.fields','approval must name exactly the changed fields');
      permitted.set(address,{a,b});
    }
    expect(permitted.size>0,'allowlist','migration requires explicit changes');
    const R=capture(rollback,universe,'rollback',inventory.before);
    expect(rollback.captureId!==before.captureId&&rollback.captureId!==after.captureId,'rollback.captureId','separate rollback capture required');
    for(const address of inventory.before) expect(same(A.get(address),R.get(address)),'rollback','baseline mismatch '+address);
  }else{
    expect(allowlist===undefined&&rollback===undefined,mode,'allowlist/rollback unsupported in zero-change modes');
    expect(same(inventory.before,inventory.after),mode,'catalog universe changed');
  }
  const warnings=[];
  let changed=0;
  for(const address of new Set([...A.keys(),...B.keys(),...permitted.keys()])){
    const a=A.get(address)??null,b=B.get(address)??null,m=permitted.get(address);
    if(m){
      expect(same(m.a,a)&&same(m.b,b),'migration','approval baseline/candidate differs for '+address);
      if(a&&b&&!a.robots.effective.googlebot.index&&!b.robots.effective.googlebot.index)
        warnings.push('both-noindex (Google): '+address);
      if(a&&b&&!a.robots.effective.yandex.index&&!b.robots.effective.yandex.index)
        warnings.push('both-noindex (Yandex): '+address);
    }else if(!same(a,b)){
      const fields=a&&b?PROTECTED.filter(k=>!same(a[k],b[k])):['URL presence'];
      fail(mode,'unapproved change ('+fields.join(', ')+'): '+address);
    }
    if(!same(a,b)) changed++;
  }
  return {mode,kind:universe.kind,before:A.size,after:B.size,changed,warnings};
}
function main(args) {
  const synthetic=args[0]==='--synthetic';
  if(synthetic) args=args.slice(1);
  const [mode, universeFile, beforeFile, afterFile, allowFile, rollbackFile, ...rest]=args;
  expect(!rest.length&&!!mode&&!!universeFile&&!!beforeFile&&!!afterFile
    && (mode==='migration'?!!allowFile&&!!rollbackFile:!allowFile&&!rollbackFile),
    'usage','node seo-snapshot-validate.mjs [--synthetic] MODE UNIVERSE BEFORE AFTER [ALLOWLIST ROLLBACK]');
  const read=f=>JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));
  const result=validateSeo({mode,synthetic,universe:read(universeFile),before:read(beforeFile),after:read(afterFile),
    allowlist:allowFile?read(allowFile):undefined,rollback:rollbackFile?read(rollbackFile):undefined});
  console.log(JSON.stringify({status:synthetic?'TEST_ONLY':'PASS',...result}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{main(process.argv.slice(2));}
  catch(e){console.error(JSON.stringify({status:'FAIL',error:e.message}));process.exitCode=1;}
}
