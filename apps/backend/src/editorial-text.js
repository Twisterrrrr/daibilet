import { createHash } from 'node:crypto';

export function editorialPlainText(value) {
  return String(value ?? '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/giu, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/giu, ' ')
    .replace(/<br\s*\/?\s*>|<\/p\s*>|<\/li\s*>|<\/h[1-6]\s*>/giu, '\n')
    .replace(/<[^>]+>/gu, ' ')
    .replace(/&nbsp;|&#160;|&#xA0;/giu, ' ')
    .replace(/&amp;/giu, '&').replace(/&lt;/giu, '<').replace(/&gt;/giu, '>')
    .replace(/&quot;|&#34;/giu, '"').replace(/&#39;|&apos;/giu, "'")
    .replace(/&#(\d+);/gu, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/giu, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .normalize('NFKC')
    .replace(/\u00a0/gu, ' ')
    .replace(/[\t\f\v ]+/gu, ' ')
    .replace(/ *\n */gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

export function editorialSourceHash(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const canonical = {
      title: editorialPlainText(value.title),
      description: editorialPlainText(value.description),
      ageLimit: editorialPlainText(value.ageLimit),
    };
    return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
  }
  return createHash('sha256').update(editorialPlainText(value), 'utf8').digest('hex');
}
