#!/usr/bin/env node
/**
 * D01 snapshot gate — FILE IDENTITY only.
 *
 *   node experiments/dto-d01/stand/check-snapshot.mjs [path] [--sha <hex>] [--size <bytes>]
 *     [--provenance-note "<text>"]
 *
 * What this script can prove: the file exists and its size + SHA-256 match the
 * expected artifact. That is identity of a file, nothing more.
 *
 * What it cannot prove: that the running production serves this artifact. The
 * generation / serving pointer / lease belongs to CityFirst (#196) and has to
 * be read from the runtime and confirmed by the owner. An earlier version of
 * this script accepted `--pointer-evidence <text>` and returned PASS on a
 * non-empty string — that was a text check, not a pointer check, and it was
 * removed. `--provenance-note` is recorded as a note and never upgrades the
 * verdict.
 *
 * Therefore the verdict of this script is always HOLD; `fileIdentity` reports
 * PASS/FAIL for size + SHA separately.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';

const CONTROL = {
  sha256: 'a1ddfe97057c551e0876d3ff758a88e713ba46603ab53396eb0bdccef46c4685',
  size: 27431369,
};

function parseArgs(argv) {
  const out = { path: null, sha256: CONTROL.sha256, size: CONTROL.size, provenanceNote: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--sha') out.sha256 = argv[++i];
    else if (argv[i] === '--size') out.size = Number(argv[++i]);
    else if (argv[i] === '--provenance-note') out.provenanceNote = argv[++i];
    else if (!out.path) out.path = argv[i];
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));

function finish(report) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(1);
}

const base = {
  check: 'snapshot',
  verdict: 'HOLD',
  provenance: 'UNVERIFIED',
  provenanceNote: args.provenanceNote,
  provenanceRule:
    'Generation/serving pointer/lease is CityFirst (#196). D01 reads no pointer and cannot verify one; ' +
    'a text flag is not evidence.',
};

if (!args.path || !fs.existsSync(args.path)) {
  finish({
    ...base,
    fileIdentity: 'MISSING',
    verdictReason: 'snapshot file is absent',
    requestedPath: args.path,
    expected: { sha256: args.sha256, sizeBytes: args.size },
    note: 'Golden fixture is NOT a substitute for the control snapshot.',
  });
}

const stat = fs.statSync(args.path);
const sha256 = crypto.createHash('sha256').update(fs.readFileSync(args.path)).digest('hex');
const sizeMatches = stat.size === args.size;
const shaMatches = sha256 === args.sha256;

finish({
  ...base,
  fileIdentity: sizeMatches && shaMatches ? 'PASS' : 'FAIL',
  verdictReason:
    sizeMatches && shaMatches
      ? 'file identity proven; serving provenance is not checked here and stays HOLD'
      : `identity mismatch (size ${stat.size}, sha ${sha256})`,
  path: args.path,
  actual: { sizeBytes: stat.size, sha256 },
  expected: { sha256: args.sha256, sizeBytes: args.size },
});
