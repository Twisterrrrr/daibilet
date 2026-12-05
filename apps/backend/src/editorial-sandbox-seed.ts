import { disconnectPrisma, prisma } from '@daibilet/db';
import { saveDestinationPdpDraft } from './destination-pdp-handler.js';
import { emptyPdpContent, saveEditorialPlacePdpDraft } from './pdp-documents.js';

const databaseUrl = new URL(process.env.DATABASE_URL || 'http://invalid');
if (!['127.0.0.1', 'localhost'].includes(databaseUrl.hostname) || databaseUrl.port !== '5544' || databaseUrl.pathname !== '/daibilet_editorial_test') {
  throw new Error('Editorial sandbox seeding is restricted to the isolated local daibilet_editorial_test database on port 5544');
}

const regionSlug = 'editorial-sandbox-region';
const citySlug = 'editorial-sandbox-city';
const placeSlug = 'editorial-sandbox-place';
const eventPageSlug = 'editorial-sandbox-event';

try {
  const region = await prisma.region.upsert({ where: { slug: regionSlug }, update: {}, create: { slug: regionSlug, title: 'Тестовый регион редакционной песочницы' }, select: { id: true } });
  const city = await prisma.city.upsert({ where: { slug: citySlug }, update: { regionId: region.id }, create: { slug: citySlug, title: 'Тестовый город редакционной песочницы', regionId: region.id }, select: { id: true } });
  const place = await prisma.venue.upsert({ where: { slug: placeSlug }, update: { cityId: city.id }, create: { slug: placeSlug, title: 'Тестовый музей редакционной песочницы', placeType: 'MUSEUM' as never, cityId: city.id }, select: { id: true } });
  const eventPage = await prisma.eventPage.upsert({
    where: { slug: eventPageSlug }, update: {},
    create: { slug: eventPageSlug, title: 'Тестовая EventPage редакционной песочницы', summary: 'Исходный черновик для проверки редакционного цикла.', content: { sections: [{ id: 'about', text: 'Исходный тестовый текст.' }] }, status: 'DRAFT' },
    select: { id: true },
  });
  const placeDocument = await prisma.pdpDocument.findUnique({ where: { venueId: place.id }, select: { version: true } });
  if (!placeDocument) {
    await saveEditorialPlacePdpDraft(prismaDb(), place.id, {
      variant: 'museum', content: { ...emptyPdpContent('museum'), summary: 'Тестовое исходное описание музея.' }, changeNote: 'Sandbox fixture baseline',
    }, 0, 'editorial-sandbox-seed');
  }
  for (const [type, id, summary, introText] of [
    ['CITY', city.id, 'Тестовый черновик города.', 'Исходный текст городской страницы.'],
    ['REGION', region.id, 'Тестовый черновик региона.', 'Исходный текст региональной страницы.'],
  ] as const) {
    const existing = await prisma.destinationPdpDocument.findUnique({ where: type === 'CITY' ? { cityId: id } : { regionId: id }, select: { version: true } });
    if (!existing) {
      await saveDestinationPdpDraft(prisma, type, id, {
        summary, heroImageUrl: null, seoH1: null, seoTitle: null, seoDescription: null, canonicalPath: null,
        content: { introTitle: null, introText, regionBrief: null }, changeNote: 'Sandbox fixture baseline',
      } as never, 0, 'editorial-sandbox-seed');
    }
  }
  console.log(JSON.stringify({ sandbox: 'isolated-test', entities: { eventPage: eventPage.id, place: place.id, city: city.id, region: region.id } }));
} finally {
  await disconnectPrisma();
}

function prismaDb() {
  return {
    query: (text: string, params?: unknown[]) => prisma.$queryRawUnsafe(text, ...(params || [])).then((rows) => ({ rows: rows as any[] })),
    async transaction<T>(callback: (tx: { query: (text: string, params?: unknown[]) => Promise<{ rows: any[] }> }) => Promise<T>) {
      return prisma.$transaction(async (tx) => callback({
        query: (text, params) => tx.$queryRawUnsafe(text, ...(params || [])).then((rows) => ({ rows: rows as any[] })),
      }));
    },
  };
}
