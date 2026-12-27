/**
 * Minimal forward-only migrator.
 *
 * Runs as the database owner (MIGRATION_DATABASE_URL). It also makes sure the
 * application role named in DATABASE_URL exists as a plain, non-superuser login role
 * and grants it exactly what it needs. Because the app role neither owns the tables
 * nor bypasses RLS, every query it makes is subject to the tenant policies.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

export async function migrate(adminUrl: string, appUrl: string, log = console.log): Promise<void> {
  const app = new URL(appUrl);
  const appRole = decodeURIComponent(app.username);
  const appPassword = decodeURIComponent(app.password);
  if (!appRole) throw new Error('DATABASE_URL must include a user name');

  const client = new Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query('select pg_advisory_lock(727274)');
    await client.query(`create table if not exists schema_migrations (
      name text primary key, applied_at timestamptz not null default now())`);

    const dir = join(__dirname, '..', '..', 'migrations');
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    const done = new Set((await client.query<{ name: string }>('select name from schema_migrations')).rows.map((r) => r.name));

    for (const file of files) {
      if (done.has(file)) continue;
      log(`applying ${file}`);
      await client.query('begin');
      try {
        await client.query(readFileSync(join(dir, file), 'utf8'));
        await client.query('insert into schema_migrations (name) values ($1)', [file]);
        await client.query('commit');
      } catch (err) {
        await client.query('rollback');
        throw err;
      }
    }

    const exists = await client.query('select 1 from pg_roles where rolname = $1', [appRole]);
    const verb = exists.rowCount ? 'alter' : 'create';
    const ddl = await client.query<{ sql: string }>(
      `select format('${verb} role %I login nosuperuser nobypassrls nocreatedb nocreaterole password %L', $1::text, $2::text) as sql`,
      [appRole, appPassword],
    );
    await client.query(ddl.rows[0]!.sql);

    const role = (await client.query<{ q: string }>('select quote_ident($1) as q', [appRole])).rows[0]!.q;
    const db = (await client.query<{ q: string }>('select quote_ident(current_database()) as q')).rows[0]!.q;
    await client.query(`grant connect on database ${db} to ${role}`);
    await client.query(`grant usage on schema public to ${role}`);
    await client.query(`grant select, insert, update, delete on all tables in schema public to ${role}`);
    await client.query(`revoke all on schema_migrations from ${role}`);
    await client.query(`revoke update, delete, truncate on audit_log from ${role}`);
    await client.query(`grant usage, select on all sequences in schema public to ${role}`);
    await client.query(`grant execute on function find_invite(text) to ${role}`);
    log(`migrations up to date; app role ${appRole} ready`);
  } finally {
    await client.query('select pg_advisory_unlock(727274)').catch(() => undefined);
    await client.end();
  }
}

if (require.main === module) {
  const adminUrl = process.env.MIGRATION_DATABASE_URL;
  const appUrl = process.env.DATABASE_URL;
  if (!adminUrl || !appUrl) {
    console.error('MIGRATION_DATABASE_URL and DATABASE_URL are required');
    process.exit(1);
  }
  migrate(adminUrl, appUrl).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
