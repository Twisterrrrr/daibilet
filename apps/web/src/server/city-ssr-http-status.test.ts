import { strict as assert } from 'node:assert';
import http from 'node:http';
import { test } from 'node:test';
import { registerCitySsrHttpStatus, noteCitySsrRenderError } from './city-ssr-http-status';
import { PublicApiTemporaryError } from './public-api-temporary-error';

test('only the originating unfinished city 500 is reclassified; no shared status', async () => {
  registerCitySsrHttpStatus();
  registerCitySsrHttpStatus();
  const server = http.createServer((req, res) => {
    const mode = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('mode');
    if (mode === 'same' || mode === 'later' || mode === 'warm' || mode === 'other' || mode === 'mixed') {
      noteCitySsrRenderError(new PublicApiTemporaryError(new Error('503')), req.headers);
    }
    if (mode === 'mixed') noteCitySsrRenderError(new Error('unrelated render failure'), req.headers);
    if (mode === 'later') {
      res.writeHead(200);
      noteCitySsrRenderError(new PublicApiTemporaryError(null), req.headers);
      res.end('already streaming');
      return;
    }
    const status = mode === 'warm' ? 200 : mode === 'missing' ? 404 : 500;
    res.setHeader('Cache-Control', 'public, s-maxage=300');
    setTimeout(() => {
      res.writeHead(status, { 'Cache-Control': 'public, s-maxage=600', 'Content-Type': 'text/x-component' });
      res.end(mode);
    }, mode === 'same' ? 20 : 0);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address === 'object');
  const root = 'http://127.0.0.1:' + address.port;
  try {
    const data = await Promise.all(([
      ['/cities/a?mode=same',503,true],
      ['/cities/a?mode=actual500',500,false],
      ['/cities/a?mode=mixed',500,false],
      ['/cities/a?mode=missing',404,false],
      ['/cities/a?mode=warm',200,false],
      ['/cities/a?mode=later',200,false],
      ['/events/a?mode=other',503,true],
      ['/events/a?mode=missing',404,false],
      ['/events/a?mode=warm',200,false],
      ['/events/a?mode=mixed',500,false],
      ['/events/a?mode=later',200,false],
      ['/events?mode=other',500,false],
      ['/events/a/extra?mode=other',500,false],
      ['/event2/a?mode=other',500,false],
     ] as const).map(async ([uri,status,noStore]) => {
      const r = await fetch(root + uri);
      assert.equal(r.status,status,uri);
      assert.equal(r.headers.get('cache-control') === 'no-store',noStore,uri);
      if (noStore) assert.equal(r.headers.get('content-type'),'text/x-component');
      await r.arrayBuffer();
      return r.status;
    }));
    assert.equal(data.length,14);
  } finally {
    await new Promise<void>((resolve,reject) => server.close(err=>err?reject(err):resolve()));
  }
});
