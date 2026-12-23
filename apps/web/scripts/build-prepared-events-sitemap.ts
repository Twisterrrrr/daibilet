import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { buildPreparedEventsSitemap, rollbackPreparedEventsSitemap, renewPreparedEventsSitemap,
  inspectPreparedEventsSitemapLease, acceptPreparedEventsSitemapBundle } from '../src/lib/prepared-events-sitemap';


function local(value: string, protocols: string[], description: string) {
  const url = new URL(value);
  if (!protocols.includes(url.protocol) || !['127.0.0.1','[::1]'].includes(url.hostname) || !url.port) {
    throw new Error(description + ' must be a loopback fixture with an explicit port');
  }
  return url;
}

async function authorityPin(file: string) {
  if (!isAbsolute(file)) throw new Error('Renewal requires absolute authority pin file');
  const f = await open(file, 'r');
  try {
    const stat = await f.stat();
    if (!stat.isFile() || stat.size < 64 || stat.size > 66) throw new Error('Invalid authority pin file');
    const bytes = Buffer.alloc(stat.size);
    if ((await f.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length) throw new Error('Incomplete authority pin');
    const pin = bytes.toString('utf8').trim();
    if (!/^[a-f0-9]{64}$/.test(pin)) throw new Error('Invalid authority pin');
    return pin;
  } finally { await f.close(); }
}

async function main() {
  const [mode, dir, scope, receiptFile, pin] = process.argv.slice(2);
  if (!dir || !scope || !isAbsolute(dir)) throw new Error('Sitemap requires absolute directory and scope');
  const monitor = async () => {
    const report = await inspectPreparedEventsSitemapLease(dir, scope);
    const event = { event: 'prepared_events_sitemap_lease', ...report };
    if (report.severity !== 'ok') { console.error(JSON.stringify(event)); process.exitCode = 1; }
    else console.info(JSON.stringify(event));
  };
  if (mode === 'monitor') { await monitor(); return; }
  if (mode === 'accept') {
    // Separate explicit receiver authorization: no database or catalog access.
    if(process.env.DAIBILET_SITEMAP_TRANSFER_RECEIVER !== '1' || !receiptFile || !pin)
      throw new Error('Transfer receiver requires explicit opt-in, absolute source dir and independent manifest pin');
    try {
      const sequence=await acceptPreparedEventsSitemapBundle({dir,scope,sourceDir:receiptFile,manifestSha256:await authorityPin(pin)});
      console.info(JSON.stringify({event:'prepared_events_sitemap_accepted',sequence}));
    } finally { await monitor(); }
    return;
  }
  if (process.env.DAIBILET_SITEMAP_OFFLINE_PRODUCER !== '1'
    || !['build','rollback','renew'].includes(mode)) throw new Error('Offline sitemap producer requires explicit mode, directory and scope');
  if (mode === 'rollback') {
    console.info('Selected sitemap generation:', await rollbackPreparedEventsSitemap(dir, scope));
    return;
  }
  try {
    if (!receiptFile || !pin || process.env.NEXT_PHASE === 'phase-production-build') throw new Error('Independent receipt required outside Next build');
    const receiptSha256 = mode === 'renew' ? await authorityPin(pin) : pin;
    const { resolvePublicApiBaseForPath } = await import('../src/server/public-api-client');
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
      const publish = mode === 'renew' ? renewPreparedEventsSitemap : buildPreparedEventsSitemap;
      const manifest = await publish({
        dir, scope, receiptFile, receiptSha256,
        build: async ({counts}) => ({
          events: renderUrlsetXml(await buildEventsSitemapEntries(counts)),
        }),
      });
      console.info(JSON.stringify(mode === 'renew' ? {event: 'prepared_events_sitemap_publish', manifest} : manifest));
    } finally { await prisma.$disconnect(); }
  } finally {
    if (mode === 'renew') await monitor();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
