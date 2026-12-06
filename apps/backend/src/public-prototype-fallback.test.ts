import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const serverSource = readFileSync(new URL('./server.js', import.meta.url), 'utf8');
assert.doesNotMatch(serverSource, new RegExp(`apps/public${'/data\\.js'}|withDataFallback|readWindowData`));

process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/unavailable?connect_timeout=1';
process.env.DAIBILET_CATALOG_REBUILD_MODE = 'off';
process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE = path.join(os.tmpdir(), `daibilet-no-source-${process.pid}.json`);
const { handleRequest } = await import('./server.js');
const [{ buildPublicHomeDto, buildPublicHomePreviewDto }, { buildPublicLandingPageDto, buildPublicLandingsCatalogDto }, { createPublicHomeLandingRouteHandler }, { createValidatedHandler }] = await Promise.all([
  import('./public-home.dto.js'),
  import('./public-landing.dto.js'),
  import('./public-home-landing-handler.js'),
  import('./validated-handler.js'),
]);
const handler = createValidatedHandler(handleRequest, {
  routeHandlers: [createPublicHomeLandingRouteHandler({
    buildHome: buildPublicHomeDto,
    buildHomePreview: buildPublicHomePreviewDto,
    buildLanding: buildPublicLandingPageDto,
    buildLandingsCatalog: buildPublicLandingsCatalogDto,
    invalidateCaches: () => undefined,
  })],
});

function makeResponse() {
  return {
    statusCode: 0,
    body: '',
    headers: {},
    writeHead(statusCode: number, headers: Record<string, string>) {
      this.statusCode = statusCode;
      this.headers = headers;
    },
    end(body = '') {
      this.body = String(body);
    },
  };
}

test('public data endpoints fail closed when current database data is unavailable', async () => {
  try {
    for (const url of ['/api/public/home?refresh=1', '/api/catalog/sessions?refresh=1&limit=5']) {
      const response = makeResponse();
      await handler(
        { method: 'GET', url, headers: { host: '127.0.0.1' } } as never,
        response as never,
      );

      assert.equal(response.statusCode, 500, `${url} should not return a successful prototype payload`);
      assert.equal(JSON.parse(response.body).error, 'internal_error');
    }
  } finally {
    delete process.env.DATABASE_URL;
    delete process.env.DAIBILET_CATALOG_REBUILD_MODE;
    delete process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE;
  }
});
