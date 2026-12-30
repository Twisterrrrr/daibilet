import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const WEB_ROOT = path.resolve(__dirname, '../..');
const PAGE = path.join(WEB_ROOT, 'app/blog/[slug]/page.tsx');

/** The original duplicate redirect was superseded by fe2e1e01d:
 * the expired seasonal article and both duplicates all redirect directly to
 * the city hub. Keep that approved route policy without a redirect chain.
 */
test('expired Fentezi Fest family redirects directly to the existing city hub', () => {
  const source = fs.readFileSync(PAGE, 'utf8');
  for (const slug of ['bylinnyy-bereg-fentezi-fest', 'bylinnyy-bereg-fentezi-fest-volhov', 'fentezi-fest-bylinnyy-bereg']) {
    assert.ok(source.includes("'" + slug + "': '/cities/velikiy-novgorod'"), slug);
  }
});

test('every blog redirect target is a path shape the page can serve', () => {
  const source = fs.readFileSync(PAGE, 'utf8');
  const block = source.slice(
    source.indexOf('const BLOG_SLUG_REDIRECTS'),
    source.indexOf('};', source.indexOf('const BLOG_SLUG_REDIRECTS')),
  );
  const entries = [...block.matchAll(/'([^']+)':\s*'([^']+)'/g)];
  assert.ok(entries.length >= 3, `expected at least 3 redirects, found ${entries.length}`);
  for (const [, from, to] of entries) {
    assert.doesNotMatch(to, /\/\/|\s/, `redirect target must be a clean path: ${to}`);
    assert.ok(
      to.startsWith('/blog/') || /^\/cities\/[a-z0-9-]+$/.test(to),
      `redirect target must use a served blog or city route: ${to}`,
    );
    assert.notEqual(from, to.replace(/^\/blog\//, ''), 'redirect must not be a self-redirect');
  }
});

test('redirected slugs are excluded from generateStaticParams', () => {
  // generateStaticParams filters BLOG_SLUG_REDIRECTS out, so a redirected slug
  // must never be prebuilt as a real page.
  const source = fs.readFileSync(PAGE, 'utf8');
  assert.match(source, /BLOG_POSTS\.filter\(\(post\) => post\.slug && !BLOG_SLUG_REDIRECTS\[post\.slug\]\)/);
  assert.match(source, /permanentRedirect\(redirectTo\)/);
});

test('the redirect is one reversible map entry', () => {
  // Documented escape hatch: delete the one line to restore the page.
  const source = fs.readFileSync(PAGE, 'utf8');
  const volhovLines = source
    .split('\n')
    .filter((l) => l.includes('bylinnyy-bereg-fentezi-fest-volhov'));
  assert.equal(volhovLines.length, 1, 'expected exactly one redirect entry for the -volhov slug');
});
