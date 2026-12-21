export class PublicCatalogUnavailableError extends Error {
  constructor() {
    super('public_catalog_unavailable');
    this.name = 'PublicCatalogUnavailableError';
    this.statusCode = 503;
  }
}
