import 'dotenv/config';
import { z } from 'zod';

const databaseUrl = z.url().refine((value) => /^postgres(ql)?:\/\//.test(value), 'Must be a PostgreSQL URL');
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: databaseUrl,
  AUTH_TOKEN_SECRET: z.preprocess((value) => value === '' ? undefined : value, z.string().min(32).optional()),
  MIGRATION_DATABASE_URL: databaseUrl.optional(),
  WORKER_DATABASE_URL: databaseUrl.optional(),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().max(100).default(10),
  RECONCILIATION_SCHEDULE_ENABLED: z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
  RECONCILIATION_HOUR_UTC: z.coerce.number().int().min(0).max(23).default(0),
  RECONCILIATION_MINUTE_UTC: z.coerce.number().int().min(0).max(59).default(5),
  RECONCILIATION_POLL_MS: z.coerce.number().int().min(100).max(60000).default(5000),
  LLM_PROVIDER:z.literal('mock').default('mock'),
  LLM_TIMEOUT_MS:z.coerce.number().int().min(100).max(5000).default(2000),
});

export function parseEnv(input: NodeJS.ProcessEnv) {
  return schema.parse(input);
}
