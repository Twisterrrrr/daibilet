const path = require("node:path");
const { createRequire } = require("node:module");

function shouldPrepareImportedEventTypes(env = process.env) {
  return ["1", "rollback"].includes(env.DAIBILET_EVENTS_SAVED_TAXONOMY) || env.DAIBILET_EVENTS_PREPARE_ON_SYNC === "1";
}

/** Inside the existing import transaction, prepare all accepted source Events, not just today's winner. */
async function prepareImportedEventTypes(client, evidence, { useStoredPrimary = false } = {}) {
  if (!shouldPrepareImportedEventTypes()) {
    return { enabled: false };
  }
  if (!evidence.size) return { enabled: true, imported: 0, prepared: 0, pending: 0 };

  const backendPath = path.resolve(__dirname, "../../apps/backend");
  const backendRequire = createRequire(path.join(backendPath, "package.json"));
  const { resolveImportedEventSubtype } = backendRequire("tsx/cjs/api").require(
    path.join(backendPath, "src/catalog-taxonomy.ts"),
    __filename,
  );

  const ids = [...evidence.keys()];
  const { rows: pending } = await client.query(
    `SELECT e.id, s.slug AS primary
     FROM "Event" e LEFT JOIN "Subcategory" s ON s.id=e."primarySubcategoryId"
     WHERE e.id=ANY($1::text[]) AND e."catalogReadPreparedAt" IS NULL`,
    [ids],
  );
  const updates = [];
  for (const row of pending) {
    const subtype = resolveImportedEventSubtype(useStoredPrimary ? row.primary : null, evidence.get(row.id));
    if (subtype !== null) updates.push({ id: row.id, subtype });
  }
  let prepared = 0;
  if (updates.length) {
    const result = await client.query(
      `UPDATE "Event" e
       SET "catalogReadSubtype"=p.subtype, "catalogReadPreparedAt"=transaction_timestamp()
       FROM jsonb_to_recordset($1::jsonb) AS p(id text, subtype text)
       WHERE e.id=p.id AND e."catalogReadPreparedAt" IS NULL`,
      [JSON.stringify(updates)],
    );
    prepared = result.rowCount;
  }
  return { enabled: true, imported: ids.length, kept: ids.length-pending.length, prepared, pending: pending.length-prepared };
}

module.exports = { prepareImportedEventTypes, shouldPrepareImportedEventTypes };