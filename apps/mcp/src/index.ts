import { serve } from '@hono/node-server';
import { createMcpApp } from './app.js';

const port = Number(process.env.MCP_PORT ?? process.env.PORT ?? 3002);
const { app, sessions } = createMcpApp();

const server = serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Twiggy MCP listening on http://localhost:${info.port}`);
});

const shutdown = async () => {
  await sessions.closeAll();
  server.close();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
