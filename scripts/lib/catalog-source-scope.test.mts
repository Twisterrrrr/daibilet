import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCatalogSourceScope, requireCatalogSourceScope, catalogScopeSources, assertCatalogScopeDto } from './catalog-source-scope.mts';
import { assertSourceCut } from '../capture-spb-same-snapshot.mts';
import { validateSourceProofs, type CompletedCutProof } from '../build-spb-completed-cut.mts';

const now=Date.now(), builtAt=now-100, startedAt=builtAt-2000, finishedAt=builtAt-1000;
const p={source:'ticketscloud' as const,runId:'tc',mode:'FULL' as const,status:'SUCCESS' as const,complete:true as const,rejected:0 as const,startedAt,finishedAt,sourceCount:42,importedCount:42,acquisitionSha256:'a'.repeat(64)};
const runs:Parameters<typeof assertSourceCut>[0]=[{id:'tc',sourceId:'src_ticketscloud',status:'SUCCESS',mode:'catalog JSON upsert import',startedAt:new Date(startedAt),finishedAt:new Date(finishedAt),stats:{acquisition:{mode:'FULL_STREAM_OBSERVED',sourceCount:42,acquisitionSha256:p.acquisitionSha256},importedEvents:42,partial:false,rejectedCount:0}}];
test('no implicit TC-only if provider missing; both match independently configured declaration',()=>{
 assert.equal(parseCatalogSourceScope(undefined),'ALL');
 assert.deepEqual(catalogScopeSources('ALL'),['ticketscloud','teplohod']);
 assert.throws(()=>requireCatalogSourceScope('ALL','TC_ONLY'),/SCOPE_MISMATCH/);
 assert.throws(()=>requireCatalogSourceScope('TC_ONLY',undefined),/SCOPE_MISMATCH/);
 assert.throws(()=>parseCatalogSourceScope('whatever'),/SCOPE_INVALID/);
 assert.doesNotThrow(()=>requireCatalogSourceScope('TC_ONLY','TC_ONLY'));
});
test('TC-only capture admits exact successful complete acquisition but not missing/partial/stale proof',()=>{
 assert.throws(()=>assertSourceCut(runs,[p],builtAt,60_000),/SOURCE_CUT/);
 assert.doesNotThrow(()=>assertSourceCut(runs,[p],builtAt,60_000,'TC_ONLY'));
 for(const bad of [{...runs[0],status:'FAILED'},{...runs[0],stats:{...runs[0].stats,partial:true}},{...runs[0],stats:{...runs[0].stats,acquisition:{...runs[0].stats.acquisition,sourceCount:41}}}])
    assert.throws(()=>assertSourceCut([bad],[p],builtAt,60_000,'TC_ONLY'),/SOURCE_CUT/);
 assert.throws(()=>assertSourceCut(runs,[p],builtAt,100,'TC_ONLY'),/SOURCE_CUT/);
});
test('packager requires TC-only manifest and operator scope, and exact complete acquisition',()=>{
 const proof={builtAt,sourceScope:'TC_ONLY',sourceProofs:[p],placesCounts:{moskva:1},cutDigest:'b'.repeat(64),eventsNativeSha256:'b'.repeat(64),media:{cutDigest:'b'.repeat(64)}} as CompletedCutProof;
 assert.doesNotThrow(()=>validateSourceProofs(proof,'moskva',now,60_000,'TC_ONLY'));
 assert.throws(()=>validateSourceProofs(proof,'moskva',now,60_000),/SCOPE_MISMATCH/);
 assert.throws(()=>validateSourceProofs({...proof,sourceScope:undefined},'moskva',now,60_000,'TC_ONLY'),/SCOPE_MISMATCH/);
 assert.throws(()=>validateSourceProofs({...proof,sourceProofs:[{...p,importedCount:41}]},'moskva',now,60_000,'TC_ONLY'),/SOURCE_INCOMPLETE/);
});
test('TC-only native payload rejects foreign or missing offer and foreign purchase provider',()=>{
 const row={offerSourceCode:'TICKETSCLOUD',purchaseProvider:'TICKETSCLOUD',upcomingSlots:[{purchaseProvider:'TICKETSCLOUD'}]};
 assert.doesNotThrow(()=>assertCatalogScopeDto({sessions:[row]},'TC_ONLY'));
 for(const bad of [{...row,offerSourceCode:'TEPLOHOD'},{...row,offerSourceCode:null},{...row,purchaseProvider:'TEPLOHOD'},{...row,upcomingSlots:[{purchaseProvider:'TEPLOHOD'}]}])
   assert.throws(()=>assertCatalogScopeDto({sessions:[bad]},'TC_ONLY'),/TC_ONLY_FOREIGN/);
 assert.doesNotThrow(()=>assertCatalogScopeDto({sessions:[{offerSourceCode:'TEPLOHOD'}]},'ALL'));
});

test('TC-only rejects foreign action URLs even under a truthful TC label',()=>{
 const tc='https://ticketscloud.com/v1/widgets/common?event=tc-id&token=fixture';
 const tep='https://account.teplohod.info/order/event-order?event_id=tep-id';
 const row={offerSourceCode:'TICKETSCLOUD',purchaseProvider:'TICKETSCLOUD',purchaseUrl:tc,widgetUrl:tc,upcomingSlots:[{purchaseUrl:tc}]};
 assert.doesNotThrow(()=>assertCatalogScopeDto({sessions:[row]},'TC_ONLY'));
 for(const bad of [{...row,purchaseUrl:tep},{...row,widgetUrl:tep},{...row,deeplinkUrl:tep},{...row,upcomingSlots:[{purchaseUrl:tep}]},{...row,purchaseUrl:'https://ticketscloud.com.evil.test/v1/widgets/common?event=tc-id'},{...row,purchaseUrl:'https://ticketscloud.com/other?event=tc-id'},{...row,purchaseUrl:'https://ticketscloud.com/v1/widgets/common'}])
   assert.throws(()=>assertCatalogScopeDto({sessions:[bad]},'TC_ONLY'),/TC_ONLY_FOREIGN_ACTION/);
});

test('TC-only URL syntax matches authoritative native SQL boundaries',()=>{
 const accepted='https://ticketscloud.com/v1/widgets/common?token=fixture&event=abc_12-xyz';
 const row={offerSourceCode:'TICKETSCLOUD',purchaseProvider:'TICKETSCLOUD',purchaseUrl:accepted};
 assert.doesNotThrow(()=>assertCatalogScopeDto({sessions:[row]},'TC_ONLY'));
 for(const url of [accepted+'&event=duplicate',accepted+'#fragment',
  accepted.replace('ticketscloud.com','ticketscloud.org'),accepted.replace('abc_12-xyz','%20'),
  accepted.replace('abc_12-xyz','abc%2D12'),accepted.replace('abc_12-xyz','abc 12'),
  accepted+'\n',accepted+'&extra='+'a'.repeat(4096)])
    assert.throws(()=>assertCatalogScopeDto({sessions:[{...row,purchaseUrl:url}]},'TC_ONLY'),/TC_ONLY_FOREIGN_ACTION/);
});
