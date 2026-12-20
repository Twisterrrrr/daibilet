import '@/lib/env';
import { preparedSitemapResponse } from '@/lib/prepared-sitemap-pair';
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

  // An explicitly supplied read-only bundle directory enables prepared mode.
  // Its absence preserves legacy serving and is the release-time rollback switch.
  const bundleDir = process.env.DAIBILET_PREPARED_SITEMAP_DIR;
  if (bundleDir !== undefined && (chunk === 'events' || chunk === 'landings')) {
    return preparedSitemapResponse(bundleDir, process.env.DAIBILET_PREPARED_SITEMAP_SCOPE ?? '',
      chunk, sitemapResponseHeaders(chunk), chunk === 'events' ? 300 : 900);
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
