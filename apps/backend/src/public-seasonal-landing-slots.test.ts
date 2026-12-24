import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import { resolvePhysicalSeasonalDateRange } from '@daibilet/contracts/seasonal-landing-window';
import { selectSeasonalLandingPhysicalCards } from './public-seasonal-landing-slots.js';
import { scopePublicCatalogSessions, selectLandingScheduleSessions } from './public-landing-page-sessions.js';
import type { PublicSessionDto } from './types/public.js';
import type { CatalogDateRangeSlot } from './public-catalog-date-filter.js';

const from = (date: string) => new Date(date);
test('Maslenitsa follows official cheese week, rolls to next season, and uses Moscow dates', () => {
  const expected: [number, string, string][] = [
    [2026,'2026-02-16','2026-02-22'],[2027,'2027-03-08','2027-03-14'],
    [2028,'2028-02-21','2028-02-27'],[2029,'2029-02-12','2029-02-18'],[2030,'2030-03-04','2030-03-10'],
  ];
  for (const [year,start,end] of expected)
    assert.deepEqual(resolvePhysicalSeasonalDateRange('maslenitsa',from(year+'-01-01T16:00:00Z')),{from:start,to:end});
  assert.deepEqual(resolvePhysicalSeasonalDateRange('maslenitsa',from('2026-12-20T12:00:00Z')),{from:'2027-03-08',to:'2027-03-14'});
  assert.equal(resolvePhysicalSeasonalDateRange('maslenitsa',from('2027-03-14T20:59:59Z')).from,'2027-03-08');
  assert.equal(resolvePhysicalSeasonalDateRange('maslenitsa',from('2027-03-14T21:00:00Z')).from,'2028-02-21');
  assert.equal(resolvePhysicalSeasonalDateRange('moscow-city-day',from('2027-09-05T12:00:00Z')).peak,'2027-09-04');
});

type Slot = CatalogDateRangeSlot & { priceFromRub?: number; ticketsVacant?: number };
function card(id: string, city='Москва', timeZone='Europe/Moscow'): PublicSessionDto {
  return { id, city, timeZone, priceFrom: 250, priceTo: 900, purchaseProvider: 'TICKETSCLOUD',
    purchaseUrl: 'https://widget.example/'+id, startsAt:'2026-12-20T12:00:00Z',
  } as PublicSessionDto;
}
const range = {from:'2027-03-01',to:'2027-03-08'};

test('scoped physical eligibility precedes the 48-card cap, counters and prices', async () => {
  const cards = [...Array.from({length:48},(_,i)=>card('winter-'+i)),card('early-sale'),card('spb','Санкт-Петербург'),
    {...card('open'),kind:'OPEN_DATE' as const}];
  const rows: Slot[] = [
    {id:'purchase-slot',eventId:'early-sale',startsAt:'2027-02-28T21:00:00Z',priceFromRub:1234,ticketsVacant:5},
    {id:'day-after',eventId:'early-sale',startsAt:'2027-03-08T21:00:00Z',priceFromRub:6000},
    {id:'soldout',eventId:'winter-1',startsAt:'2027-03-08T12:00:00Z',ticketsVacant:0},
    {id:'outside-city',eventId:'spb',startsAt:'2027-03-08T12:00:00Z'},
    {id:'open-no-date',eventId:'open',startsAt:'2027-03-08T12:00:00Z'},
  ];
  const exact = await selectSeasonalLandingPhysicalCards(scopePublicCatalogSessions(cards,'moskva'),range,async ids=>{
    assert.equal(ids.length,49);
    assert.ok(ids.includes('early-sale'));
    assert.ok(!ids.includes('spb')&&!ids.includes('open'));
    return rows;
  });
  const selected = selectLandingScheduleSessions(exact);
  assert.equal(selected.matchCount,1);
  const item=selected.pageSessions[0];
  assert.ok(item);
  assert.equal(item.id,'early-sale');
  assert.equal(item.priceFrom,1234);
  assert.equal(item.priceTo,1234);
  assert.equal(item.purchaseProvider,'TICKETSCLOUD');
  assert.equal(item.purchaseUrl,'https://widget.example/early-sale');
  assert.equal(item.upcomingSlots?.[0]?.id,'purchase-slot');
  assert.deepEqual(item.upcomingSlots?.map(slot=>slot.eventId),['early-sale']);
  assert.equal((await selectSeasonalLandingPhysicalCards(cards,range,async()=>[])).length,0);
});

test('foreign physical member retains exact identity without borrowing widget/price, and uses venue local day', async () => {
  const src={...card('group','Владивосток','Asia/Vladivostok'),groupEventIds:['foreign']};
  const [item] = await selectSeasonalLandingPhysicalCards([src],range,async ids=>{
    assert.deepEqual(new Set(ids),new Set(['group','foreign']));
    return [
      {id:'before-midnight',eventId:'foreign',startsAt:'2027-02-28T13:59:59Z'},
      {id:'day-in-vladivostok',eventId:'foreign',startsAt:'2027-02-28T14:00:00Z'},
    ];
  });
  assert.ok(item);
  assert.equal(item.id,'group');
  assert.equal(item.purchaseProvider,'TICKETSCLOUD');
  assert.equal(item.purchaseUrl,null);
  assert.equal(item.priceFrom,null);
  assert.deepEqual(item.upcomingSlots?.map(x=>[x.id,x.eventId,x.purchaseUrl]),[['day-in-vladivostok','foreign',null]]);
});

