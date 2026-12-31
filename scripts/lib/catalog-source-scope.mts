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
export function assertCatalogScopeDto(dto: { sessions?: unknown }, scope: CatalogSourceScope) {
  if (scope === 'ALL') return;
  if (!Array.isArray(dto.sessions) || !dto.sessions.length) throw new Error('TC_ONLY_DTO_EMPTY');
  for (const row of dto.sessions) {
    if (!row || row.offerSourceCode !== 'TICKETSCLOUD' ||
        (row.purchaseProvider != null && row.purchaseProvider !== 'TICKETSCLOUD'))
      throw new Error('TC_ONLY_FOREIGN_OFFER');
    for (const slot of row.upcomingSlots ?? []) {
      if (slot?.purchaseProvider != null && slot.purchaseProvider !== 'TICKETSCLOUD')
        throw new Error('TC_ONLY_FOREIGN_SLOT');
    }
  }
}
