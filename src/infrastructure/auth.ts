import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { positiveInteger } from '../domain/transfer.js';
import { HttpError } from '../domain/http.js';

const claims = z.object({ sub: positiveInteger, exp: z.number().int().positive(), aud: z.literal('wallet-api-v1') }).strict();

/** Trusted issuer only: never expose this function through an HTTP endpoint. */
export function issueToken(secret: string, userId: string, expiresAt: number): string {
  const payload = Buffer.from(JSON.stringify(claims.parse({ sub: userId, exp: expiresAt, aud: 'wallet-api-v1' }))).toString('base64url');
  return `${payload}.${createHmac('sha256', secret).update(payload).digest('base64url')}`;
}

export function authenticate(header: string | undefined, secret: string | undefined): string {
  if (!secret || Buffer.byteLength(secret) < 32) throw new HttpError(503, 'AUTH_UNAVAILABLE', 'Authentication is not configured');
  const match = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(header ?? '');
  if (!match || header!.length > 2048) throw new HttpError(401, 'UNAUTHORIZED', 'A valid bearer token is required');
  const payload = match[1]!;
  const signature = Buffer.from(match[2]!, 'base64url');
  const expected = createHmac('sha256', secret).update(payload).digest();
  if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) throw new HttpError(401, 'UNAUTHORIZED', 'Invalid bearer token');
  let decoded: unknown;
  try { decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); }
  catch { throw new HttpError(401, 'UNAUTHORIZED', 'Invalid bearer token'); }
  const parsed = claims.safeParse(decoded);
  if (!parsed.success || parsed.data.exp <= Math.floor(Date.now() / 1000)) throw new HttpError(401, 'UNAUTHORIZED', 'Invalid or expired bearer token');
  return parsed.data.sub;
}
