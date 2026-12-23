#!/usr/bin/env node
/**
 * D01 stage 2 — move a snapshot to an isolated stand, SHA first.
 *
 *   node experiments/dto-d01/stand/stage-snapshot.mjs <source.json> \
 *     --stand experiments/dto-d01/stand/generation \
 *     [--expect a1ddfe97057c551e0876d3ff758a88e713ba46603ab53396eb0bdccef46c4685]
 *
 * The snapshot is copied only after its SHA-256 matches the expected value.
 * The stand is a plain directory outside the runtime: nothing here writes to
 * var/cache, to R2, to MSK or to any serving pointer. Load runs belong on the
 * stand, never on MSK.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTROL_SHA = 'a1ddfe97057c551e0876d3ff758a88e713ba46603ab53396eb0bdccef46c4685';
const here = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const out = { source: null, stand: path.join(here, 'generation'), expect: CONTROL_SHA, label: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--stand') out.stand = path.resolve(argv[++i]);
    else if (argv[i] === '--expect') out.expect = argv[++i];
    else if (argv[i] === '--label') out.label = argv[++i];
    else if (!out.source) out.source = argv[i];
  }
  return out;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const chunk = Buffer.alloc(1 << 20);
  try {
    for (;;) {
      const read = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (read <= 0) break;
      hash.update(chunk.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

const args = parseArgs(process.argv.slice(2));
if (!args.source) {
  console.error('usage: stage-snapshot.mjs <source.json> [--stand dir] [--expect sha256] [--label name]');
  process.exit(2);
}

const stat = fs.statSync(args.source);
const sha = sha256File(args.source);
if (args.expect && sha !== args.expect) {
  console.error(
    JSON.stringify(
      { verdict: 'REFUSED', reason: 'sha256 mismatch', source: args.source, sha256: sha, expected: args.expect },
      null,
      2,
    ),
  );
  process.exit(1);
}

fs.mkdirSync(args.stand, { recursive: true });
const target = path.join(args.stand, args.label ? `${args.label}.json` : 'public-catalog-dto.json');
if (path.resolve(target) !== path.resolve(args.source)) {
  fs.copyFileSync(args.source, target);
}
const stagedSha = sha256File(target);
const manifest = {
  stagedAt: new Date().toISOString(),
  label: args.label,
  source: args.source,
  standPath: target,
  sizeBytes: stat.size,
  sha256: stagedSha,
  expectedSha256: args.expect,
  shaMatches: stagedSha === args.expect,
  controlSnapshot: stagedSha === CONTROL_SHA,
  pointerProven: false,
  note:
    'Stand copy only. Serving pointer / CityFirst generation was not consulted: this proves file identity, ' +
    'not that the production request path serves this generation. Load runs stay on the stand, never on MSK.',
};
fs.writeFileSync(path.join(args.stand, 'stand-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
console.log(JSON.stringify(manifest, null, 2));
