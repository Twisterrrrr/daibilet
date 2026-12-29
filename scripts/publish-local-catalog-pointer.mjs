import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { dirname, isAbsolute, join } from 'node:path';

const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;
const MAX_RECEIPT_BYTES = 256 * 1024;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const decode = (bytes) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0;

async function readLocalFile(path, limit) {
  if (!isAbsolute(path || '') || constants.O_NOFOLLOW === undefined) {
    throw new Error('absolute local path and O_NOFOLLOW support required');
  }
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > limit) throw new Error('input size/path rejected');
    const bytes = Buffer.allocUnsafe(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== stat.size || (await file.stat()).ctimeMs !== stat.ctimeMs) {
      throw new Error('input changed during read');
    }
    return bytes.subarray(0, offset);
  } finally {
    await file.close();
  }
}

function stableCatalog(dto, hashPlaces) {
  const { builtAt, expiresAt, staleUntil, placesV1, ...native } = dto;
  if (placesV1 === undefined) return native;
  // Keep the existing rollback quarantine effective across lease renewals.
  // Cut provenance can change even when the actual public Places content repeats.
  const cities = Object.fromEntries(
    Object.entries(placesV1.cities).map(([city, slice]) => {
      const { generatedAt, source, cityFacetBasis, ...content } = slice;
      const { sourceDigest, ...facets } = cityFacetBasis;
      return [city, { ...content, cityFacetBasis: facets }];
    }),
  );
  return { ...native, placesV1: hashPlaces({ version: placesV1.version, cities }) };
}

const [path, runId, mode, placesPath, receiptPath, ...extra] = process.argv.slice(2);
const cityFirstReview =
  mode === '--city-first-review' && Boolean(placesPath && receiptPath) && extra.length === 0;
if (!/^dto-[0-9]+-[0-9]+$/.test(runId || '') || (mode !== undefined && !cityFirstReview)) {
  throw new Error('guarded wrapper run id and valid CityFirst review arguments required');
}

const payload = await readLocalFile(path, MAX_SNAPSHOT_BYTES);
let text = decode(payload);
let dto = JSON.parse(text);
let sha = sha256(payload);
if (
  dto?.version !== 3 ||
  !positiveInteger(dto.builtAt) ||
  !positiveInteger(dto.expiresAt) ||
  !positiveInteger(dto.staleUntil) ||
  !Array.isArray(dto.sessions) ||
  !dto.sessions.length ||
  new Set(dto.sessions.map((row) => row?.id)).size !== dto.sessions.length ||
  dto.sessions.some((row) => typeof row?.id !== 'string' || !row.id) ||
  Object.hasOwn(dto, 'placesV1')
) {
  throw new Error('invalid native V3 catalog');
}

const publisherUrl = process.env.DAIBILET_PG_CATALOG_PUBLISHER_URL;
if (
  !publisherUrl ||
  publisherUrl === process.env.DATABASE_URL ||
  !['postgres:', 'postgresql:'].includes(new URL(publisherUrl).protocol)
) {
  throw new Error('separate restricted pointer publisher datasource required');
}

const backend = createRequire(new URL('../apps/backend/package.json', import.meta.url));
let hashPlaces;
if (cityFirstReview) {
  if (process.env.NODE_ENV !== 'test' || new URL(publisherUrl).hostname !== '127.0.0.1') {
    throw new Error('CityFirst review requires a local disposable publisher datasource');
  }
  const catalogUrl = URL.parse(process.env.DATABASE_URL || '');
  const pointerUrl = new URL(publisherUrl);
  if (!catalogUrl || catalogUrl.hostname !== '127.0.0.1' || catalogUrl.port !== pointerUrl.port ||
      catalogUrl.pathname !== '/dot_spb_msk_lab' || pointerUrl.pathname !== catalogUrl.pathname ||
      pointerUrl.username === catalogUrl.username || !['postgres:', 'postgresql:'].includes(catalogUrl.protocol)) {
    throw new Error('CityFirst review requires the matching local catalog datasource');
  }
  const { prepareCombinedPublicCut } = await import('./lib/prepare-combined-public-cut.mts');
  ({ valueHash: hashPlaces } = await import('../apps/backend/src/places-list-admission.mjs'));
  const places = await readLocalFile(placesPath, MAX_SNAPSHOT_BYTES);
  const receipt = JSON.parse(decode(await readLocalFile(receiptPath, MAX_RECEIPT_BYTES)));
  ({ dto, text, checksum: sha } = prepareCombinedPublicCut(payload, places, receipt));
  const { verifyCatalogMedia } = await import('./lib/review-catalog-media.mts');
  await verifyCatalogMedia(dto, receipt.cutDigest, receipt.media,
    (digest, limit) => readLocalFile(join(dirname(receiptPath), 'media', digest), limit));
  const { projectCityFirstWithoutUnverifiedActions } = await import('./lib/project-cityfirst-admission.mts');
  dto = projectCityFirstWithoutUnverifiedActions(dto);
  text = JSON.stringify(dto);
  sha = sha256(text);
}

const semantic = sha256(JSON.stringify(stableCatalog(dto, hashPlaces)));
process.env.DATABASE_URL = publisherUrl;
const { prisma, disconnectPrisma } = await import(pathToFileURL(backend.resolve('@daibilet/db')).href);
try {
  const [{ epoch, active }] = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '1s'");
      await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '8s'");
      if (cityFirstReview) {
        const [{ ready }] = await tx.$queryRawUnsafe(
          "SELECT to_regprocedure('catalog_pointer.assert_review_admission(text)') IS NOT NULL AS ready",
        );
        if (!ready) throw new Error('TRANSACTIONAL_CATALOG_ADMISSION_HOLD');
        if (Date.now() >= dto.expiresAt) throw new Error('CityFirst review cut expired');
      }
      return tx.$queryRawUnsafe(
        'SELECT * FROM catalog_pointer.publish_local($1::text,$2::text,$3::bigint,$4::text,$5::text)',
        text,
        sha,
        BigInt(dto.builtAt),
        runId,
        semantic,
      );
    },
    { maxWait: 500, timeout: 12000 },
  );
  console.log(
    JSON.stringify({ event: 'catalog_pointer_local_result', epoch: String(epoch), active, sha, runId }),
  );
  if (cityFirstReview && !active) process.exitCode = 1;
} finally {
  await disconnectPrisma();
}
