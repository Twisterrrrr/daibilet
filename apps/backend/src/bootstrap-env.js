import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRootEnv } from './env.ts';

const backendDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(backendDirectory, '..', '..', '..');

// This side-effect module must be imported before modules that initialize Prisma.
// The backend's raw pg pool already loads the root .env; Prisma must see the same URL.
// The isolated Editorial sandbox must inherit only its explicitly supplied
// test configuration; never hydrate repository .env credentials into it.
if (process.env.DAIBILET_EDITORIAL_SANDBOX_ID !== 'isolated-test') {
  loadRootEnv(projectRoot);
}
