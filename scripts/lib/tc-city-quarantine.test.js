const {test}=require('node:test');
const assert=require('node:assert/strict');
const {lookupUnnamedTicketscloudCity:check}=require('./tc-city-resolve');
test('missing provider city reference does not attempt INSERT and is quarantined',async()=>{
 const calls=[];const db={query:async(sql,p)=>{calls.push([sql,p]);return {rows:[]};}};
 const m=new Map();
 assert.deepEqual(await check(db,'city_fixture','   ',m),{skip:true,cityId:null});
 assert.deepEqual(await check(db,'city_fixture',undefined,m),{skip:true,cityId:null});
 assert.equal(calls.length,1);assert.match(calls[0][0],/^select id.*for key share$/);
});
test('unnamed city with known exact PK is permitted; no lookup for complete or missing references',async()=>{
 let calls=0;const db={query:async()=>{calls++;return {rows:[{id:'city_known'}]};}};const m=new Map();
 assert.deepEqual(await check(db,'city_known',null,m),{skip:false,cityId:'city_known'});
 assert.deepEqual(await check(db,'city_named','Real name',m),{skip:false,cityId:null});
 assert.deepEqual(await check(db,null,null,m),{skip:false,cityId:null});
 assert.equal(calls,1);
});
