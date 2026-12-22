/**
 * DAIBILET Lite: publication child process (audit/test helper).
 *
 * Publishes one fixture generation into `--dir` so the parent test can race
 * several real OS processes against `publisher.lock`. `--sequence next` claims
 * the next sequence after the pointer watermark (and retries while another
 * publisher holds the lock), `--sequence <n>` publishes exactly `n`.
 *
 * Prints one JSON line: { ok, sequence, code }.
 */
import { parseArgs } from 'node:util';
import { publishLiteEventsGeneration, readLiteEventsPointer, LiteEventsGenerationError } from '../src/lite-events-generation.js';
import { buildLiteEventsFixtureSessions } from '../src/lite-events-fixture.js';
import { buildLiteEventsProjection } from '../src/lite-events-projection.js';

const { values } = parseArgs({
  options: {
    dir: { type: 'string' },
    sequence: { type: 'string', default: 'next' },
    attempts: { type: 'string', default: '40' },
    tag: { type: 'string', default: 'child' },
  },
});

const dir = values.dir ?? '';
const attempts = Math.max(1, Number(values.attempts ?? 40) || 40);
const baseSessions = buildLiteEventsFixtureSessions();

function watermark(): number {
  const pointer = readLiteEventsPointer(dir);
  return Math.max(pointer?.current?.sequence ?? 0, pointer?.previous?.sequence ?? 0);
}

function buildFiles(sequence: number, tag: string) {
  const sessions = baseSessions.map((session) => ({ ...session, title: `${session.title} ${tag}` }));
  return buildLiteEventsProjection({ sessions, sequence, sourceBuiltAt: Date.now(), builtAt: Date.now() });
}

let published: { ok: boolean; sequence: number | null; code: string | null } = {
  ok: false,
  sequence: null,
  code: 'not_attempted',
};

for (let attempt = 0; attempt < attempts; attempt += 1) {
  const sequence = values.sequence === 'next' ? watermark() + 1 : Number(values.sequence);
  const projection = buildFiles(sequence, `${values.tag}#${attempt}`);
  try {
    const result = publishLiteEventsGeneration(dir, {
      manifest: projection.manifest,
      files: projection.files,
      leaseMs: 600_000,
      now: Date.now(),
    });
    published = { ok: true, sequence: result.ref.sequence, code: null };
    break;
  } catch (error) {
    const code = error instanceof LiteEventsGenerationError ? error.code : (error as Error).name;
    published = { ok: false, sequence, code };
    if (code !== 'publisher_busy' && code !== 'sequence_not_newer') break;
    await new Promise((resolve) => setTimeout(resolve, 5 + Math.random() * 25));
  }
}

process.stdout.write(`${JSON.stringify(published)}\n`);
