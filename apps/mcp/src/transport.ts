import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import type { Context } from 'hono';
import type { McpAuthVariables } from './auth.js';
import type { CommerceClient } from './client/commerceClient.js';
import { registerTwiggyTools } from './tools/index.js';

export interface McpSessionEntry {
  transport: WebStandardStreamableHTTPServerTransport;
  server: McpServer;
  userId: string;
  token: string;
  lastActiveAt: number;
}

export interface McpTransportOptions {
  commerce: CommerceClient;
  stateless?: boolean;
  sessionTtlMs?: number;
}

const DEFAULT_SESSION_TTL_MS = 30 * 60 * 1000;

export class McpSessionManager {
  private readonly sessions = new Map<string, McpSessionEntry>();
  private readonly commerce: CommerceClient;
  private readonly stateless: boolean;
  private readonly sessionTtlMs: number;
  private readonly sweepTimer: ReturnType<typeof setInterval>;

  constructor(options: McpTransportOptions) {
    this.commerce = options.commerce;
    this.stateless = options.stateless ?? process.env.MCP_STATELESS === 'true';
    this.sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;

    this.sweepTimer = setInterval(() => {
      void this.evictExpiredSessions();
    }, 5 * 60 * 1000);
    this.sweepTimer.unref();
  }

  private createServer(getToken: () => string): McpServer {
    const server = new McpServer({
      name: 'twiggy-genie-mcp',
      version: '0.1.0',
    });
    registerTwiggyTools(server, this.commerce, getToken);
    return server;
  }

  private async evictExpiredSessions(): Promise<void> {
    const cutoff = Date.now() - this.sessionTtlMs;
    for (const [sid, entry] of this.sessions.entries()) {
      if (entry.lastActiveAt < cutoff) {
        this.sessions.delete(sid);
        await entry.server.close().catch(() => undefined);
      }
    }
  }

  async closeAll(): Promise<void> {
    clearInterval(this.sweepTimer);
    const entries = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.all(entries.map((e) => e.server.close().catch(() => undefined)));
  }

  getSessionCount(): number {
    return this.sessions.size;
  }

  async handlePost(
    c: Context<{ Variables: McpAuthVariables }>,
  ): Promise<Response> {
    const auth = c.get('auth');
    const token = c.get('token');
    const sessionId = c.req.header('mcp-session-id');

    if (sessionId) {
      const existing = this.sessions.get(sessionId);
      if (!existing) {
        return c.json(
          {
            jsonrpc: '2.0',
            error: { code: -32001, message: 'Session not found' },
            id: null,
          },
          404,
        );
      }
      if (existing.userId !== auth.sub) {
        return c.json(
          {
            jsonrpc: '2.0',
            error: {
              code: -32001,
              message: 'Forbidden: session belongs to another user',
            },
            id: null,
          },
          403,
        );
      }
      existing.token = token;
      existing.lastActiveAt = Date.now();
      return existing.transport.handleRequest(c.req.raw);
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        {
          jsonrpc: '2.0',
          error: { code: -32700, message: 'Parse error: Invalid JSON' },
          id: null,
        },
        400,
      );
    }

    if (this.stateless) {
      const server = this.createServer(() => token);
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await server.connect(transport);
      try {
        return await transport.handleRequest(c.req.raw, { parsedBody: body });
      } finally {
        await server.close().catch(() => undefined);
      }
    }

    if (!isInitializeRequest(body)) {
      return c.json(
        {
          jsonrpc: '2.0',
          error: {
            code: -32000,
            message: 'Bad Request: No valid session ID provided',
          },
          id: null,
        },
        400,
      );
    }

    let sessionEntry: McpSessionEntry | undefined;
    const server = this.createServer(() => sessionEntry?.token ?? token);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: true,
      onsessioninitialized: (sid) => {
        sessionEntry = {
          transport,
          server,
          userId: auth.sub,
          token,
          lastActiveAt: Date.now(),
        };
        this.sessions.set(sid, sessionEntry);
      },
      onsessionclosed: (sid) => {
        this.sessions.delete(sid);
      },
    });

    await server.connect(transport);
    return transport.handleRequest(c.req.raw, { parsedBody: body });
  }

  async handleSessionRequest(
    c: Context<{ Variables: McpAuthVariables }>,
  ): Promise<Response> {
    const auth = c.get('auth');
    const token = c.get('token');
    const sessionId = c.req.header('mcp-session-id');

    if (!sessionId) {
      return c.json(
        {
          jsonrpc: '2.0',
          error: { code: -32000, message: 'Bad Request: Missing mcp-session-id' },
          id: null,
        },
        400,
      );
    }

    const existing = this.sessions.get(sessionId);
    if (!existing) {
      return c.json(
        {
          jsonrpc: '2.0',
          error: { code: -32001, message: 'Session not found' },
          id: null,
        },
        404,
      );
    }

    if (existing.userId !== auth.sub) {
      return c.json(
        {
          jsonrpc: '2.0',
          error: {
            code: -32001,
            message: 'Forbidden: session belongs to another user',
          },
          id: null,
        },
        403,
      );
    }

    existing.token = token;
    existing.lastActiveAt = Date.now();
    return existing.transport.handleRequest(c.req.raw);
  }
}
