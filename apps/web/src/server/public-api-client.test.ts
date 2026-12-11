import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createSsrApiTrace,
  fetchPublicApiJson,
} from './public-api-client';

function captureConsole(method: 'info' | 'warn') {
  const lines: string[] = [];
  const original = console[method];
  console[method] = (...args: unknown[]) => lines.push(String(args[0] ?? ''));
  return {
    lines,
    restore: () => { console[method] = original; },
  };
}

test('SSR API success forwards a request ID and logs status without query or body', async () => {
  const oldBase = process.env.DAIBILET_PUBLIC_API_INTERNAL_URL;
  const oldFetch = globalThis.fetch;
  const log = captureConsole('info');
  const requestHeaders: { value?: Headers } = {};
  process.env.DAIBILET_PUBLIC_API_INTERNAL_URL = 'http://127.0.0.1:4000';
  globalThis.fetch = async (_input, init) => {
    requestHeaders.value = new Headers(init?.headers);
    return Response.json({ city: { slug: 'moskva' }, secret: 'must-not-be-logged' });
  };

  try {
    const trace = createSsrApiTrace('places-city');
    const result = await fetchPublicApiJson<{ city: { slug: string } }>(
      '/api/public/cities/moskva',
      {
        searchParams: { debugToken: 'private-query' },
        ssrTrace: trace,
      },
    );
    assert.equal(result.city.slug, 'moskva');
    assert.equal(requestHeaders.value?.get('x-request-id'), trace.requestId);
    const event = JSON.parse(log.lines[0]);
    assert.equal(event.requestId, trace.requestId);
    assert.equal(event.route, 'places-city');
    assert.equal(event.endpoint, '/api/public/cities/moskva');
    assert.equal(event.httpStatus, 200);
    assert.equal(event.outcome, 'ok');
    assert.equal(event.cacheOutcome, 'next_data_loader_invoked');
    assert.doesNotMatch(JSON.stringify(event), /private-query|debugToken|must-not-be-logged/);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldBase == null) delete process.env.DAIBILET_PUBLIC_API_INTERNAL_URL;
    else process.env.DAIBILET_PUBLIC_API_INTERNAL_URL = oldBase;
    log.restore();
  }
});

test('timeout retry is bounded and keeps the same correlation ID through recovery', async () => {
  const oldBase = process.env.DAIBILET_PUBLIC_API_INTERNAL_URL;
  const oldFetch = globalThis.fetch;
  const log = captureConsole('info');
  const warnings = captureConsole('warn');
  const ids: string[] = [];
  let calls = 0;
  process.env.DAIBILET_PUBLIC_API_INTERNAL_URL = 'http://127.0.0.1:4000';
  globalThis.fetch = async (_input, init) => {
    calls += 1;
    ids.push(new Headers(init?.headers).get('x-request-id') || '');
    if (calls === 1) throw new DOMException('request timed out', 'TimeoutError');
    return Response.json({ venues: [{ slug: 'venue-1' }] });
  };

  try {
    const trace = createSsrApiTrace('venue-detail');
    const result = await fetchPublicApiJson<{ venues: Array<{ slug: string }> }>(
      '/api/public/venues',
      { retries: 1, retryDelayMs: 0, timeoutMs: 50, ssrTrace: trace },
    );
    assert.equal(result.venues[0].slug, 'venue-1');
    assert.equal(calls, 2);
    assert.deepEqual(ids, [trace.requestId, trace.requestId]);
    const timeout = JSON.parse(warnings.lines.find((line) => line.includes('"outcome":"timeout"'))!);
    const success = JSON.parse(log.lines[0]);
    assert.equal(timeout.requestId, success.requestId);
    assert.equal(timeout.retryScheduled, true);
    assert.equal(timeout.attempt, 1);
    assert.equal(success.attempt, 2);
    assert.equal(success.outcome, 'ok');
  } finally {
    globalThis.fetch = oldFetch;
    if (oldBase == null) delete process.env.DAIBILET_PUBLIC_API_INTERNAL_URL;
    else process.env.DAIBILET_PUBLIC_API_INTERNAL_URL = oldBase;
    log.restore();
    warnings.restore();
  }
});

