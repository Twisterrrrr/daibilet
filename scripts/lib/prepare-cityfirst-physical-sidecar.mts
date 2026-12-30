/** Only the disposable CityFirst review path may call this helper.
 * Production admission remains unchanged until durable sidecar delivery is independently accepted. */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { writePhysicalProjection } from '../../apps/backend/src/cityfirst-physical-projection.js';
import { prepareTypedCityProjection, serializeProjectionReferences } from '../../apps/backend/src/cityfirst-typed-projection.js';
import { matchesCatalogQuery } from '../../apps/backend/src/public-catalog.dto.js';
import { isPublicCatalogExcludedMuseumAdmission, isTemporaryHpComboListingExcluded } from '../../apps/backend/src/public-catalog-exclusions.js';
import { sessionHasCoverImage } from '../../apps/backend/src/public-catalog-grouping.js';
import type { PublicSessionDto } from '../../apps/backend/src/types/public.js';

export function prepareAdmittedPhysicalSidecar(
  dto: { builtAt: number; sessions: PublicSessionDto[]; placesV1?: unknown; indexes?: Record<string, unknown> },
  root: string,
  allowWithoutCover: boolean,
) {
  if (process.env.NODE_ENV !== 'test' || !path.isAbsolute(root) || !fs.lstatSync(root).isDirectory())
    throw Error('disposable review directory and NODE_ENV=test required');
  const sessions = dto.sessions.map(row => {
    const publicPageSlug = row.eventPagePublishedSlug || row.eventPageIndexableSlug;
    return row.eventPageSlug && row.eventPageSlug !== publicPageSlug
      ? { ...row, eventPageSlug: publicPageSlug ?? null } : row;
  });
  const sourceSessionsSha256 = createHash('sha256').update(JSON.stringify(sessions)).digest('hex');
  const visible = sessions.filter(r=>!isPublicCatalogExcludedMuseumAdmission(r)&&!isTemporaryHpComboListingExcluded(r)&&(allowWithoutCover||sessionHasCoverImage(r)));
  const target = path.join(root,'review-'+randomUUID());
  const {manifestBody} = writePhysicalProjection(target,{builtAt:dto.builtAt,sessions,placesV1:dto.placesV1},sourceSessionsSha256,visible,matchesCatalogQuery);
  const manifestSha256 = createHash('sha256').update(manifestBody).digest('hex');
  fs.renameSync(target,path.join(root,manifestSha256));
  return {
    ...dto,
    indexes: {
      ...dto.indexes,
      typedCityV1: serializeProjectionReferences(prepareTypedCityProjection(sessions,matchesCatalogQuery)),
      physicalCityV1: {schemaVersion:1,manifestSha256,sourceSessionsSha256},
    },
  };
}
