import type { Pool } from 'pg';

/** Administrative provisioning only. Never called by the API or worker. */
export async function provisionRuntimeLogins(
  pool: Pool,
  passwords: { api: string; worker: string },
  testSuffix = '',
) {
  if (!/^(_test_[0-9a-f]+)?$/.test(testSuffix)) throw new Error('Invalid runtime login suffix');
  if (passwords.api.length < 8 || passwords.worker.length < 8) throw new Error('Runtime passwords must have at least eight characters');
  const names = {
    api: `wallet_ledger_api${testSuffix}_login`,
    worker: `wallet_ledger_worker${testSuffix}_login`,
  };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const kind of ['api', 'worker'] as const) {
      const name = names[kind];
      const group = `wallet_ledger_${kind}`;
      const existing = await client.query<{ unsafe: boolean }>(
        `SELECT (NOT rolcanlogin OR NOT rolinherit OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls) AS unsafe
         FROM pg_roles WHERE rolname = $1`, [name],
      );
      if (existing.rows[0]?.unsafe) throw new Error(`Unsafe preexisting runtime login: ${name}`);
      const memberships = await client.query<{ rolname: string }>(
        `SELECT parent.rolname FROM pg_auth_members membership
         JOIN pg_roles parent ON parent.oid = membership.roleid
         JOIN pg_roles child ON child.oid = membership.member WHERE child.rolname = $1`, [name],
      );
      if (memberships.rows.some((row) => row.rolname !== group)) throw new Error(`Unexpected membership on ${name}`);
      // PostgreSQL DDL does not accept bind parameters for identifiers/passwords.
      // Server-side format %I/%L quotes both correctly; never print this result.
      const ddl = await client.query<{ sql: string }>(
        existing.rowCount
          ? "SELECT format('ALTER ROLE %I PASSWORD %L', $1::text, $2::text) AS sql"
          : "SELECT format('CREATE ROLE %I LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', $1::text, $2::text) AS sql",
        [name, passwords[kind]],
      );
      await client.query(ddl.rows[0]!.sql);
      const grant = await client.query<{ sql: string }>("SELECT format('GRANT %I TO %I', $1::text, $2::text) AS sql", [group, name]);
      await client.query(grant.rows[0]!.sql);
    }
    await client.query('COMMIT');
    return names;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
