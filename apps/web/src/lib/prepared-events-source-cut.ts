import { createHash } from 'node:crypto';

export const MAX_EVENTS_SOURCE_WIRE_BYTES = 80 * 1024 * 1024;
export const MAX_EVENTS_SOURCE_ROWS = 480000;
const limits = { E: 262144, O: 100000, P: 8192, H: 100000, L: 8192 } as const;
const digest = /^[a-f0-9]{64}$/;
function need(ok: unknown, label: string): asserts ok {
  if (!ok) throw new Error('Invalid prepared Events source cut: ' + label);
}
function row(s: string): unknown[] {
  const value: unknown = JSON.parse(s);
  need(Array.isArray(value), 'row shape');
  return value;
}
const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128;
const stamp = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) && Number.isFinite(Date.parse(v));
const nullableStamp = (v: unknown) => v === null || stamp(v);
const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');

export function validatePreparedEventsSourceCut(wire: Buffer) {
  need(wire.length > 0 && wire.length <= MAX_EVENTS_SOURCE_WIRE_BYTES, 'byte cap');
  // This parser runs in the isolated producer only, never in the public request path.
  const text = wire.toString('utf8');
  // Reject lossy decoding instead of accepting a replacement character.
  need(Buffer.from(text).equals(wire), 'UTF-8');
  const lines = text.trimEnd().split('\n').map(s => s.endsWith('\r') ? s.slice(0,-1) : s);
  const m = row(lines[0] || '');
  need(m.length === 9 && m[0] === 'M' && id(m[1]) && stamp(m[2])
    && m[3] === 'repeatable read' && m[4] === 'on'
    && typeof m[5] === 'string' && /^[0-9]+$/.test(m[5])
    && typeof m[6] === 'string' && digest.test(m[6])
    && typeof m[8] === 'number', 'transaction metadata');
  const native = row(lines[1] || '');
  need(native.length === 2 && native[0] === 'N' && typeof native[1] === 'string'
    && Buffer.byteLength(native[1]) === m[8] && sha(native[1]) === m[6], 'native R2 SHA/length');
  const dto = JSON.parse(native[1]);
  need(Array.isArray(dto?.sessions) && dto.sessions.length > 0 && dto.sessions.length <= 45000, 'native sessions');
  const targets = new Set<string>();
  for (const card of dto.sessions) {
    if (!['TICKETSCLOUD','TEPLOHOD'].includes(card?.purchaseProvider) || (card.upcomingSlots?.length ?? 0) >= 4) continue;
    for (const key of card.groupEventIds?.length ? card.groupEventIds : [card.id]) {
      need(id(key), 'native event ID'); targets.add(key);
    }
  }
  need(targets.size > 0 && targets.size <= limits.L, 'hydration target bounds');
  need(lines.length <= MAX_EVENTS_SOURCE_ROWS + 4 && lines.at(-1) === 'CUT_COMMITTED', 'commit marker/row cap');
  const tail = row(lines.at(-2) || '');
  need(tail.length === 2 && tail[0] === 'T' && tail[1] === m[1], 'transaction snapshot changed');
  const counts = { E:0,O:0,P:0,H:0,L:0 };
  const eventIds = new Set<string>(), overrideIds = new Set<string>(), pageSlugs = new Set<string>(),
    slotIds = new Set<string>(), linkedIds = new Set<string>();
  const frozen = Date.parse(m[2]);
  for (const line of lines.slice(2,-2)) {
    const v = row(line);
    const [tag,key,a,b,c,d,e,f] = v;
    need(typeof tag === 'string' && Object.hasOwn(counts,tag) && (tag==='P' ? typeof key==='string' && key.length>0 && key.length<=512 : id(key)), 'projection tag/key');
    const k = tag as keyof typeof counts;
    need(++counts[k] <= limits[k], 'projection limit ' + k);
    if(k==='E') {
      need(v.length===4 && typeof a==='string' && a.trim() && stamp(b) && !eventIds.has(key as string),'event projection');
      eventIds.add(key as string);
    } else if(k==='O') {
      need(v.length===3 && stamp(a) && eventIds.has(key as string) && !overrideIds.has(key as string),'override projection');
      overrideIds.add(key as string);
    } else if(k==='P') {
      need(v.length===4 && stamp(a) && stamp(b) && !pageSlugs.has(key as string),'EventPage projection');
      pageSlugs.add(key as string);
    } else if(k==='H') {
      need(v.length===8 && id(a) && targets.has(a) && nullableStamp(b) && nullableStamp(c)
        && (typeof d==='string' || d===null) && e===true && f===null
        && ((typeof b==='string' && Date.parse(b)>=frozen) || (typeof c==='string' && Date.parse(c)>=frozen))
        && !slotIds.has(key as string),'session projection');
      slotIds.add(key as string);
    } else {
      need(v.length===3 && targets.has(key as string) && (typeof a==='string'||a===null) && !linkedIds.has(key as string),'provider projection');
      linkedIds.add(key as string);
    }
  }
  need(Object.values(counts).every(n=>n>0) && linkedIds.size===targets.size,'projection completeness');
  const cut = Buffer.from([lines[0], ...lines.slice(2)].join('\n')+'\n');
  const nativeBytes = Buffer.from(lines.slice(0,2).join('\n')+'\n');
  return { cut, nativeBytes, metadata:{captureAt:m[2],epoch:m[5],dtoSha:m[6],
    snapshot:m[1],counts,wireBytes:wire.length,cutSha:sha(cut),nativeSha:sha(nativeBytes)} };
}
