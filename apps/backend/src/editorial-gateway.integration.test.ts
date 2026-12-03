import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { prisma, disconnectPrisma } from '@daibilet/db';
import { saveDestinationPdpDraft } from './destination-pdp-handler.js';
import { createEditorialGatewayHandler } from './editorial-gateway-handler.js';
import type { RouteContext } from './routing.js';

const databaseUrl = new URL(process.env.DATABASE_URL || '');
if (!['127.0.0.1', 'localhost'].includes(databaseUrl.hostname) || databaseUrl.port !== '5544' || databaseUrl.pathname !== '/daibilet_editorial_test') {
  throw new Error('Editorial Gateway integration tests require the isolated local daibilet_editorial_test database on port 5544');
}

function patchContext(id: string, token: string, version: number, title: string) {
  const request = Readable.from([JSON.stringify({ summary: `Summary ${title}`, content: { introTitle: title, introText: 'Draft content' }, changeNote: `change ${title}` })]) as Readable & { headers: Record<string, string> };
  request.headers = { authorization: `Bearer ${token}`, 'if-match': String(version) };
  let statusCode = 0;
  let responseBody = '';
  const response = { writeHead(code: number) { statusCode = code; }, end(value?: string) { responseBody = value || ''; } };
  return { context: { pathname: `/api/editorial/v1/destinations/cities/${id}/pdp`, method: 'PATCH', request, response } as unknown as RouteContext,
    result: () => ({ statusCode, body: JSON.parse(responseBody || '{}') }) };
}

test('parallel destination PDP PATCH has one winner for new and existing documents', async () => {
  const tokenRead = 'R'.repeat(40);
  const tokenWrite = 'W'.repeat(40);
  const city = await prisma.city.create({ data: { slug: `gw-test-${Date.now()}`, title: 'Editorial gateway test city' }, select: { id: true } });
  const handler = createEditorialGatewayHandler({
    prisma,
    db: { async query() { return { rows: [] }; } } as never,
    config: { enabled: true, readToken: tokenRead, writeToken: tokenWrite },
    async getEventPage() { return null; },
    async updateEventPage() { return null; },
    saveDestinationPdp: (type, id, payload, expectedVersion) => saveDestinationPdpDraft(prisma, type, id, payload as never, expectedVersion, 'editorial-gateway'),
    invalidatePublicCaches() {},
  });

  const race = async (version: number, suffix: string) => {
    const requests = [
      patchContext(city.id, tokenWrite, version, `${suffix} A`),
      patchContext(city.id, tokenWrite, version, `${suffix} B`),
    ];
    await Promise.all(requests.map(({ context }) => handler(context)));
    const statuses = requests.map(({ result }) => result().statusCode).sort();
    assert.deepEqual(statuses, [200, 409]);
    assert.equal(requests.find(({ result }) => result().statusCode === 409)?.result().body.error, 'version_conflict');
    const doc = await prisma.destinationPdpDocument.findUnique({ where: { cityId: city.id }, include: { revisions: true } });
    return doc;
  };

  try {
    const first = await race(0, 'create');
    assert.equal(first?.version, 1);
    assert.equal(first?.revisions.length, 1);
    assert.equal(first?.revisions[0]?.actorId, 'editorial-gateway');
    assert.match(first?.revisions[0]?.changeNote || '', /^Editorial Gateway: change create/u);
    const second = await race(1, 'update');
    assert.equal(second?.version, 2);
    assert.equal(second?.revisions.length, 2);
  } finally {
    await prisma.destinationPdpDocument.deleteMany({ where: { cityId: city.id } });
    await prisma.city.delete({ where: { id: city.id } });
    await disconnectPrisma();
  }
});
