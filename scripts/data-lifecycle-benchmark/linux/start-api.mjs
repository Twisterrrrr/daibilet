import { pathToFileURL } from 'node:url';
const entry = process.argv[2];
if (!entry) throw new Error('API entry path is required');
const { startServer } = await import(pathToFileURL(entry).href);
startServer({ host: '0.0.0.0', warmPublicOnStartup: false, warmAdminOnStartup: false });
