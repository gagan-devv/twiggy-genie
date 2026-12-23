import { SignJWT, jwtVerify } from 'jose';
import { JwtPayloadSchema, type JwtPayload } from './schemas.js';

const DEFAULT_DEV_SECRET = 'twiggy-genie-dev-jwt-secret-change-in-prod';

export function getJwtSecret(secretOverride?: string): Uint8Array {
  const raw = secretOverride ?? process.env.JWT_SECRET;
  if (!raw) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('JWT_SECRET must be set in production');
    }
    return new TextEncoder().encode(DEFAULT_DEV_SECRET);
  }
  return new TextEncoder().encode(raw);
}

export async function signJwt(
  payload: JwtPayload,
  options?: { secret?: string; expiresIn?: string },
): Promise<string> {
  const secret = getJwtSecret(options?.secret);
  return new SignJWT({ email: payload.email, role: payload.role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(payload.sub)
    .setIssuedAt()
    .setExpirationTime(options?.expiresIn ?? '24h')
    .sign(secret);
}

export async function verifyJwt(
  token: string,
  options?: { secret?: string },
): Promise<JwtPayload> {
  const secret = getJwtSecret(options?.secret);
  const { payload } = await jwtVerify(token, secret, { algorithms: ['HS256'] });
  return JwtPayloadSchema.parse({
    sub: payload.sub,
    email: payload.email,
    role: payload.role,
  });
}
