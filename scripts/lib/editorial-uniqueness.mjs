import { editorialPlainText } from '../../apps/backend/src/editorial-text.js';

function shingles(value, width = 4) {
  const words = editorialPlainText(value).toLocaleLowerCase('ru')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/u).filter(Boolean);
  const result = new Set();
  for (let index = 0; index <= words.length - width; index += 1) {
    result.add(words.slice(index, index + width).join(' '));
  }
  return result;
}

export function shingleSimilarity(left, right, width = 4) {
  const a = shingles(left, width);
  const b = shingles(right, width);
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  for (const item of a) if (b.has(item)) intersection += 1;
  return intersection / (a.size + b.size - intersection);
}

/** Score 0..100 against supplied comparison texts; 100 means no shared 4-grams. */
export function measureEditorialUniqueness(text, comparisonTexts = []) {
  const comparisons = comparisonTexts.filter((value) => typeof value === 'string' && value.trim());
  if (!comparisons.length) return { status: 'NOT_CHECKED', score: null, maxSimilarity: null, compared: 0 };
  const maxSimilarity = Math.max(...comparisons.map((candidate) => shingleSimilarity(text, candidate)));
  return {
    status: 'CHECKED',
    score: Math.round((1 - maxSimilarity) * 100),
    maxSimilarity: Number(maxSimilarity.toFixed(4)),
    compared: comparisons.length,
  };
}
