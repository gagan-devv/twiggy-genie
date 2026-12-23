import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { requireMcpAuth, type McpAuthVariables } from './auth.js';
import {
  HttpCommerceClient,
  type CommerceClient,
} from './client/commerceClient.js';
import { McpSessionManager } from './transport.js';

export interface CreateMcpAppOptions {
  commerce?: CommerceClient;
  jwtSecret?: string;
  stateless?: boolean;
  sessionTtlMs?: number;
}

export interface McpAppBundle {
  app: Hono<{ Variables: McpAuthVariables }>;
  sessions: McpSessionManager;
}

export function createMcpApp(options?: CreateMcpAppOptions): McpAppBundle {
  const app = new Hono<{ Variables: McpAuthVariables }>();
  const commerce = options?.commerce ?? new HttpCommerceClient();
  const sessions = new McpSessionManager({
    commerce,
    stateless: options?.stateless,
    sessionTtlMs: options?.sessionTtlMs,
  });

  app.use(
    '*',
    cors({
      origin: '*',
      allowHeaders: [
        'Authorization',
        'Content-Type',
        'mcp-session-id',
        'Last-Event-ID',
      ],
      exposeHeaders: ['mcp-session-id'],
      allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    }),
  );

  app.get('/health', (c) => c.json({ ok: true, service: 'twiggy-mcp' }));

  app.use('/mcp', requireMcpAuth(options?.jwtSecret));

  app.post('/mcp', (c) => sessions.handlePost(c));
  app.get('/mcp', (c) => sessions.handleSessionRequest(c));
  app.delete('/mcp', (c) => sessions.handleSessionRequest(c));

  return { app, sessions };
}
