import './bootstrap-env.js';
import { startEditorialMcpServer } from './editorial-gateway-mcp.js';

const server = startEditorialMcpServer();
server.on('listening', () => {
  const address = server.address();
  if (address && typeof address === 'object') console.info(`Editorial MCP listening on ${address.address}:${address.port}`);
});
server.on('error', (error) => {
  console.error(`Editorial MCP failed to start: ${error.message}`);
  process.exitCode = 1;
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
