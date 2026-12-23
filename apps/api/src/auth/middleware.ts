import type { MiddlewareHandler } from 'hono';
import { AppError, ERROR_CODES, verifyJwt, type JwtPayload } from '@twiggy/shared';

export interface AuthVariables {
  auth: JwtPayload;
}

export const requireAuth: MiddlewareHandler<{ Variables: AuthVariables }> = async (c, next) => {
  const header = c.req.header('authorization');
  if (!header || !header.startsWith('Bearer ')) {
    throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Missing or invalid Authorization header');
  }
  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Empty Bearer token');
  }
  try {
    const payload = await verifyJwt(token);
    c.set('auth', payload);
  } catch {
    throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Invalid or expired Bearer token');
  }
  await next();
};
