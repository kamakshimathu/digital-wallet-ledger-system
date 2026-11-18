import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Suites share one bounded PostgreSQL server. Their internal concurrent requests,
  // barriers, session counts and assertions remain fully concurrent and unchanged.
  test: { environment: 'node', include: ['tests/**/*.test.ts'], testTimeout: 15000, fileParallelism: false },
});
