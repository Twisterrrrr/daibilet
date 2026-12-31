/** Explicit temporary provider scope; default requires both full provider proofs. */
export type CatalogSourceScope = 'ALL' | 'TC_ONLY';
export function parseCatalogSourceScope(value: unknown): CatalogSourceScope {
  if (value === undefined || value === '' || value === 'ALL') return 'ALL';
  if (value === 'TC_ONLY') return 'TC_ONLY';
  throw new Error('CATALOG_SOURCE_SCOPE_INVALID');
}
export function requireCatalogSourceScope(configured: CatalogSourceScope, declared: unknown) {
  if (parseCatalogSourceScope(declared) !== configured) throw new Error('CATALOG_SOURCE_SCOPE_MISMATCH');
}
export function catalogScopeSources(scope: CatalogSourceScope): readonly ('ticketscloud' | 'teplohod')[] {
  return scope === 'TC_ONLY' ? ['ticketscloud'] : ['ticketscloud','teplohod'];
}
/** The live TC producer uses this exact HTTPS widget endpoint; labels alone
 * do not establish source identity. Null actions remain fail-closed. */
function assertTicketscloudActions(row: Record<string,unknown>) {
  for (const key of ['purchaseUrl','widgetUrl','deeplinkUrl'] as const) {
    const value=row[key];
    if (value == null || value === '') continue;
    if (typeof value !== 'string') throw new Error('TC_ONLY_FOREIGN_ACTION');
    let url: URL;
    try { url=new URL(value); } catch { throw new Error('TC_ONLY_FOREIGN_ACTION'); }
    if (url.protocol!=='https:' || url.username || url.password || url.port ||
        !['ticketscloud.com','ticketscloud.org'].includes(url.hostname) ||
        url.pathname!=='/v1/widgets/common' || !url.searchParams.get('event'))
      throw new Error('TC_ONLY_FOREIGN_ACTION');
  }
}
export function assertCatalogScopeDto(dto: { sessions?: unknown }, scope: CatalogSourceScope) {
  if (scope === 'ALL') return;
  if (!Array.isArray(dto.sessions) || !dto.sessions.length) throw new Error('TC_ONLY_DTO_EMPTY');
  for (const row of dto.sessions) {
    if (!row || row.offerSourceCode !== 'TICKETSCLOUD' ||
        (row.purchaseProvider != null && row.purchaseProvider !== 'TICKETSCLOUD'))
      throw new Error('TC_ONLY_FOREIGN_OFFER');
    assertTicketscloudActions(row);
    for (const slot of row.upcomingSlots ?? []) {
      if (slot?.purchaseProvider != null && slot.purchaseProvider !== 'TICKETSCLOUD')
        throw new Error('TC_ONLY_FOREIGN_SLOT');
      if (!slot || typeof slot!=='object') throw new Error('TC_ONLY_FOREIGN_SLOT');
      assertTicketscloudActions(slot);
    }
  }
}