test('retry warning logs only the endpoint path, never query parameters', async () => {
  const oldBase = process.env.DAIBILET_PUBLIC_API_INTERNAL_URL;
  const oldFetch = globalThis.fetch;
  const warnings = captureConsole('warn');
  let calls = 0;
  process.env.DAIBILET_PUBLIC_API_INTERNAL_URL = 'http://127.0.0.1:4000';
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) throw new DOMException('request timed out', 'TimeoutError');
    return Response.json({ ok: true });
  };

  try {
    await fetchPublicApiJson('/api/public/venues?city=private-city&token=secret', {
      retries: 1,
      retryDelayMs: 0,
      ssrTrace: createSsrApiTrace('venue-detail'),
    });
    const retry = warnings.lines.find((line) => line.includes('[public-api] retry')) || '';
    assert.match(retry, /\/api\/public\/venues$/);
    assert.doesNotMatch(retry, /private-city|token|secret|\?/);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldBase == null) delete process.env.DAIBILET_PUBLIC_API_INTERNAL_URL;
    else process.env.DAIBILET_PUBLIC_API_INTERNAL_URL = oldBase;
    warnings.restore();
  }
});

test('authoritative API 404 stays distinct from timeout and is returned as a miss', async () => {
  const oldBase = process.env.DAIBILET_PUBLIC_API_INTERNAL_URL;
  const oldFetch = globalThis.fetch;
  const log = captureConsole('info');
  process.env.DAIBILET_PUBLIC_API_INTERNAL_URL = 'http://127.0.0.1:4000';
  globalThis.fetch = async () => new Response(null, { status: 404 });

  try {
    const result = await fetchPublicApiJson<null>('/api/public/venues/missing', {
      notFoundAsNull: true,
      ssrTrace: createSsrApiTrace('venue-detail'),
    });
    assert.equal(result, null);
    assert.equal(JSON.parse(log.lines[0]).outcome, 'not_found');
    assert.equal(JSON.parse(log.lines[0]).httpStatus, 404);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldBase == null) delete process.env.DAIBILET_PUBLIC_API_INTERNAL_URL;
    else process.env.DAIBILET_PUBLIC_API_INTERNAL_URL = oldBase;
    log.restore();
  }
});

test('cold API failure rejects without a fallback payload; the next request can recover', async () => {
  const oldBase = process.env.DAIBILET_PUBLIC_API_INTERNAL_URL;
  const oldFetch = globalThis.fetch;
  const log = captureConsole('info');
  const warnings = captureConsole('warn');
  let calls = 0;
  process.env.DAIBILET_PUBLIC_API_INTERNAL_URL = 'http://127.0.0.1:4000';
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) throw new DOMException('request timed out', 'TimeoutError');
    return Response.json({ venues: [{ slug: 'recovered' }] });
  };

  try {
    const trace = createSsrApiTrace('venue-detail');
    await assert.rejects(
      fetchPublicApiJson('/api/public/venues', { ssrTrace: trace, timeoutMs: 25 }),
      { name: 'TimeoutError' },
    );
    assert.deepEqual(
      await fetchPublicApiJson<{ venues: Array<{ slug: string }> }>('/api/public/venues', { ssrTrace: trace }),
      { venues: [{ slug: 'recovered' }] },
    );
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldBase == null) delete process.env.DAIBILET_PUBLIC_API_INTERNAL_URL;
    else process.env.DAIBILET_PUBLIC_API_INTERNAL_URL = oldBase;
    log.restore();
    warnings.restore();
  }
});

test('different request IDs keep cacheable transport identity stable and retain local diagnostic correlation', async (t) => {
  const log = captureConsole('info');
  t.after(() => log.restore());
  const inits: RequestInit[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: RequestInfo | URL, init: RequestInit) => {
    inits.push(init);
    return Response.json({});
  });
  const traces = [createSsrApiTrace('destinations'), createSsrApiTrace('destinations')];
  for (const ssrTrace of traces) {
    await fetchPublicApiJson('/api/public/destinations', { ssrTrace, revalidateSeconds: 600 });
  }
  const comparableHeaders = (init: RequestInit) => [...new Headers(init.headers).entries()];
  assert.deepEqual(comparableHeaders(inits[0]!), comparableHeaders(inits[1]!));
  assert.equal(new Headers(inits[0]!.headers).has('x-request-id'), false);
  assert.deepEqual(log.lines.map((line) => JSON.parse(line).requestId), traces.map(({ requestId }) => requestId));
});
