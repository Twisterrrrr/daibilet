import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { audit, statusContext, verifiedApproval } from './repository-hygiene.mjs';

const existing = ['scripts/helpers/read.ts', 'data/geo/city.json', 'docs/runbooks/deploy.md',
 'apps/web/src/lib/date.ts', 'docs/adr/README.md', 'docs/api/README.md', 'docs/Tasktracker.md',
 'docs/roadmap-2026-10.md', 'docs/seo/roadmap-2026-09-29.md', 'docs/seo/README.md',
 'package.json', '.gitignore', '.github/workflows/test.yml', 'scripts/repository-hygiene.mjs'];
const check = (name, status = 'A', approved = false) => audit({ existing, changes: [{path:name,status}], approved });

test('duplicate tracker paths anywhere, with exact existing canonical exceptions', () => {
 for (const p of ['scripts/TODO.md','data/geo/tAsKtRaCkEr.json','apps/web/src/lib/dev-status.txt','docs/runbooks/API-ROADMAP.md']) {
   assert.ok(check(p).some(x => /registry/.test(x.reason)), p);
 }
 assert.deepEqual(check('docs/Tasktracker.md','M'),[]);
 assert.deepEqual(check('docs/roadmap-2026-10.md','M'),[]);
 assert.deepEqual(check('docs/seo/roadmap-2026-09-29.md','M'),[]);
});

test('reject dated or temporary outputs at every depth and normalize case', () => {
 for (const p of ['data/report-2026-12-07.csv','docs/runbooks/2026-12-07-audit.md','scripts/temp-output.json',
  'data/nested/reports/20261207/metrics.csv','apps/web/src/lib/ERROR.LOG','apps/web/src/lib/incident.json.BAK',
  'apps/web/src/lib/date-v2.ts','x/y/z/final-final.md','content/articles/аудит_2026.12.07.csv']) {
  assert.ok(check(p).some(x => /temporary/.test(x.reason)),p);
 }
});

test('legitimate files in approved directories do not require declarations', () => {
 for (const p of ['scripts/helpers/validate-feed.ts','data/geo/new-city.json','docs/runbooks/database.md',
  'docs/adr/2026-12-07-voucher-ownership.md','docs/api/order-status.md','apps/web/src/lib/generated-status.ts',
  'apps/web/src/lib/catalog-v2.ts']) assert.deepEqual(check(p), [],p);
});

test('structural approval comes from trusted review, not a URL in another changed file', () => {
 let errors = audit({existing,changes:[{path:'docs/runbooks/new/policy.md',status:'A'},
   {path:'docs/Tasktracker.md',status:'M',body:'<!-- owner: https://github.com/Twisterrrrr/daibilet/issues/123 -->'}]});
 assert.ok(errors.some(x => /new directory/.test(x.reason)));
 assert.deepEqual(check('docs/runbooks/new/policy.md','A',true),[]);
 assert.ok(check('data/report-2026-12-07.csv','A',true).some(x => /temporary/.test(x.reason)));
});

test('protected file modification, removal, and rename source cannot authorize themselves', () => {
 for (const p of ['scripts/repository-hygiene.mjs','scripts/pre-commit','.github/workflows/test.yml',
   '.github/repository-hygiene.json','apps/web/AGENTS.md','foo/.gitignore','nested/.cursor/rules/change.mdc',
   '.GiThUb/CODEOWNERS']) {
  for (const kind of ['A','M','D','T']) assert.ok(check(p,kind).some(x => /protected/.test(x.reason)),p);
 }
 assert.deepEqual(check('scripts/repository-hygiene.mjs','M',true),[]);
});

test('credential files and non-portable names are denied, even with review', () => {
 assert.ok(check('data/geo/.env.local','A',true).some(x => /credential/.test(x.reason)));
 assert.ok(check('docs/runbooks/COM1.md','A',true).some(x => /non-portable/.test(x.reason)));
 assert.deepEqual(check('.env.example','M'),[]);
});

