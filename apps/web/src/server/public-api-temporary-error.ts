const mark = Symbol.for('daibilet.public-api-temporary-error.v1');

export class PublicApiTemporaryError extends Error {
  readonly [mark] = true;

  constructor(cause: unknown) {
    super('Public API temporarily unavailable', { cause });
    this.name = 'PublicApiTemporaryError';
  }
}

export function isPublicApiTemporaryError(value: unknown): boolean {
  return value instanceof Error && (value as PublicApiTemporaryError)[mark] === true;
}
