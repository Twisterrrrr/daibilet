import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { validatePreparedEventsSourceCut } from './prepared-events-source-cut';
const at='2026-12-22T05:00:00.000Z';
const future='2026-12-22T06:00:00.000Z';
const make=()=>{
 const dto=JSON.stringify({sessions:[{id:'a',purchaseProvider:'TICKETSCLOUD',groupEventIds:['a','b'],upcomingSlots:[]} ]});
 return [
  ['M','123:123:',at,'repeatable read','on','17',createHash('sha256').update(dto).digest('hex'),null,Buffer.byteLength(dto)],
  ['N',dto],
  ['E','a','test-a',at],['E','b','test-b',at],
  ['O','a',at],['P','page-a',at,at],
  ['H','slot-a','a',future,null,null,true,null],
  ['L','a','TICKETSCLOUD'],['L','b',null],
  ['T','123:123:'],
 ];
};
const wire=(rows:unknown[][],marker='CUT_COMMITTED')=>Buffer.from(rows.map(x=>JSON.stringify(x)).join('\n')+'\n'+marker+'\n');
test('same-cut native digest, physical projections, committed snapshot validated',()=>{
 const result=validatePreparedEventsSourceCut(wire(make()));
 assert.deepEqual(result.metadata.counts,{E:2,O:1,P:1,H:1,L:2});
 assert.equal(result.metadata.epoch,'17');
 assert(!result.cut.toString().includes('"N"'));
 assert(result.nativeBytes.toString().includes('"N"'));
});
test('unavailable R2 and incomplete transaction rejected',()=>{
 assert.throws(()=>validatePreparedEventsSourceCut(Buffer.from('CUT_REJECTED_NATIVE_BOUND\n')));
 assert.throws(()=>validatePreparedEventsSourceCut(wire(make(),'ROLLBACK')),/commit marker/);
 const rows=make();rows[0][4]='off';assert.throws(()=>validatePreparedEventsSourceCut(wire(rows)),/transaction metadata/);
});
test('source snapshot mismatch or native tampering rejected',()=>{
 const rows=make();rows.at(-1)![1]='124:124:';assert.throws(()=>validatePreparedEventsSourceCut(wire(rows)),/snapshot changed/);
 const damaged=make();damaged[1][1]='{}';assert.throws(()=>validatePreparedEventsSourceCut(wire(damaged)),/native R2/);
});
test('missing provider projection and duplicate event or foreign hydration fail closed',()=>{
 const rows=make();rows.splice(-2,1);assert.throws(()=>validatePreparedEventsSourceCut(wire(rows)),/completeness/);
 const duplicate=make();duplicate.splice(3,0,duplicate[2]);assert.throws(()=>validatePreparedEventsSourceCut(wire(duplicate)),/event projection/);
 const foreign=make();foreign.find(row=>row[0]==='H')![2]='other';assert.throws(()=>validatePreparedEventsSourceCut(wire(foreign)),/session projection/);
});
