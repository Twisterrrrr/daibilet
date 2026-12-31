import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { dirname, isAbsolute, join } from 'node:path';

const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;
const MAX_RECEIPT_BYTES = 256 * 1024;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const decode = (bytes) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0;

async function readLocalFile(path, limit, operatorOwned = false) {
  if (!isAbsolute(path || '') || constants.O_NOFOLLOW === undefined) {
    throw new Error('absolute local path and O_NOFOLLOW support required');
  }
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > limit ||
        (operatorOwned && (stat.uid !== 0 || (stat.mode & 0o022) !== 0))) {
      throw new Error('input size/path rejected');
    }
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

async function readOperatorApproval(path) {
  if (!isAbsolute(path) || path.split('/').includes('..')) throw new Error('protected approval path required');
  let directory = dirname(path);
  for (;;) {
    const stat = await lstat(directory);
    if (!stat.isDirectory() || stat.uid !== 0 || (stat.mode & 0o022) !== 0) {
      throw new Error('protected approval directory required');
    }
    const parent = dirname(directory);
    if (directory === parent) break;
    directory = parent;
  }
  return readLocalFile(path, MAX_RECEIPT_BYTES, true);
}

function stableCatalog(dto, hashPlaces) {
  const { builtAt, expiresAt, staleUntil, placesV1, localMediaAuthorityV2, ...native } = dto;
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

const [path, runId, mode, placesPath, receiptPath, approvalPath, ...extra] = process.argv.slice(2);
const cityFirstReview = mode === '--city-first-review';
const previewOnly = mode === '--approved-delivery-preview';
const approvedDelivery = mode === '--approved-delivery' || previewOnly;
const nativeV2 = approvedDelivery && process.env.DAIBILET_PG_CATALOG_ADMISSION_V2 === '1';
if(previewOnly && !nativeV2) throw Error('NATIVE_V2_PREVIEW_REQUIRED');
const combinedCut = cityFirstReview || approvedDelivery;
if (!/^dto-[0-9]+-[0-9]+$/.test(runId || '') ||
    (mode !== undefined && (!combinedCut || !placesPath || !receiptPath || extra.length ||
      approvedDelivery !== Boolean(approvalPath)))) {
  throw new Error('guarded wrapper run id and valid combined cut arguments required');
}
if (process.env.DAIBILET_CATALOG_DELIVERY_ROLE === 'consumer' && !combinedCut) {
  throw new Error('catalog delivery consumer requires a verified combined cut');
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

if ((Object.hasOwn(dto,'qaLeasePolicy') || dto.expiresAt-dto.builtAt>300000) && !nativeV2) throw Error('ISOLATED_QA_NATIVE_V2_REQUIRED');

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
let approvedDatabase;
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
}
if (approvedDelivery) {
  const catalog = URL.parse(process.env.DATABASE_URL || '');
  const publisher = new URL(publisherUrl);
  if (process.env.NODE_ENV !== 'production' || process.getuid?.() === 0 ||
      process.env.DAIBILET_CATALOG_DELIVERY_ROLE !== 'consumer' ||
      process.env.DAIBILET_PG_TRANSACTIONAL_CATALOG !== '1' || process.env.DAIBILET_PG_REVIEW_PLACES_SCOPE ||
      !/^[a-f0-9]{64}$/.test(process.env.DAIBILET_PG_CATALOG_ADMISSION_SHA256 || '') ||
      !catalog || !['postgres:', 'postgresql:'].includes(catalog.protocol) ||
      !catalog.hostname || publisher.hostname !== catalog.hostname ||
      (publisher.port || '5432') !== (catalog.port || '5432') ||
      publisher.pathname !== catalog.pathname || catalog.pathname.length <= 1 ||
      !publisher.username || !catalog.username ||
      decodeURIComponent(publisher.username) === decodeURIComponent(catalog.username)) {
    throw new Error('approved delivery requires a distinct restricted publisher on the consumer catalog');
  }
  approvedDatabase = { db: decodeURIComponent(publisher.pathname.slice(1)), role: decodeURIComponent(publisher.username) };
}
// The sidecar imports public-catalog.dto and can initialize the singleton DB pool.
// Bind the restricted publisher only after distinct-datasource guards, before any
// combined-cut imports. Preview never connects and keeps the original datasource.
if (!previewOnly) process.env.DATABASE_URL = publisherUrl;
if (combinedCut) {
  const { prepareCombinedPublicCut } = await import('./lib/prepare-combined-public-cut.mts');
  const { valueHash, parseDeliveryPlacesScope } = await import('../apps/backend/src/places-list-admission.mjs');
  hashPlaces = valueHash;
  const places = await readLocalFile(placesPath, MAX_SNAPSHOT_BYTES);
  const receiptBytes = await readLocalFile(receiptPath, MAX_RECEIPT_BYTES);
  if (approvedDelivery && !(await readOperatorApproval(approvalPath)).equals(receiptBytes)) {
    throw new Error('INDEPENDENT_APPROVAL_MISMATCH');
  }
  const receipt = JSON.parse(decode(receiptBytes));
  ({ dto, text, checksum: sha } = prepareCombinedPublicCut(payload, places, receipt));
  if (approvedDelivery) {
    const {parseCatalogSourceScope,requireCatalogSourceScope,assertCatalogScopeDto}=await import('./lib/catalog-source-scope.mts');
    const sourceScope=parseCatalogSourceScope(process.env.DAIBILET_CATALOG_SOURCE_SCOPE);
    requireCatalogSourceScope(sourceScope,receipt.sourceScope);
    assertCatalogScopeDto(dto,sourceScope);
    const scope = parseDeliveryPlacesScope(process.env.DAIBILET_PG_DELIVERY_PLACES_SCOPE);
    if (scope.size !== Object.keys(dto.placesV1.cities).length ||
        [...scope].some(city => !Object.hasOwn(dto.placesV1.cities, city))) {
      throw new Error('approved cut does not match the configured Places scope');
    }
  }
  const { assertProviderMediaSource, hasCutMedia, verifyCatalogMedia } = await import('./lib/review-catalog-media.mts');
  const { resolveCutMediaProof, MEDIA_INVENTORY_FILE } = await import('./lib/media-delivery-proof.mts');
  const { review } = receipt.media === undefined && cityFirstReview ? { review: undefined } :
    await resolveCutMediaProof(receipt.media, receipt.cutDigest,
      limit => readLocalFile(join(dirname(receiptPath), MEDIA_INVENTORY_FILE), limit));
  assertProviderMediaSource(review,receipt.sourceProofs,receipt.builtAt);
  await verifyCatalogMedia(dto, receipt.cutDigest, review,
    (digest, limit) => readLocalFile(join(dirname(receiptPath), 'media', digest), limit));
  const mediaConfig = {
    authorityPath: process.env.DAIBILET_CURRENT_MEDIA_AUTHORITY_FILE,
    authoritySha256: process.env.DAIBILET_CURRENT_MEDIA_AUTHORITY_SHA256,
    generation: process.env.DAIBILET_CURRENT_MEDIA_GENERATION,
    servingRoot: process.env.DAIBILET_CURRENT_MEDIA_SERVING_ROOT,
  };
  if (nativeV2) {
    const {prepareApprovedNativeV2Cut}=await import('./lib/approved-native-v2.mts');
    // Proposed exact body: independent native approval and current witnesses
    // still required within the original atomic pointer transaction.
    dto=await prepareApprovedNativeV2Cut(dto,receipt.cutDigest,review,mediaConfig);
    if(approvedDelivery){const {parseCatalogSourceScope,assertCatalogScopeDto}=await import('./lib/catalog-source-scope.mts');assertCatalogScopeDto(dto,parseCatalogSourceScope(process.env.DAIBILET_CATALOG_SOURCE_SCOPE));}
  } else {
    if (approvedDelivery && hasCutMedia(review)) {
      const { verifyProtectedCurrentCatalogMedia } = await import('./lib/current-media-preflight.mts');
      await verifyProtectedCurrentCatalogMedia(dto, receipt.cutDigest, review, mediaConfig);
    }
    const { projectCityFirstWithoutUnverifiedActions, assertApprovedCityFirstParity } = await import('./lib/project-cityfirst-admission.mts');
    const projected = projectCityFirstWithoutUnverifiedActions(dto);
    if (approvedDelivery) assertApprovedCityFirstParity(dto, projected);
    dto = projected;
  }
  text = JSON.stringify(dto);
  sha = sha256(text);
}

const semantic = sha256(JSON.stringify(stableCatalog(dto, hashPlaces)));
// Test-only: derive sidecars from the already reviewed and sanitized combined cut,
// not the untrusted producer rows. Keep the original semantic quarantine identity.
if (approvedDelivery && process.env.DAIBILET_CITYFIRST_PHYSICAL_APPROVED === '1') {
  const root=process.env.DAIBILET_CITYFIRST_PHYSICAL_ROOT;
  if(!root)throw Error('approved physical sidecar root required');
  const {prepareApprovedPhysicalSidecar}=await import('./lib/prepare-cityfirst-physical-sidecar.mts');
  dto=prepareApprovedPhysicalSidecar(dto,root);
  text=JSON.stringify(dto);
  sha=sha256(text);
}
if (cityFirstReview && process.env.DAIBILET_CITYFIRST_PHYSICAL_LAB_ROOT) {
  const { prepareAdmittedPhysicalSidecar } = await import('./lib/prepare-cityfirst-physical-sidecar.mts');
  dto = prepareAdmittedPhysicalSidecar(dto, process.env.DAIBILET_CITYFIRST_PHYSICAL_LAB_ROOT,
    Boolean(process.env.DAIBILET_PG_REVIEW_PLACES_SCOPE));
  text = JSON.stringify(dto);
  sha = sha256(text);
}
// Preview reports only the deterministic body hash for an independent reviewer.
// No database connection, approval issuance, rights change or pointer mutation.
if (previewOnly) {
  console.log(JSON.stringify({event:'catalog_pointer_native_v2_preview',sha,semantic,builtAt:dto.builtAt,
    mediaGeneration:dto.localMediaAuthorityV2.generation,authoritySha256:dto.localMediaAuthorityV2.authoritySha256,
    status:'REQUIRES_INDEPENDENT_NATIVE_APPROVAL'}));
  process.exit(0);
}
const nativeV2Contract = nativeV2 ? ", pg_get_functiondef(to_regprocedure('catalog_pointer.assert_delivery_v2(text)')), pg_get_functiondef(to_regprocedure('catalog_pointer.commercial_witness_v2(text)')), pg_get_viewdef('catalog_pointer.active_snapshot'::regclass,true)" : "";
const nativeV2AccessGuard = nativeV2 ? [
  " OR has_table_privilege(r.oid,'catalog_pointer.delivery_approval_v2','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')",
  " OR has_any_column_privilege(r.oid,'catalog_pointer.delivery_approval_v2','SELECT,INSERT,UPDATE')",
  " OR has_table_privilege(r.oid,'catalog_pointer.media_authority_v2','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')",
  " OR has_any_column_privilege(r.oid,'catalog_pointer.media_authority_v2','SELECT,INSERT,UPDATE')",
  " OR has_function_privilege(r.oid,to_regprocedure('catalog_pointer.assert_delivery_v2(text)'),'EXECUTE')",
  " OR has_function_privilege(r.oid,to_regprocedure('catalog_pointer.commercial_witness_v2(text)'),'EXECUTE')",
].join('') : "";
const { prisma, disconnectPrisma, databaseUrl } = await import(pathToFileURL(backend.resolve('@daibilet/db')).href);
if (databaseUrl !== publisherUrl) {
  await disconnectPrisma();
  throw new Error('CATALOG_PUBLISHER_DATASOURCE_PREINITIALIZED');
}
try {
  const [{ epoch, active }] = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '1s'");
      // Native V2 verifies the entire physical commerce roster under ordered locks.
      // Real TC_ONLY staging (34,827 events) timed out at 8s; the tuned plan completed in 11.34s.
      // Preserve the 1s conflict timeout and existing legacy limit; bound only this V2 transaction.
      if (nativeV2) {
        await tx.$executeRawUnsafe("SET LOCAL enable_nestloop = off");
        await tx.$executeRawUnsafe("SET LOCAL work_mem = '64MB'");
      }
      await tx.$executeRawUnsafe(nativeV2 ? "SET LOCAL statement_timeout = '25s'" : "SET LOCAL statement_timeout = '8s'");
      if (approvedDatabase) {
        const [authority] = await tx.$queryRawUnsafe(`
          SELECT current_database() AS db, session_user AS login, current_user AS role,
            json_build_array(
              pg_get_functiondef(to_regprocedure('catalog_pointer.assert_review_admission(text)')),
              pg_get_functiondef(to_regprocedure('catalog_pointer.publish_local(text,text,bigint,text,text)')),
              pg_get_functiondef(to_regprocedure('catalog_pointer.rollback_local(bigint,text)'))${nativeV2Contract}
            ) AS contract,
            EXISTS (
              SELECT 1 FROM pg_roles r WHERE (r.rolname=current_user OR pg_has_role(r.oid,'MEMBER'))
              AND (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls
                OR has_schema_privilege(r.oid,'catalog_pointer','CREATE')
                OR has_function_privilege(r.oid,to_regprocedure('catalog_pointer.rollback_local(bigint,text)'),'EXECUTE')
                OR has_table_privilege(r.oid,'catalog_pointer.pointer','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
                OR has_any_column_privilege(r.oid,'catalog_pointer.pointer','INSERT,UPDATE')
                OR has_table_privilege(r.oid,'catalog_pointer.artifact','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
                OR has_any_column_privilege(r.oid,'catalog_pointer.artifact','INSERT,UPDATE')
                OR has_table_privilege(r.oid,'catalog_pointer.seen','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
                OR has_any_column_privilege(r.oid,'catalog_pointer.seen','INSERT,UPDATE')${nativeV2AccessGuard})
            ) AS unsafe
        `);
        if (authority?.db !== approvedDatabase.db || authority.login !== approvedDatabase.role ||
            authority.role !== approvedDatabase.role || authority.unsafe !== false ||
            !Array.isArray(authority.contract) || !authority.contract.every(definition => typeof definition === 'string') ||
            sha256(JSON.stringify(authority.contract)) !== process.env.DAIBILET_PG_CATALOG_ADMISSION_SHA256) {
          throw new Error('CATALOG_DELIVERY_DB_CONTRACT_HOLD');
        }
      }
      if (combinedCut) {
        const [{ ready }] = await tx.$queryRawUnsafe(
          "SELECT to_regprocedure('catalog_pointer.assert_review_admission(text)') IS NOT NULL AS ready",
        );
        if (!ready) throw new Error('TRANSACTIONAL_CATALOG_ADMISSION_HOLD');
        if (Date.now() >= dto.expiresAt) throw new Error('combined catalog cut expired');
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
    { maxWait: 500, timeout: nativeV2 ? 35000 : 12000 },
  );
  console.log(
    JSON.stringify({ event: 'catalog_pointer_local_result', epoch: String(epoch), active, sha, runId }),
  );
  if (combinedCut && !active) process.exitCode = 1;
} finally {
  await disconnectPrisma();
}
