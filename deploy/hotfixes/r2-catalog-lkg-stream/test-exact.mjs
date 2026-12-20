import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';

const src = await fs.promises.readFile(process.argv[2], 'utf8');
const from = src.indexOf('async function saveCommittedStageRow(');
const to = src.indexOf('\nclass PointerReaderPolicyError', from);
assert.ok(from >= 0 && to > from);
const save = (overrides = fs.promises) => new Function('fs', 'path', 'randomUUID',
  stripTypeScriptTypes(src.slice(from, to)) + '\nreturn saveCommittedStageRow;'
)({promises: overrides}, path, randomUUID);
const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'catalog-lkg-check-'));
const target = path.join(dir, 'pg-committed-lkg.json');
const sha = value => createHash('sha256').update(value).digest('hex');
const row = (epoch, dto) => ({epoch, dto, checksum: sha(dto)});
try {
  const previous = row(1n, '["old"]');
  await save()(target, previous);
  const original = await fs.promises.readFile(target, 'utf8');
  const block = 'x'.repeat(131071) + '🐾' + '\u0000"\\\n' + '\ud800' + 'x' + '\udc00ж';
  for (const dto of ['', block, block.repeat(184)]) {
    const current = row(2n, dto);
    await save()(target, current);
    assert.equal(await fs.promises.readFile(target, 'utf8'), JSON.stringify({...current, epoch:'2'}));
  }
  await save()(target, previous);
  let writes = 0;
  const failingFs = {...fs.promises, open: async (...args) => {
    const fd = await fs.promises.open(...args);
    if (args[1] !== 'wx') return fd;
    return {writeFile: async (...data) => {
      if (++writes === 3) throw new Error('fixture write failure');
      return fd.writeFile(...data);
    }, sync: () => fd.sync(), close: () => fd.close()};
  }};
  await assert.rejects(save(failingFs)(target, row(3n, block)), /fixture write failure/);
  assert.equal(await fs.promises.readFile(target, 'utf8'), original);
  assert.deepEqual(await fs.promises.readdir(dir), ['pg-committed-lkg.json']);
  console.log('PASS: empty/Unicode/24 MiB byte parity; previous reserve intact after partial write');
} finally {
  await fs.promises.unlink(target).catch(() => {});
  await fs.promises.rmdir(dir);
}