test('actual managed/legacy source branches apply authoritative window before cap; manual exclude and explicit day retain precedence', async () => {
  const src = fs.readFileSync(new URL('./dto.js',import.meta.url),'utf8');
  const begin=src.indexOf('export async function buildPublicLandingPage(');
  const managedBegin=src.indexOf('export async function buildPublicLandingPageManaged(',begin);
  const city='Москва';
  const states:string[]=[];
  const cut=(i:number)=>{
    const start=src.indexOf('const rule =',i);
    const end=src.indexOf('const sessions = pageSessions.map',start);
    assert.ok(start>i && end>start);
    return src.slice(start,end);
  };
  const cards=[card('excluded'),card('pinned'),card('quarantined'),card('eligible'),card('other-city','Иркутск')];
  const context={
    range, publicCatalogSessions:async()=>cards, resolveLandingRuleBySlug:()=>({slug:'international-womens-day'}),
    isPhysicalSeasonalLanding:()=>true,resolvePhysicalSeasonalDateRange:()=>range,
    scopePublicCatalogSessions,selectLandingScheduleSessions,
    isPublicCatalogExcludedMuseumAdmission:()=>false,isExcludedHpProviderCatalogSession:()=>false,isTemporaryHpComboListingExcluded:(s:PublicSessionDto)=>s.id==='quarantined',sessionGroupIds:(s:PublicSessionDto)=>[s.id],
    matchesLandingRule:(s:PublicSessionDto)=>s.id!=='pinned',sessionMatchesLandingSchedule:()=>true,
    selectUndatedSeasonalLandingSessions:async(s:PublicSessionDto[])=>{
      states.push('season:'+s.map(x=>x.id).join(',')); return s.filter(x=>x.id==='eligible');
    },
    selectDatedLandingSessions:async(s:PublicSessionDto[])=>{states.push('explicit:'+s.map(x=>x.id).join(','));return s;},
    applyLandingScheduleToSession:(s:PublicSessionDto)=>s,filterSessionsForLandingRule:(s:PublicSessionDto[])=>s,
    db:{query:async(sql:string)=>({rows:sql.includes('LandingMatch')?[{eventId:'excluded',reasons:{manualStatus:'EXCLUDED'}},
      {eventId:'pinned',reasons:{manualStatus:'PINNED'}},{eventId:'quarantined',reasons:{manualStatus:'PINNED'}}]:sql.includes('LandingContentBlock')?[]:[{id:'mock-editorial'}]})},
    cityFilter: city, landingSlug:'international-womens-day', scheduleDay:null as string|null,
  };
  const run=(i:number)=>vm.runInNewContext('(async()=>{'+cut(i)+'\nreturn matchCount;})()',context);
  assert.equal(await run(begin),1);
  assert.equal(await run(managedBegin),1);
  context.scheduleDay='2027-03-08';
  assert.equal(await run(managedBegin),2);
  assert.deepEqual(states,['season:excluded,eligible','season:pinned,eligible','explicit:pinned,eligible']);
});

test('real loopback landing handler returns physical seasonal projection, zero and unchanged explicit-day dispatch', async (t) => {
  const {createServer}=await import('node:http');
  const {createPublicHomeLandingRouteHandler}=await import('./public-home-landing-handler.js');
  const {createRouteContext}=await import('./routing.js');
  const raw = [...Array.from({length:48},(_,i)=>card('before-'+i)),card('spring'),card('other-city','Санкт-Петербург')];
  const load = createPublicHomeLandingRouteHandler({
    buildHome: async()=>({}),buildHomePreview:async()=>({}),buildLandingsCatalog:async()=>({}),
    invalidateCaches:()=>{},
    buildLanding: async(_slug,_refresh,city,scheduleDay)=>{
      const scoped=scopePublicCatalogSessions(raw,city);
      if(scheduleDay) return { explicit: true, count: 49 };
      const shaped=await selectSeasonalLandingPhysicalCards(scoped,range,async (ids)=>{
        if (city==='moskva') assert.ok(!ids.includes('other-city'));
        return city==='moskva' ? [{id:'S-2027',eventId:'spring',startsAt:'2027-03-08T13:00:00Z',priceFromRub:2027,ticketsVacant:1}] : [];
      });
      const filtered=selectLandingScheduleSessions(shaped);
      return {stats:{events:filtered.matchCount},sessions:filtered.pageSessions};
    },
  });
  const server=createServer((req,res)=>{void Promise.resolve(load(createRouteContext(req,res)))
    .catch(error=>{ res.statusCode=500; res.end(String(error)); });});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const address=server.address();
  assert.ok(address && typeof address==='object');
  const origin='http://127.0.0.1:'+address.port+'/api/public/landings/international-womens-day';
  const m=await fetch(origin+'?city=moskva');
  assert.equal(m.status,200);
  const payload: unknown = await m.json();
  assert.deepEqual(payload && typeof payload==='object' && 'stats' in payload ? payload.stats : undefined,{events:1});
  assert.ok(payload && typeof payload==='object' && 'sessions' in payload && Array.isArray(payload.sessions));
  const first: unknown = payload.sessions[0];
  assert.ok(first && typeof first==='object' && 'upcomingSlots' in first && Array.isArray(first.upcomingSlots));
  const slot: unknown = first.upcomingSlots[0];
  assert.ok(slot && typeof slot==='object' && 'id' in slot);
  assert.equal(slot.id,'S-2027');
  assert.ok('priceFrom' in first);
  assert.equal(first.priceFrom,2027);
  const z=await fetch(origin+'?city=spb');
  assert.equal(z.status,200);
  assert.deepEqual(await z.json(),{stats:{events:0},sessions:[]});
  const dated=await fetch(origin+'?city=moskva&on=2027-03-08');
  assert.equal(dated.headers.get('cache-control'),'no-store');
  assert.deepEqual(await dated.json(),{explicit:true,count:49,scheduleDay:'2027-03-08'});
});
