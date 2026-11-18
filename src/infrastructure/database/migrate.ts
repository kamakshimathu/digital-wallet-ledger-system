import { parseEnv } from '../../config/env.js';
import { createPool } from './pool.js';
import { runMigrations } from './migrations.js';

async function main() {
  const env = parseEnv(process.env);
  const pool = createPool(env.MIGRATION_DATABASE_URL ?? env.DATABASE_URL, env.DATABASE_POOL_MAX);
  try {
    const executed = await runMigrations(pool);
    console.log(executed.length ? `Applied: ${executed.join(', ')}` : 'Database is up to date');
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error('Migration failed', error instanceof Error ? error.message : 'Unknown error');
  process.exitCode = 1;
});
