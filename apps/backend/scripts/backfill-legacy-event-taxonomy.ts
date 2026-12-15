import fs from 'node:fs';
import { prisma, disconnectPrisma } from '@daibilet/db';
import { sql } from '@daibilet/db/sql';
import { requiresPreparedCatalogEvent, validateReviewedEventSubtype } from '../src/catalog-taxonomy.js';

type Row = {id: string; subtype: string | null};
const [mode, evidenceFile, membershipFile, ...extra] = process.argv.slice(2);
if (!['--check', '--apply-verified-legacy'].includes(mode ?? '') || !evidenceFile || !membershipFile ||
  extra.length || requiresPreparedCatalogEvent()) {
  throw new Error('Saved reads must be OFF. Usage: tsx scripts/backfill-legacy-event-taxonomy.ts --check|--apply-verified-legacy <legacy-evidence.json> <reviewed-current-public-ids.json>');
}
try {
  const evidence: Row[] = JSON.parse(fs.readFileSync(evidenceFile, 'utf8').replace(/^\uFEFF/u, ''));
  const membership: string[] = JSON.parse(fs.readFileSync(membershipFile, 'utf8').replace(/^\uFEFF/u, ''));
  const validId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(value);
  if (!Array.isArray(evidence) || !Array.isArray(membership) || !membership.length ||
    evidence.some(r => !r || !validId(r.id) || !(r.subtype === null || typeof r.subtype === 'string')) ||
    membership.some(id => !validId(id))) throw new Error('Invalid evidence or reviewed membership format');
  const byId = new Map(evidence.map(row => [row.id, row.subtype]));
  if (byId.size !== evidence.length || new Set(membership).size !== membership.length) throw new Error('Duplicate Event IDs');
  const reviewed = membership.map(id => {
    if (!byId.has(id)) throw new Error('Reviewed current public ID lacks a taxonomy result; stop before any write');
    const subtype = byId.get(id)!;
    return { id, subtype: subtype === null ? null : validateReviewedEventSubtype(subtype) };
  });
  const input = JSON.stringify(reviewed);
  const result = await prisma.$transaction(async tx => {
    const [gate] = await tx.$queryRaw<Array<{found: number; conflicts: number; pending: number}>>(sql`
      SELECT count(e.id)::int found,
        count(*) FILTER (WHERE e."catalogReadPreparedAt" IS NOT NULL AND e."catalogReadSubtype" IS DISTINCT FROM v.subtype)::int conflicts,
        count(*) FILTER (WHERE e.id IS NOT NULL AND e."catalogReadPreparedAt" IS NULL)::int pending
      FROM jsonb_to_recordset(${input}::jsonb) AS v(id text, subtype text)
      LEFT JOIN "Event" e ON e.id=v.id
    `);
    if (!gate || gate.found !== reviewed.length || gate.conflicts !== 0) {
      throw new Error('Missing DB row or protected prepared subtype differs; review before backfill');
    }
    const written = mode === '--apply-verified-legacy' ? await tx.$executeRaw(sql`
      UPDATE "Event" e SET "catalogReadSubtype"=v.subtype, "catalogReadPreparedAt"=transaction_timestamp()
      FROM jsonb_to_recordset(${input}::jsonb) AS v(id text, subtype text)
      WHERE e.id=v.id AND e."catalogReadPreparedAt" IS NULL
    `) : 0;
    if (mode === '--apply-verified-legacy' && written !== gate.pending) throw new Error('Concurrent write; transaction rolled back');
    return { checked: reviewed.length, pending: gate.pending, written };
  }, { isolationLevel: 'Serializable', timeout: 30000 });
  console.log(JSON.stringify(result));
} finally {
  await disconnectPrisma();
}