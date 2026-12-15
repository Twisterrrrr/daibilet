import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const TYPE = /^(architecture|monument|museum|religion|nature|urban|theatre|entertainment|food|venue|transport|other)$/;
const SUBTYPE = /^[a-z0-9_-]{1,64}$/;
const normalize = (value) => String(value ?? '').trim().toLowerCase();
const key = (type, subtype) => normalize(type) + ':' + normalize(subtype);

/**
 * The locked type-only batch is the rollback boundary. Its rows had both fields
 * null before the write, so mask only a matching assignment, not all taxonomy.
 */
export function parsePendingPlaceTypeManifest(manifest) {
  if (manifest?.schema !== 1 || manifest?.scope !== 'typeOnlyNoPublicationNoUrlChanges' ||
      !Array.isArray(manifest.assign) || manifest.assign.length === 0) {
    throw new Error('Invalid pending Places taxonomy manifest');
  }
  const pending = new Map();
  for (const row of manifest.assign) {
    if (typeof row?.id !== 'string' || !row.id.trim() || row.id.trim() !== row.id ||
        typeof row.type !== 'string' || !TYPE.test(normalize(row.type)) ||
        (row.sub !== null && (typeof row.sub !== 'string' || !SUBTYPE.test(normalize(row.sub)))) ||
        pending.has(row.id)) {
      throw new Error('Invalid or duplicate pending Places taxonomy assignment');
    }
    pending.set(row.id, key(row.type, row.sub));
  }
  return pending;
}

export function applyPendingPlaceTypeCompatibility(row, pending) {
  if (pending.get(row.id) !== key(row.placeType, row.placeSubtype)) return row;
  return { ...row, placeType: null, placeSubtype: null };
}

// Immutable per process: changing public interpretation requires a restart;
// removing the manifest switch is separate from its data backfill.
export function verifyPendingPlaceTypeManifest(manifest) {
  const pending = parsePendingPlaceTypeManifest(manifest);
  const digest = createHash('sha256').update(JSON.stringify(manifest.assign)).digest('hex');
  if (manifest.digest !== digest) throw new Error('Pending Places taxonomy manifest digest does not match');
  return pending;
}

const file = process.env.DAIBILET_PLACES_PENDING_TYPE_MANIFEST?.trim();
const pending = file
  ? verifyPendingPlaceTypeManifest(JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')))
  : null;

export function publicPlaceTypeFields(row) {
  return pending ? applyPendingPlaceTypeCompatibility(row, pending) : row;
}
