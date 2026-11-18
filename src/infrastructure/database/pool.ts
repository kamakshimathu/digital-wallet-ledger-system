import { Pool } from 'pg';

export function createPool(connectionString: string, max = 10) {
  const pool = new Pool({
    connectionString,
    max,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    statement_timeout: 10000,
    application_name: 'digital-wallet-ledger-system',
  });
  pool.on('error', (error) => console.error('Idle database connection error', error.message));
  // Keep pg's default BIGINT -> string conversion; never coerce money to Number.
  return pool;
}
