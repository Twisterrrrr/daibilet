#!/usr/bin/env node
/**
 * D01 snapshot gate — SHA, size and provenance check before any measurement.
 *
 *   node experiments/dto-d01/stand/check-snapshot.mjs [path]
 *
 * PASS requires all three:
 *   1. the file exists;
 *   2. size === 27 431 369 B and sha256 === a1ddfe97… (control snapshot), or the
 *      caller pinned another sha/size with --sha/--size and it matches;
 *   3. provenance: the caller names the generation/serving pointer evidence
 *      (`--pointer-evidence <text>`). Without it the verdict stays HOLD, because
 *      a matching file proves identity, not that production serves it.
 *
 * No copy is made here; staging is `stage-snapshot.mjs`.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';

const CONTROL = {
  sha256: 'a1ddfe97057c551e0876d3ff758a88e713ba46603ab53396eb0bdccef46c4685',
  size: 27431369,
};

function parseArgs(argv) {
  const out = { path: null, sha256: CONTROL.sha256, size: CONTROL.size, pointerEvidence: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--sha') out.sha256 = argv[++i];
    else if (argv[i] === '--size') out.size = Number(argv[++i]);
    else if (argv[i] === '--pointer-evidence') out.pointerEvidence = argv[++i];
    else if (!out.path) out.path = argv[i];
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));

function fail(payload) {
  console.log(JSON.stringify({ ...payload, verdict: 'HOLD' }, null, 2));
  process.exit(1);
}

if (!args.path || !fs.existsSync(args.path)) {
  fail({
    check: 'snapshot',
    verdictReason: 'snapshot file is absent',
    requestedPath: args.path,
    expected: { sha256: args.sha256, sizeBytes: args.size },
    note: 'Golden fixture is NOT a substitute for the control snapshot.',
  });
}

const stat = fs.statSync(args.path);
const hash = crypto.createHash('sha256');
hash.update(fs.readFileSync(args.path));
const sha256 = hash.digest('hex');

if (stat.size !== args.size) {
  fail({
    check: 'snapshot',
    verdictReason: 'size mismatch',
    path: args.path,
    sizeBytes: stat.size,
    expected: { sha256: args.sha256, sizeBytes: args.size },
    actualSha256: sha256,
  });
}
if (sha256 !== args.sha256) {
  fail({
    check: 'snapshot',
    verdictReason: 'sha256 mismatch',
    path: args.path,
    sizeBytes: stat.size,
    expected: { sha256: args.sha256, sizeBytes: args.size },
    actualSha256: sha256,
  });
}
if (!args.pointerEvidence) {
  fail({
    check: 'snapshot',
    verdictReason: 'file identity proven, generation/serving pointer evidence missing',
    path: args.path,
    sizeBytes: stat.size,
    sha256,
    note: 'Pass --pointer-evidence with the CityFirst pointer/lease record that names this generation.',
  });
}

console.log(
  JSON.stringify(
    {
      check: 'snapshot',
      verdict: 'PASS',
      path: args.path,
      sizeBytes: stat.size,
      sha256,
      expected: { sha256: args.sha256, sizeBytes: args.size },
      pointerEvidence: args.pointerEvidence,
    },
    null,
    2,
  ),
);