test('GitHub approval must be independent, exact-head, latest non-dismissed and by stable ID', () => {
 const head='a'.repeat(40), other='b'.repeat(40);
 const row={id:1,user:{id:42,type:'User'},state:'APPROVED',commit_id:head};
 const run=(reviews, authorId=15)=>verifiedApproval({reviews,authorId,allowedReviewerIds:[42],head});
 assert.equal(run([row]),true);
 assert.equal(run([row],42),false);
 assert.equal(run([{...row,commit_id:other}]),false);
 assert.equal(run([{...row,user:{id:43,type:'User',login:'Owner'}}]),false);
 assert.equal(run([row,{...row,id:2,state:'DISMISSED'}]),false);
 assert.equal(run([row,{...row,id:2,state:'CHANGES_REQUESTED'}]),false);
 assert.equal(run([row,{...row,id:2,state:'COMMENTED'}]),true);
});

test('pilot head status cannot satisfy the canonical branch context', () => {
 assert.equal(statusContext('feat/next-monorepo'),'repository-hygiene');
 assert.equal(statusContext('hygiene-pilot/v21-base'),'repository-hygiene-pilot');
 for (const branch of ['main','master','refs/heads/feat/next-monorepo','hygiene-pilot/rogue','__proto__']) {
  assert.equal(statusContext(branch),null);
 }
});

function fixture(t) {
 const parent = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
 // The Windows implementation task uses its agreed external scratch; production
 // repository tests run in the OS temporary area outside the checkout.
 const root = fs.mkdtempSync(path.join(process.env.HYGIENE_TEST_SCRATCH || tmpdir(),'hygiene-fixture-'));
 t.after(() => fs.rmSync(root,{recursive:true,force:true}));
 const git = (...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const put = (p,v='fixture')=>{ fs.mkdirSync(path.dirname(path.join(root,p)),{recursive:true}); fs.writeFileSync(path.join(root,p),v); };
 git('init','-q'); git('config','user.name','Fixture'); git('config','user.email','fixture@example.invalid');
 git('config','core.hooksPath',path.join(root,'no-hooks'));
 for (const p of ['scripts/helpers/read.ts','data/geo/city.json','.gitignore','docs/Tasktracker.md']) put(p,p==='.gitignore'?'*.log\n':'fixture');
 git('add','.'); git('commit','-qm','base');
 const script=path.join(parent,'scripts/repository-hygiene.mjs');
 const call=(...args)=>spawnSync(process.execPath,[script,...args],{cwd:root,encoding:'utf8'});
 return {root,git,put,call};
}
test('staged path and exact-head range reject a commit made with --no-verify', t => {
 const {git,put,call}=fixture(t);
 const base=git('rev-parse','HEAD');
 put('scripts/TODO.md'); git('add','scripts/TODO.md');
 assert.equal(call('--staged').status,1);
 git('commit','--no-verify','-qm','bypassed local hook');
 const result=call('--range',base,git('rev-parse','HEAD'));
 assert.equal(result.status,1,result.stderr);
 assert.match(result.stderr,/duplicate task registry/);
});
test('staged rename from protected path is blocked even when destination is ordinary', t => {
 const {git,call}=fixture(t);
 git('mv','.gitignore','docs/old-ignore.txt');
 const result=call('--staged');
 assert.equal(result.status,1,result.stderr);
 assert.match(result.stderr,/"\.gitignore": protected path/);
});
test('local scan ignores credentials and build output, not artifacts hidden by gitignore', t => {
 const {put,call}=fixture(t);
 put('scripts/test.log'); put('apps/web/node_modules/module/a.log'); put('apps/web/.next/a.log');
 put('var/cache/job.log'); put('.env.local'); put('docs/notes-2026-12-07-audit.md');
 const result=call('--local');
 assert.equal(result.status,1,result.stderr);
 assert.match(result.stderr,/scripts\/test\.log/);
 assert.match(result.stderr,/notes-2026-12-07-audit/);
 assert.doesNotMatch(result.stderr,/node_modules|\.next|var\/cache|\.env/);
});
