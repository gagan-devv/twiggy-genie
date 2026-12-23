import type { MiddlewareHandler } from 'hono';
import { ERROR_CODES, verifyJwt, type JwtPayload } from '@twiggy/shared';

export type McpAuthVariables = {
  auth: JwtPayload;
  token: string;
};

export function requireMcpAuth(jwtSecret?: string): MiddlewareHandler<{
  Variables: McpAuthVariables;
}> {
  return async (c, next) => {
    const header = c.req.header('authorization');
    if (!header || !header.startsWith('Bearer ')) {
      c.header('WWW-Authenticate', 'Bearer');
      return c.json(
        {
          error: {
            code: ERROR_CODES.UNAUTHORIZED,
            message: 'Missing or invalid Bearer token',
          },
        },
        401,
      );
    }

    const token = header.slice('Bearer '.length).trim();
    if (!token) {
      c.header('WWW-Authenticate', 'Bearer');
      return c.json(
        {
          error: {
            code: ERROR_CODES.UNAUTHORIZED,
            message: 'Empty Bearer token',
          },
        },
        401,
      );
    }

    try {
      const payload = await verifyJwt(token, { secret: jwtSecret });
      c.set('auth', payload);
      c.set('token', token);
      await next();
    } catch {
      c.header('WWW-Authenticate', 'Bearer');
      return c.json(
        {
          error: {
            code: ERROR_CODES.UNAUTHORIZED,
            message: 'Invalid or expired Bearer token',
          },
        },
        401,
      );
    }
  };
}
