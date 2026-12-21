import '@/lib/env';
import { preparedLandingsResponse } from '@/lib/prepared-landings-xml.mjs';
import { preparedSitemapResponse } from '@/lib/prepared-events-sitemap';
import {
  SITEMAP_CHUNKS,
  SITEMAP_RESPONSE_HEADERS,
  sitemapResponseHeaders,
  buildSitemapChunkEntries,
  coalesceStaticSitemapGeneration,
  normalizeSitemapChunkParam,
  renderUrlsetXml,
} from '@/lib/sitemap-data';

// Sitemap reads are runtime API calls. Keep Next from attempting a build-time
// static render; nginx applies the explicit public cache headers below.
export const dynamic = 'force-dynamic';
export const revalidate = 0;

export function generateStaticParams() {
  // venues.xml has its own runtime route: it must not bake a pre-swap backend
  // snapshot into the CI artifact.
  return SITEMAP_CHUNKS.filter((chunk) => chunk !== 'venues')
    .flatMap((chunk) => [{ chunk }, { chunk: `${chunk}.xml` }]);
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ chunk: string }> },
) {
  const { chunk: rawChunk } = await context.params;
  const chunk = normalizeSitemapChunkParam(rawChunk);
  if (!chunk) {
    return new Response('Not Found', { status: 404 });
  }

  // Explicit opt-in; invalid installation fails closed without calling the stock builder.
  const eventsDir = process.env.DAIBILET_PREPARED_EVENTS_SITEMAP_DIR;
  if (eventsDir !== undefined && chunk === 'events') {
    return preparedSitemapResponse(eventsDir, process.env.DAIBILET_PREPARED_EVENTS_SITEMAP_SCOPE ?? '',
      'events', sitemapResponseHeaders(chunk), 300);
  }

  const landingsDir = process.env.DAIBILET_PREPARED_LANDINGS_SITEMAP_DIR;
  if (landingsDir !== undefined && chunk === 'landings') {
    return preparedLandingsResponse({
      dir: landingsDir,
      authorityPath: process.env.DAIBILET_PREPARED_LANDINGS_SITEMAP_AUTHORITY ?? '',
      scope: process.env.DAIBILET_PREPARED_LANDINGS_SITEMAP_SCOPE ?? '',
    }, sitemapResponseHeaders(chunk));
  }

  const landingsV2Dir = process.env.DAIBILET_PREPARED_LANDINGS_V2_SITEMAP_DIR;
  if (landingsV2Dir !== undefined && chunk === 'landings-v2') {
    return preparedLandingsResponse({
      chunk: 'landings-v2',
      dir: landingsV2Dir,
      authorityPath: process.env.DAIBILET_PREPARED_LANDINGS_V2_SITEMAP_AUTHORITY ?? '',
      scope: process.env.DAIBILET_PREPARED_LANDINGS_V2_SITEMAP_SCOPE ?? '',
    }, sitemapResponseHeaders(chunk));
  }

  try {
    const buildXml = async () => renderUrlsetXml(await buildSitemapChunkEntries(chunk));
    const xml = chunk === 'static' ? await coalesceStaticSitemapGeneration(buildXml) : await buildXml();
    return new Response(xml, {
      headers: sitemapResponseHeaders(chunk),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.stack || error.message : String(error);
    process.stderr.write(`[sitemap] chunk=${chunk} build failed: ${detail}\n`);
    return new Response('Sitemap temporarily unavailable', {
      status: 503,
      headers: { ...SITEMAP_RESPONSE_HEADERS, 'Cache-Control': 'no-store' },
    });
  }
}
