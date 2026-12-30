import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createValidatedHandler } from './validated-handler.js';
import { readAdminActor, type AdminActor } from './admin-session.js';
import type { AdminAuthConfig } from './auth.js';

const basic: AdminAuthConfig = { email: 'test@example.invalid', password: 'synthetic-fixture-only', passwordHash: '', realm: 'fixture', requireAuth: true };
const header = 'Basic ' + Buffer.from(basic.email + ':' + basic.password).toString('base64');
const actor = (roles: string[]): AdminActor => ({ userId: 'fixture-user', displayName: 'Fixture', email: 'test@example.invalid', roles, permissionEpoch: 1, sessionId: 'fixture-session' });
async function run(method: string, url: string, opts: { actor?: AdminActor | null, basic?: boolean, configured?: boolean, strict?: boolean, noResolver?: boolean, origin?: string | null, noExpectedOrigin?: boolean } = {}) {
  const request = { method, url, headers: { host: '127.0.0.1', ...(opts.origin === null ? {} : { origin: opts.origin ?? 'https://staff.example.invalid' }), ...(opts.basic === false ? {} : { authorization: header }) } } as IncomingMessage;
  let status = 0, headers: Record<string, string> = {}, body = '', called = 0, resolves = 0;
  const response = { writableEnded: false, headersSent: false, writeHead(code: number, h: Record<string, string>) { status = code; headers = h; this.headersSent = true; return this; }, end(value?: string) { body = value ?? ''; this.writableEnded = true; return this; } };
  const handler = createValidatedHandler((req, res) => { called++; assert.equal(readAdminActor(req)?.userId ?? null, opts.actor?.userId ?? null); res.writeHead(204); res.end(); }, {
    ...(opts.configured === false ? {} : { adminAuth: basic }),
    ...(opts.noResolver ? {} : { resolveAdminActor: async () => { resolves++; return opts.actor ?? null; } }),
    staffEditorialOnly: opts.strict !== false,
    ...(opts.noExpectedOrigin ? {} : { staffEditorialOrigin: 'https://staff.example.invalid' })
  });
  await handler(request, response as unknown as ServerResponse);
  return { status, headers, body, called, resolves };
}
const base = '/api/admin/rewrite-queue';
test('Basic still required before session resolution', async () => {
  const r = await run('GET', base, { actor: actor(['COPYWRITER']), basic: false });
  assert.equal(r.status, 401); assert.equal(r.called, 0); assert.equal(r.resolves, 0);
});
test('strict mode cannot run with disabled or missing auth configuration', async () => {
  const r = await run('GET', base, { actor: actor(['COPYWRITER']), configured: false });
  assert.equal(r.status, 401); assert.equal(r.called, 0);
});
test('missing resolver or active actor denies before legacy', async () => {
  for (const opts of [{noResolver:true},{actor:null},{actor:{...actor(['COPYWRITER']),sessionId:''}}]) {
    const r = await run('GET',base,opts); assert.equal(r.status,401); assert.equal(r.called,0); assert.equal(r.headers['cache-control'],'no-store');
  }
});
test('copywriter admitted once to permitted paths, denied publication', async () => {
  for (const [method,path] of [['GET',base],['POST',base+'/generate'],['POST',base+'/id/approve'],['POST',base+'/id/reject']]) {
    const r=await run(method!,path!,{actor:actor(['COPYWRITER'])});assert.equal(r.status,204);assert.equal(r.called,1);assert.equal(r.resolves,1);
  }
  const r=await run('POST',base+'/id/publish',{actor:actor(['COPYWRITER'])});assert.equal(r.status,403);assert.equal(r.called,0);
});
test('editor can publish, unrelated protected routes remain denied', async () => {
  const a=actor(['CATALOG_EDITOR']);assert.equal((await run('POST',base+'/id/publish',{actor:a})).status,204);
  for (const path of ['/api/admin/orders','/api/admin/finance','/api/admin/staff','/api/v1/tc','/api/db/events',base+'/id/publish/']) {
    const r=await run('POST',path,{actor:a});assert.equal(r.status,403);assert.equal(r.called,0);
  }
});
test('legacy behavior is unchanged when strict mode not selected', async () => {
  const r=await run('GET',base,{strict:false});assert.equal(r.status,204);assert.equal(r.called,1);
});

test('staff mutations fail closed without exact configured trusted origin', async () => {
  for (const opts of [{origin:null},{origin:'null'},{origin:'https://other.example.invalid'},{noExpectedOrigin:true}]) {
    const r=await run('POST',base+'/id/approve',{actor:actor(['COPYWRITER']),...opts});
    assert.equal(r.status,403);assert.equal(r.called,0);
  }
  const r=await run('GET',base,{actor:actor(['COPYWRITER']),origin:null});
  assert.equal(r.status,204);
});

test('privileged owner session remains isolated until MFA parity; owner Basic behavior unchanged', async () => {
  const r=await run('GET',base,{actor:actor(['SUPERADMIN'])});assert.equal(r.status,403);assert.equal(r.called,0);
  const legacy=await run('GET',base,{strict:false});assert.equal(legacy.status,204);assert.equal(legacy.called,1);
});
