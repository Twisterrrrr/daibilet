import { buildPreparedEventsSitemap, rollbackPreparedEventsSitemap } from '../src/lib/prepared-events-sitemap';
import { resolvePublicApiBaseForPath } from '../src/server/public-api-client';

function local(value: string, protocols: string[], description: string) {
  const url = new URL(value);
  if (!protocols.includes(url.protocol) || !['127.0.0.1','[::1]'].includes(url.hostname) || !url.port) {
    throw new Error(description + ' must be a loopback fixture with an explicit port');
  }
  return url;
}

async function main() {
  const [mode, dir, scope, receiptFile, receiptSha256] = process.argv.slice(2);
  if (process.env.DAIBILET_SITEMAP_OFFLINE_PRODUCER !== '1' || !dir || !scope
    || !['build','rollback'].includes(mode)) throw new Error('Offline sitemap producer requires explicit mode, directory and scope');
  if (mode === 'rollback') {
    console.info('Selected sitemap generation:', await rollbackPreparedEventsSitemap(dir, scope));
    return;
  }
  if (!receiptFile || !receiptSha256 || process.env.NEXT_PHASE === 'phase-production-build') throw new Error('Independent receipt required outside Next build');
  const api = local(resolvePublicApiBaseForPath('/api/public/events'), ['http:'], 'Sitemap catalog API');
  const freshness = local(resolvePublicApiBaseForPath('/api/public/events/freshness'), ['http:'], 'Sitemap freshness API');
  if (api.origin !== freshness.origin) throw new Error('Sitemap catalog and freshness must use one isolated fixture');
  const postgres = local(process.env.DATABASE_URL ?? '', ['postgresql:', 'postgres:'], 'Sitemap database');
  if (!/(?:^|\s)default_transaction_read_only=on(?:\s|$)/.test(postgres.searchParams.get('options') || '')) {
    throw new Error('Sitemap database must default to read-only');
  }
  const { buildEventsSitemapEntries, renderUrlsetXml } = await import('../src/lib/sitemap-data');
  const { prisma } = await import('@daibilet/db');
  try {
    const manifest = await buildPreparedEventsSitemap({
      dir, scope, receiptFile, receiptSha256,
      build: async ({counts}) => ({
        events: renderUrlsetXml(await buildEventsSitemapEntries(counts)),
      }),
    });
    console.info(JSON.stringify(manifest));
  } finally { await prisma.$disconnect(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
