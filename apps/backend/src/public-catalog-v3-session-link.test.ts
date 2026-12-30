import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';

const dsn = URL.parse(process.env.DATABASE_URL || '');
const disposable = process.env.NODE_ENV === 'test' && dsn?.hostname === '127.0.0.1' && dsn.pathname === '/fixture_catalog_v3';

test('real SQL -> read-only V3 capture -> mapper keeps TC physical slot, TEP parent and absent identity distinct',
  {skip: !disposable}, async () => {
  const {prisma,disconnectPrisma}=await import('@daibilet/db');
  const {captureNativeEventsFromTransaction}=await import('./public-catalog.dto.js');
  const key='fixture-v3-'+randomUUID(), cityId=key+'-city', tcId=key+'-tc', tepId=key+'-tep';
  const tcSlots=[key+'-slot-a',key+'-slot-b',key+'-slot-missing'], tepSlot=key+'-tep-slot';
  const tcParent=key+'-tc-parent', tcOwn=[key+'-tc-id-a',key+'-tc-id-b'], tepParent='987654321';
  const oldToken=process.env.TICKETSCLOUD_WIDGET_TOKEN;
  process.env.TICKETSCLOUD_WIDGET_TOKEN='fixture-widget-token';
  const t=Date.now()+7*86400000;
  try {
    const tc=await prisma.source.upsert({where:{code:'TICKETSCLOUD'},update:{},create:{code:'TICKETSCLOUD',name:'Ticketscloud'}});
    const tep=await prisma.source.upsert({where:{code:'TEPLOHOD'},update:{},create:{code:'TEPLOHOD',name:'Teplohod'}});
    await prisma.city.create({data:{id:cityId,slug:key+'-moscow',title:'\u041c\u043e\u0441\u043a\u0432\u0430',isDestination:true}});
    await prisma.event.createMany({data:[tcId,tepId].map(id=>({id,slug:id,title:id,kind:'RECURRING',status:'READY',sourceStatus:'PUBLIC',primaryCityId:cityId}))});
    await prisma.eventSourceLink.createMany({data:[{eventId:tcId,sourceId:tc.id,externalId:tcParent},{eventId:tepId,sourceId:tep.id,externalId:tepParent}]});
    await prisma.eventOffer.createMany({data:[
      {id:tcId+'-offer',eventId:tcId,sourceCode:'TICKETSCLOUD',priceRub:501,widgetUrl:'https://ticketscloud.com/v1/widgets/common?event=wrong-parent'},
      {id:tepId+'-offer',eventId:tepId,sourceCode:'TEPLOHOD',priceRub:502,widgetUrl:'https://teplohod.info/event/111'},
    ]});
    await prisma.eventSession.createMany({data:[
      ...tcSlots.map((id,i)=>({id,eventId:tcId,startsAt:new Date(t+i*3600000),sourceStatus:'PUBLIC'})),
      {id:tepSlot,eventId:tepId,startsAt:new Date(t),sourceStatus:'PUBLIC'},
    ]});
    await prisma.providerLink.createMany({data:[
      ...tcSlots.slice(0,2).map((sessionId,i)=>({sourceId:tc.id,entityKind:'SESSION' as const,sessionId,externalId:tcOwn[i]!,externalParentId:tcParent})),
      {sourceId:tep.id,entityKind:'SESSION',sessionId:tepSlot,externalId:key+'-tep-schedule',externalParentId:tepParent},
    ]});
    const cut=await prisma.$transaction(async tx=>{
      await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
      const [before]=await tx.$queryRawUnsafe<{snapshot:string;nowMs:bigint}[]>('select txid_current_snapshot()::text as snapshot, floor(extract(epoch from transaction_timestamp())*1000)::bigint as "nowMs"');
      const result=await captureNativeEventsFromTransaction(tx,Number(before!.nowMs));
      const [after]=await tx.$queryRawUnsafe<{snapshot:string;nowMs:bigint}[]>('select txid_current_snapshot()::text as snapshot, floor(extract(epoch from transaction_timestamp())*1000)::bigint as "nowMs"');
      assert.deepEqual(before,after);
      return result;
    },{isolationLevel:'RepeatableRead',timeout:60_000});
    const tcCard=cut.sessions.find(row=>row.id===tcId),tepCard=cut.sessions.find(row=>row.id===tepId);
    assert.ok(tcCard);assert.ok(tepCard);
    assert.deepEqual(tcCard.upcomingSlots?.map(slot=>slot.id),tcSlots);
    assert.deepEqual(tcCard.upcomingSlots?.map(slot=>slot.purchaseUrl?new URL(slot.purchaseUrl).searchParams.get('event'):null),[...tcOwn,null]);
    assert.equal(tepCard.upcomingSlots?.[0]?.id,tepSlot);
    assert.equal(new URL(tepCard.upcomingSlots?.[0]?.purchaseUrl || '').searchParams.get('event_id'),tepParent);
    assert.equal(tcCard.sessionCount,3);
    assert.equal(cut.commercialOffers.filter(row=>row.eventId===tcId||row.eventId===tepId).length,2);
  } finally {
    // This test is guarded to the explicit one-use loopback database only.
    await prisma.providerLink.deleteMany({where:{sessionId:{in:[...tcSlots,tepSlot]}}});
    await prisma.eventOffer.deleteMany({where:{eventId:{in:[tcId,tepId]}}});
    await prisma.eventSourceLink.deleteMany({where:{eventId:{in:[tcId,tepId]}}});
    await prisma.eventSession.deleteMany({where:{eventId:{in:[tcId,tepId]}}});
    await prisma.event.deleteMany({where:{id:{in:[tcId,tepId]}}});
    await prisma.city.deleteMany({where:{id:cityId}});
    if(oldToken===undefined)delete process.env.TICKETSCLOUD_WIDGET_TOKEN;else process.env.TICKETSCLOUD_WIDGET_TOKEN=oldToken;
    await disconnectPrisma();
  }
});
