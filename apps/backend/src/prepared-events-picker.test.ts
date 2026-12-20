import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { buildPublicDestinationRowsFromSessions } from './public-destination.js';
import { buildPreparedEventsPicker } from './prepared-events-picker-producer.js';
import { PICKER_MAX_BYTES, validatePreparedPickerArtifact } from './prepared-events-picker-contract.js';
import type { PublicSessionDto } from './types/public.js';

const builtAtMs = 1_766_000_000_000;
const clock = { nowMs: builtAtMs + 50, maxAgeMs: 100 };
const fixtures = [
  ...Array.from({ length: 3 }, (_, i) => ({
    id: `moscow-${i}`, city: 'Москва', cityId: 'c-moscow', sourceCitySlug: 'moskva',
    destination: 'Москва', category: 'Концерты', venueId: 'v-moscow', landingSlugs: ['new-year'],
  })),
  {
    id: 'spb-0', city: 'Санкт-Петербург', cityId: 'c-spb', sourceCitySlug: 'санкт-петербург',
    destination: 'Санкт-Петербург', category: 'Экскурсии', venueId: 'v-spb', landingSlugs: [],
  },
  {
    id: 'region-0', city: 'Всеволожск', cityId: 'c-v', sourceCitySlug: 'vsevolozhsk',
    destination: 'Ленинградская область', category: 'Экскурсии', venueId: 'v-lo', landingSlugs: [],
  },
];
function source(sessions: unknown[] = fixtures, version = 3) {
  const bytes = Buffer.from(JSON.stringify({version, builtAt: builtAtMs, sessions}));
  const identity = { id: 'approved-fixture-r2-1', sourceSha256: createHash('sha256').update(bytes).digest('hex'), builtAtMs };
  return { bytes, identity };
}
function accepted() {
  const input = source();
  const output = buildPreparedEventsPicker(input.bytes, input.identity, clock);
  assert.equal(output.status, 'ready');
  return { ...input, output };
}

test('deterministic bytes and exact destination order, gates, venue/count parity; explicit scope versus URL', () => {
  const {bytes,identity,output} = accepted();
  const official = buildPublicDestinationRowsFromSessions(fixtures as PublicSessionDto[]);
  const decoded = validatePreparedPickerArtifact(output.bytes, identity, clock);
  assert.equal(decoded.status, 'ready');
  assert.deepEqual(decoded.value.rows.map(({legacyScopeName,...rest}) => ({...rest,name:legacyScopeName})),
    official.map(({id,slug,sourceSlug,name,type,events,venues}) => ({id,slug,sourceSlug,name,type,events,venues})));
  assert(decoded.value.rows.some(r => r.type === 'region'));
  assert(decoded.value.rows.some(r => r.sourceSlug === 'санкт-петербург'));
  assert(decoded.value.rows.every(r => r.slug !== r.legacyScopeName));
  assert.deepEqual(buildPreparedEventsPicker(bytes, identity, clock), output);
  assert(!output.bytes.includes('new-year'));
});

test('producer cannot mint another generation from wrong hash or clock, or succeed on empty data', () => {
  const {bytes,identity} = source();
  assert.deepEqual(buildPreparedEventsPicker(bytes, {...identity,sourceSha256:'a'.repeat(64)}, clock),
    {status:'not-ready',reason:'identity'});
  assert.deepEqual(buildPreparedEventsPicker(bytes, {...identity,builtAtMs:builtAtMs-1}, clock),
    {status:'not-ready',reason:'identity'});
  assert.deepEqual(buildPreparedEventsPicker(bytes, identity, {...clock,nowMs:builtAtMs+101}), {status:'not-ready',reason:'stale'});
  const empty=source([]);
  assert.deepEqual(buildPreparedEventsPicker(empty.bytes, empty.identity, clock), {status:'not-ready',reason:'empty'});
  const old=source(fixtures, 2);
  assert.deepEqual(buildPreparedEventsPicker(old.bytes,old.identity,clock), {status:'not-ready',reason:'invalid'});
});

test('reader rejects missing, oversize, malformed, wrong generation, stale, future, extra data and collisions', () => {
  const {identity,output}=accepted();
  const validate=(bytes: Uint8Array|null, id = identity, c = clock) => validatePreparedPickerArtifact(bytes,id,c);
  const bytes = (v: unknown) => Buffer.from(JSON.stringify(v));
  const artifact = () => JSON.parse(output.bytes.toString('utf8'));
  assert.deepEqual(validate(null),{status:'not-ready',reason:'missing'});
  assert.deepEqual(validate(Buffer.alloc(PICKER_MAX_BYTES+1)),{status:'not-ready',reason:'size'});
  assert.deepEqual(validate(Buffer.from([0xff])),{status:'not-ready',reason:'invalid'});
  assert.deepEqual(validate(Buffer.from('{')),{status:'not-ready',reason:'invalid'});
  assert.deepEqual(validate(output.bytes,{...identity,id:'other'}),{status:'not-ready',reason:'identity'});
  assert.deepEqual(validate(output.bytes,{...identity,sourceSha256:'b'.repeat(64)}),{status:'not-ready',reason:'identity'});
  assert.deepEqual(validate(output.bytes,identity,{...clock,nowMs:builtAtMs-1}),{status:'not-ready',reason:'stale'});
  assert.deepEqual(validate(output.bytes,identity,{...clock,nowMs:builtAtMs+101}),{status:'not-ready',reason:'stale'});
  assert.deepEqual(validate(bytes({...artifact(),rows:[]})),{status:'not-ready',reason:'empty'});
  const raw = artifact();
  raw.rows[0].content = { internal: true };
  assert.deepEqual(validate(bytes(raw)),{status:'not-ready',reason:'invalid'});
  const duplicate = artifact();
  duplicate.rows[1].sourceSlug = duplicate.rows[0].slug;
  assert.deepEqual(validate(bytes(duplicate)),{status:'not-ready',reason:'invalid'});
  const wrongScope = artifact();
  wrongScope.rows[0].legacyScopeName = wrongScope.rows[0].slug;
  assert.deepEqual(validate(bytes(wrongScope)),{status:'not-ready',reason:'invalid'});
});
