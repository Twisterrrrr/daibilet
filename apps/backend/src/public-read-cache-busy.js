export class PublicReadCacheBusyError extends Error {
  constructor(code) {
    super(code);
    this.name = 'PublicReadCacheBusyError';
    this.statusCode = 503;
  }
}
