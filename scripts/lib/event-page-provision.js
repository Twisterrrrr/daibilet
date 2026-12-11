/** Provision one draft EventPage shell per eligible current Event after catalog import. */
async function ensureEventPageShells(client, eventIds) {
  const ids = [...new Set((eventIds || []).map((value) => String(value || '').trim()).filter(Boolean))];
  if (!ids.length) return { available: true, checked: 0, created: 0, existing: 0, attached: 0, skipped: 0, reviewRequired: 0, inventory: {} };

  const migration = await client.query(`
    select to_regclass('public."EventPage"') as page_table,
      to_regclass('public."EventPageEvent"') as link_table,
      to_regclass('public."EventPageRoute"') as route_table
  `);
  const schemaReady = Boolean(migration.rows[0]?.page_table && migration.rows[0]?.link_table && migration.rows[0]?.route_table);
  if (!schemaReady) return { available: false, checked: 0, created: 0, existing: 0, attached: 0, skipped: ids.length, reviewRequired: 0, inventory: {} };

  const {
    ensureDraftEventPageForEvent,
    reconcileImportedEventsWithReviewedGroups,
  } = await import('../../apps/backend/src/event-pages.js');
  const linkedBefore = await client.query(`
    SELECT "eventId" FROM "EventPageEvent" WHERE "eventId" = ANY($1::text[])
  `, [ids]);
  const reconciled = await reconcileImportedEventsWithReviewedGroups(client, ids);
  const linkedAfter = await client.query(`
    SELECT "eventId" FROM "EventPageEvent" WHERE "eventId" = ANY($1::text[])
  `, [ids]);
  const linkedIds = new Set(linkedAfter.rows.map((row) => String(row.eventId)));
  const reviewIds = new Set(reconciled.reviewRequiredEventIds);
  const stats = {
    available: true,
    checked: ids.length,
    created: 0,
    existing: linkedBefore.rows.length,
    attached: reconciled.attachedCount,
    skipped: 0,
    reviewRequired: reviewIds.size,
    inventory: {
      checked: ids.length,
      linkedBeforeReconciliation: linkedBefore.rows.length,
      automaticallyAttached: reconciled.attachedCount,
      groupedTargets: reconciled.groups,
      ambiguousReviewRequiredCount: reviewIds.size,
      ambiguousReviewRequiredEventIds: [...reviewIds],
    },
  };
  const providerGroupAttachments = [];
  const draftCreatedEventIds = [];
  const unavailableEventIds = [];
  for (const eventId of ids) {
    if (linkedIds.has(eventId) || reviewIds.has(eventId)) continue;
    // Provider imports already upsert and lock every Event row in their outer
    // transaction. Avoid one transaction-level advisory lock per ID: a full
    // catalog can exceed PostgreSQL's shared lock table before commit.
    const result = await ensureDraftEventPageForEvent(client, eventId, { skipEventAdvisoryLock: true });
    if (!result) {
      stats.skipped += 1;
      unavailableEventIds.push(eventId);
    } else if (result.created) {
      stats.created += 1;
      draftCreatedEventIds.push(eventId);
    } else if (result.reviewRequired) {
      stats.reviewRequired += 1;
      reviewIds.add(eventId);
    } else if (result.grouped) {
      stats.attached += 1;
      providerGroupAttachments.push({ eventId, eventPageId: result.id, slug: result.slug });
    } else stats.existing += 1;
  }
  stats.inventory.draftPagesCreated = stats.created;
  stats.inventory.skippedUnavailable = stats.skipped;
  stats.inventory.draftCreatedEventIds = draftCreatedEventIds;
  stats.inventory.skippedUnavailableEventIds = unavailableEventIds;
  stats.inventory.providerGroupAttachments = providerGroupAttachments;
  stats.inventory.ambiguousReviewRequiredCount = stats.reviewRequired;
  stats.inventory.ambiguousReviewRequiredEventIds = [...reviewIds];
  return stats;
}

module.exports = { ensureEventPageShells };
