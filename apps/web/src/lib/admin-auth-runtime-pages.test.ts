import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
for (const route of ['forgot-password','reset-password','security/mfa','login/mfa']) {
  test('runtime-only owner auth page: '+route,()=>{
    const file=path.join(webRoot,'app','(admin-auth)','admin',route,'page.tsx');
    const src=fs.readFileSync(file,'utf8');
    assert.match(src,/export const dynamic\s*=\s*['"]force-dynamic['"]/,
      'Do not prerender a credential/config dependent page to cached 404');
  });
}
