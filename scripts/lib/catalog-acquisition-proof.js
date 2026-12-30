'use strict';
const fs = require('node:fs');
const { createHash } = require('node:crypto');

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const validSha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function readJsonWithSha(file) {
  const bytes = fs.readFileSync(file);
  return { value: JSON.parse(bytes.toString('utf8')), sha256: sha(bytes) };
}
// City identity uses the same numeric domain as Teplohod's import lookup.
function normalizeTeplohodCityId(raw) {
  if ((typeof raw !== 'string' && typeof raw !== 'number') ||
      !String(raw).trim()) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}
function checkRoster(rows, field, label, normalize = raw => String(raw).trim()) {
  if (!Array.isArray(rows) || !rows.length) throw Error(label + '_EMPTY_OR_MALFORMED');
  const ids = new Set();
  for (const row of rows) {
    const raw = row?.[field];
    const key = (typeof raw === 'string' || typeof raw === 'number') ? normalize(raw) : null;
    if (key === null || key === '' || ids.has(key)) throw Error(label + '_IDENTITY');
    ids.add(key);
  }
  return ids.size;
}
// A completed acquisition is an observation. It is not an independent
// attestation that the provider's entire current catalogue was returned.
function captureTeplohodWitness(events, cities, live, acquiredAt = Date.now()) {
  const sourceCount = checkRoster(events, 'id', 'TEP_EVENTS');
  const cityCount = checkRoster(cities, 'id', 'TEP_CITIES', normalizeTeplohodCityId);
  return { source:'teplohod', mode:live?'LIVE_ARRAY_OBSERVED':'FIXTURE', acquiredAt,
    sourceCount, cityCount, acquisitionSha256:sha(JSON.stringify([events,cities])),
    requiresIndependentCompleteness:true };
}
function ticketscloudWitness({catalog,metadata,summary,required=false}) {
  const proof = summary?.acquisition;
  if (!proof) {
    if (required) throw Error('TC_ACQUISITION_MISSING');
    return null;
  }
  const rows = catalog.value.events, other = metadata.value.events;
  const count = checkRoster(rows,'externalId','TC_CATALOG');
  checkRoster(other,'externalId','TC_METADATA');
  const statuses = proof.statuses;
  if (proof.snapshotId !== catalog.value.snapshotId || proof.snapshotId !== metadata.value.snapshotId ||
      proof.catalogSha256 !== catalog.sha256 || proof.metadataSha256 !== metadata.sha256 ||
      !validSha(proof.catalogSha256) || !validSha(proof.metadataSha256) ||
      !Number.isSafeInteger(proof.startedAt) || !Number.isSafeInteger(proof.finishedAt) ||
      proof.startedAt > proof.finishedAt || proof.finishedAt > Date.now() ||
      count !== other.length || count !== summary?.counts?.events ||
      !statuses || Object.keys(statuses).sort().join(',') !== 'PUBLIC,STAND_BY' ||
      !Object.values(statuses).every(n=>Number.isSafeInteger(n)&&n>=0) ||
      statuses.PUBLIC+statuses.STAND_BY < count) throw Error('TC_ACQUISITION_MISMATCH');
  return {source:'ticketscloud',mode:'FULL_STREAM_OBSERVED',snapshotId:proof.snapshotId,
    startedAt:proof.startedAt,finishedAt:proof.finishedAt,sourceCount:count,
    statuses,acquisitionSha256:sha(JSON.stringify([proof.catalogSha256,proof.metadataSha256])),
    requiresIndependentCompleteness:true};
}
module.exports={readJsonWithSha,captureTeplohodWitness,ticketscloudWitness,normalizeTeplohodCityId};
