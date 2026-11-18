import type { Pool } from 'pg';

export function createHealthRepository(pool: Pool) {
  return {
    async checkConnection(): Promise<void> {
      await pool.query('SELECT 1');
    },
  };
}
