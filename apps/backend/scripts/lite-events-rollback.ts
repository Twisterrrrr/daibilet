/**
 * DAIBILET Lite (Events read path): roll the pointer back to the previous
 * generation. Used when a freshly published generation must be withdrawn.
 *
 * Usage: tsx scripts/lite-events-rollback.ts [--dir <lite-events-dir>]
 */
import path from 'node:path';
import { parseArgs } from 'node:util';
import { readLiteEventsPointer, rollbackLiteEventsGeneration } from '../src/lite-events-generation.js';
import { resolveLiteEventsDir } from '../src/lite-events-service.js';

const { values } = parseArgs({ options: { dir: { type: 'string' } } });
const dir = path.resolve(values.dir ?? resolveLiteEventsDir());
const before = readLiteEventsPointer(dir);
const result = rollbackLiteEventsGeneration(dir);
console.log(JSON.stringify({
  event: 'lite_events_generation_rolled_back',
  dir,
  fromSequence: before?.current?.sequence ?? null,
  toSequence: result.restored.sequence,
  manifestSha256: result.restored.manifestSha256,
}));
