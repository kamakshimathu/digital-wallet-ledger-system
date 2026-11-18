import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { authenticate, issueToken } from '../src/infrastructure/auth.js';
import { parseEnv } from '../src/config/env.js';

describe('signed bearer authentication boundary', () => {
  const secret = randomBytes(32).toString('hex');
  it('accepts an unexpired authenticated BIGINT subject', () => {
    const token = issueToken(secret, '9007199254740993', Math.floor(Date.now() / 1000) + 60);
    expect(authenticate(`Bearer ${token}`, secret)).toBe('9007199254740993');
  });
  it('fails closed when no secret is configured', () => {
    expect(() => authenticate(undefined, undefined)).toThrow('Authentication is not configured');
    expect(() => authenticate(undefined, 'short')).toThrow('Authentication is not configured');
  });
  it('rejects tampering with the signed subject', () => {
    const token = issueToken(secret, '1', Math.floor(Date.now() / 1000) + 60);
    const signature = token.split('.')[1]!;
    const forged = Buffer.from(JSON.stringify({ sub: '2', exp: 9999999999, aud: 'wallet-api-v1' })).toString('base64url');
    expect(() => authenticate(`Bearer ${forged}.${signature}`, secret)).toThrow('Invalid bearer token');
  });
  it('rejects malformed bearer syntax and invalid token claims', () => {
    for (const header of [undefined, 'Bearer 1', 'Basic a.b', 'Bearer a.b', 'Bearer a.b.c']) expect(() => authenticate(header, secret)).toThrow();
    expect(() => issueToken(secret, '1.5', 9999999999)).toThrow();
  });
  it('validates configured secrets and permits an explicitly disabled empty configuration', () => {
    const input = { DATABASE_URL: 'postgresql://localhost/wallet' };
    expect(parseEnv({ ...input, AUTH_TOKEN_SECRET: '' }).AUTH_TOKEN_SECRET).toBeUndefined();
    expect(() => parseEnv({ ...input, AUTH_TOKEN_SECRET: 'short' })).toThrow();
  });
});
