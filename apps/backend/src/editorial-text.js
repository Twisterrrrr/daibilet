import { createHash } from 'node:crypto';

export const EDITORIAL_SOURCE_HASH_VERSION = 2;

function decodeCodePoint(value) {
  return value === 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)
    ? '\ufffd'
    : String.fromCodePoint(value);
}

export function editorialPlainText(value) {
  return String(value ?? '')
    .replace(/\r\n?/gu, '\n')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/giu, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/giu, ' ')
    .replace(/<br\s*\/?\s*>|<\/p\s*>|<\/li\s*>|<\/h[1-6]\s*>/giu, '\n')
    .replace(/<[^>]+>/gu, ' ')
    .replace(/&nbsp;|&#160;|&#xA0;/giu, ' ')
    .replace(/&amp;/giu, '&').replace(/&lt;/giu, '<').replace(/&gt;/giu, '>')
    .replace(/&quot;|&#34;/giu, '"').replace(/&#39;|&apos;/giu, "'")
    .replace(/&#(\d+);/gu, (_, n) => decodeCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/giu, (_, n) => decodeCodePoint(parseInt(n, 16)))
    .normalize('NFKC')
    .replace(/\u00a0/gu, ' ')
    .replace(/[\t\f\v ]+/gu, ' ')
    .replace(/ *\n */gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

export function editorialSourceHash(value, version = EDITORIAL_SOURCE_HASH_VERSION) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (version === 1) return createHash('sha256').update(editorialPlainText(value.description), 'utf8').digest('hex');
    const canonical = {
      title: editorialPlainText(value.title),
      description: editorialPlainText(value.description),
      ageLimit: editorialPlainText(value.ageLimit),
    };
    return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
  }
  return createHash('sha256').update(editorialPlainText(value), 'utf8').digest('hex');
}

export function editorialPageSourceHash(rows, version = EDITORIAL_SOURCE_HASH_VERSION) {
  const hashes = [...new Set((rows || []).map((row) => editorialSourceHash(row, version)))].sort();
  if (!hashes.length) return null;
  if (hashes.length === 1) return hashes[0];
  return createHash('sha256').update(hashes.join('\n'), 'utf8').digest('hex');
}
