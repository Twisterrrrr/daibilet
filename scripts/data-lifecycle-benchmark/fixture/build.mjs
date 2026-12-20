#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const [snapshotPath, outputDir] = process.argv.slice(2);
if (!snapshotPath || !outputDir) {
  console.error('usage: node build.mjs <local-snapshot.json> <output-directory>');
  process.exit(2);
}

const source = fs.readFileSync(snapshotPath);
const snapshot = JSON.parse(source.toString('utf8'));
if (!Array.isArray(snapshot.sessions) || snapshot.sessions.length === 0) {
  throw new Error('snapshot.sessions must be a non-empty array');
}
const sessionCounts = snapshot.sessions.map((row, index) => {
  const count = Number(row.sessionCount);
  if (!Number.isSafeInteger(count) || count < 0) throw new Error(`invalid sessionCount at row ${index}`);
  return count;
});
const representedEvents = snapshot.sessions.reduce((sum, row) => sum + (row.groupEventIds?.length || 1), 0);
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const fixture = Buffer.from(sessionCounts.map((count, index) =>
  `${index + 1}\t${count}`,
).join('\n') + '\n');
const resolvedOutput = path.resolve(outputDir);
fs.mkdirSync(resolvedOutput, { recursive: true });
fs.writeFileSync(path.join(resolvedOutput, 'events.tsv'), fixture);
const manifest = {
  fixtureVersion: 1,
  builder: 'scripts/data-lifecycle-benchmark/fixture/build.mjs',
  sourceSnapshotSha256: sha256(source),
  sourceSnapshotBytes: source.length,
  sourceBuiltAt: snapshot.builtAt,
  sourceCatalogRows: snapshot.sessions.length,
  sourceRepresentedEvents: representedEvents,
  sourceSessionCountTotal: sessionCounts.reduce((sum, value) => sum + value, 0),
  fixtureEvents: sessionCounts.length,
  fixtureEventSessions: sessionCounts.reduce((sum, value) => sum + value, 0),
  fixtureTsvSha256: sha256(fixture),
  syntheticFieldsOnly: ['ids', 'titles', 'slugs', 'cities', 'venues', 'offers', 'event pages', 'timestamps', 'purchase URLs'],
  sourceFieldsUsed: ['sessions.length', 'sessions[].sessionCount', 'sessions[].groupEventIds.length'],
};
fs.writeFileSync(path.join(resolvedOutput, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(JSON.stringify(manifest));
