import { describe, expect, it } from 'vitest';
import { parseEnv } from '../src/config/env.js';

describe('configuration', () => {
  it('requires PostgreSQL configuration', () => {
    expect(() => parseEnv({})).toThrow();
    expect(() => parseEnv({ DATABASE_URL: 'https://example.com' })).toThrow();
  });
  it('validates ports and pool size', () => {
    const input = { DATABASE_URL: 'postgresql://localhost/wallet' };
    expect(parseEnv(input).PORT).toBe(3000);
    expect(() => parseEnv({ ...input, PORT: '0' })).toThrow();
    expect(() => parseEnv({ ...input, DATABASE_POOL_MAX: '-1' })).toThrow();
  });
});
