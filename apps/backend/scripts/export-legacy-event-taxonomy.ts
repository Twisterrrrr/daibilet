import { disconnectPrisma } from '@daibilet/db';
import { projectLegacyTaxonomyForCatalogCandidates } from '../src/public-catalog.dto.js';

if (process.argv.length !== 3 || process.argv[2] !== '--export-legacy-candidates') {
  throw new Error('Usage: tsx scripts/export-legacy-event-taxonomy.ts --export-legacy-candidates');
}
try {
  console.log(JSON.stringify(await projectLegacyTaxonomyForCatalogCandidates()));
} finally {
  await disconnectPrisma();
}