import { z } from 'zod';
import { parseEnv } from '../../config/env.js';
import { createPool } from './pool.js';
import { provisionRuntimeLogins } from './runtimeLogins.js';

async function main() {
  const env = parseEnv(process.env);
  const passwords = z.object({
    API_DATABASE_PASSWORD: z.string().min(8),
    WORKER_DATABASE_PASSWORD: z.string().min(8),
  }).parse(process.env);
  const pool = createPool(env.MIGRATION_DATABASE_URL ?? env.DATABASE_URL);
  try {
    await provisionRuntimeLogins(pool, { api: passwords.API_DATABASE_PASSWORD, worker: passwords.WORKER_DATABASE_PASSWORD });
    console.log('Restricted API and worker database logins provisioned');
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error('Runtime provisioning failed', error instanceof Error ? error.message : 'Unknown error');
  process.exitCode = 1;
});
