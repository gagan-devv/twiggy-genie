import { randomUUID } from 'node:crypto';
import {
  UserProfileSchema,
  verifyJwt,
  type UserProfile,
} from '@twiggy/shared';
import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import { applyTurnConstraints, logFailure, runAgentTurn } from './agent-loop.js';
import { createGemmaClient, ModelUnavailableError, redactSecrets } from './gemma.js';
import { createHttpMcpClient } from './mcp-client.js';
import { SessionStore } from './session-store.js';
import type { LlmClientLike, McpClientLike } from './types.js';

const ChatRequestSchema = z.object({
  session_id: z.string().min(1).max(120).optional(),
  message: z.string().min(1).max(2000),
  profile_override: UserProfileSchema.partial().optional(),
});

const ResetRequestSchema = z.object({
  session_id: z.string().min(1).max(120),
});

export interface AgentAppDeps {
  apiBaseUrl?: string;
  mcpUrl?: string;
  jwtSecret?: string;
  sessionStore?: SessionStore;
  createLlm?: () => LlmClientLike;
  createMcp?: (jwtToken: string) => Promise<McpClientLike>;
  fetchProfile?: (jwtToken: string) => Promise<UserProfile>;
}

async function defaultFetchProfile(apiBaseUrl: string, jwtToken: string): Promise<UserProfile> {
  const res = await fetch(`${apiBaseUrl}/me/profile`, {
    headers: { Authorization: `Bearer ${jwtToken}` },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch profile from API (${res.status})`);
  }
  const body = (await res.json()) as { profile?: unknown };
  return UserProfileSchema.parse(body.profile ?? body);
}

/**
 * Anything unexpected: a JSON error for the client, the cause only in the server log. With a session,
 * the body carries its id: it keeps the limits the message stated, and the client goes on with it.
 */
function internalError(c: Context, err: unknown, sessionId?: string) {
  const detail = err instanceof Error ? (err.stack ?? `${err.name}: ${err.message}`) : String(err);
  console.error(`[agent] ${c.req.method} ${c.req.path} failed: ${redactSecrets(detail)}`);
  return c.json(
    {
      error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on our side. Please try again.' },
      ...(sessionId === undefined ? {} : { session_id: sessionId }),
    },
    500,
  );
}

export function createAgentApp(deps: AgentAppDeps = {}): Hono {
  const apiBaseUrl =
    deps.apiBaseUrl ?? process.env.API_URL ?? process.env.API_BASE_URL ?? 'http://localhost:3001';
  const mcpUrl = deps.mcpUrl ?? process.env.MCP_URL ?? 'http://localhost:3002/mcp';
  const jwtSecret = deps.jwtSecret ?? process.env.JWT_SECRET ?? 'twiggy-dev-secret-change-me';
  const store = deps.sessionStore ?? new SessionStore();

  const app = new Hono();
  app.use('*', cors());

  app.onError((err, c) => internalError(c, err));

  app.get('/health', (c) => {
    return c.json({ ok: true, service: 'twiggy-agent' });
  });

  app.post('/agent/reset', async (c) => {
    const authHeader = c.req.header('authorization') ?? '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      return c.json({ error: { code: 'UNAUTHORIZED', message: 'Missing Bearer token' } }, 401);
    }
    let userId: string;
    try {
      const payload = await verifyJwt(token, { secret: jwtSecret });
      userId = payload.sub;
    } catch {
      return c.json({ error: { code: 'UNAUTHORIZED', message: 'Invalid token' } }, 401);
    }

    const body = await c.req.json().catch(() => ({}));
    const parsed = ResetRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'session_id is required' } }, 400);
    }
    store.delete(userId, parsed.data.session_id);
    return c.json({ ok: true });
  });

  app.post('/agent/chat', async (c) => {
    const authHeader = c.req.header('authorization') ?? '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      return c.json({ error: { code: 'UNAUTHORIZED', message: 'Missing Bearer token' } }, 401);
    }

    let userId: string;
    try {
      const payload = await verifyJwt(token, { secret: jwtSecret });
      userId = payload.sub;
    } catch {
      return c.json({ error: { code: 'UNAUTHORIZED', message: 'Invalid token' } }, 401);
    }

    const rawBody = await c.req.json().catch(() => null);
    const parsed = ChatRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid chat request',
            details: parsed.error.issues,
          },
        },
        400,
      );
    }

    const sessionId = parsed.data.session_id ?? randomUUID();
    let session = store.get(userId, sessionId);
    if (!session) {
      const baseProfile = deps.fetchProfile
        ? await deps.fetchProfile(token)
        : await defaultFetchProfile(apiBaseUrl, token);
      const effectiveProfile: UserProfile = {
        ...baseProfile,
        ...(parsed.data.profile_override ?? {}),
      };
      session = store.getOrCreate(userId, sessionId, effectiveProfile);
    }

    // From here on every error answer carries the session id.
    let mcp: McpClientLike | undefined;
    try {
      // Before anything that can fail, so that a stated allergy outlives the failure.
      const patch = applyTurnConstraints(session, parsed.data.message);
      const llm = deps.createLlm ? deps.createLlm() : createGemmaClient();
      mcp = deps.createMcp ? await deps.createMcp(token) : await createHttpMcpClient(mcpUrl, token);

      const response = await runAgentTurn({
        session,
        message: parsed.data.message,
        patch,
        mcp,
        llm,
      });
      return c.json(response);
    } catch (err) {
      if (!(err instanceof ModelUnavailableError)) return internalError(c, err, session.session_id);
      return c.json(
        {
          error: {
            code: 'MODEL_UNAVAILABLE',
            message:
              'The assistant is not available right now. Nothing was changed: your cart and orders are as before. Please try again in a moment.',
          },
          // The session keeps the limits the message stated; the client needs its id to go on with it.
          session_id: session.session_id,
        },
        503,
      );
    } finally {
      // The answer is already decided; a failed close must not turn it into an error.
      try {
        await mcp?.close?.();
      } catch (err) {
        logFailure('closing the MCP client failed', err);
      }
    }
  });

  return app;
}
