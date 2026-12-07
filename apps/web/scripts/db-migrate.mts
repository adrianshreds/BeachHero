// Applies db/migrations in order to a PostgreSQL database and records them.
// Usage: BEACHHERO_ADMIN_DB_URL=postgresql://... node --experimental-strip-types scripts/db-migrate.mts [--status]
// The URL (it may hold a password) comes from the environment, never the command line, where every
// account on the machine could read it. It must name a role that may create roles and schemas
// (the operator over the local socket, or the disposable test superuser); the application login never
// runs migrations.
// Each file runs in one transaction. A file that was applied is never run
// again, and a changed file is refused.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";

export const migrationsDirectory = fileURLToPath(new URL("../../../db/migrations/", import.meta.url));

export type MigrationFile = { version: string; name: string; sql: string; checksum: string };

export function readMigrations(directory = migrationsDirectory): MigrationFile[] {
  return readdirSync(directory).filter((file) => /^\d{14}_[a-z0-9_]+\.sql$/.test(file)).sort().map((file) => {
    const sql = readFileSync(`${directory}${file}`, "utf8");
    return { version: file.slice(0, 14), name: file.slice(15, -4), sql, checksum: createHash("sha256").update(sql).digest("hex") };
  });
}

export async function migrate(databaseUrl: string, { directory = migrationsDirectory, log = () => {} } = {}) {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query("create schema if not exists beachhero_migrations");
    await client.query(`create table if not exists beachhero_migrations.applied (
      version text primary key, name text not null, checksum text not null, applied_at timestamptz not null default now())`);
    // Two operators must not migrate at once.
    await client.query("select pg_advisory_lock(1112032077)");
    const done = new Map((await client.query<{ version: string; checksum: string }>(
      "select version, checksum from beachhero_migrations.applied")).rows.map((row) => [row.version, row.checksum]));
    for (const migration of readMigrations(directory)) {
      const known = done.get(migration.version);
      if (known) {
        if (known !== migration.checksum) throw new Error(`Migration ${migration.version}_${migration.name} changed after it was applied`);
        continue;
      }
      log(`applying ${migration.version}_${migration.name}`);
      await client.query("begin");
      try {
        await client.query(migration.sql);
        await client.query("insert into beachhero_migrations.applied (version, name, checksum) values ($1, $2, $3)",
          [migration.version, migration.name, migration.checksum]);
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw new Error(`Migration ${migration.version}_${migration.name} failed: ${(error as Error).message}`, { cause: error });
      }
      applied.push(migration.version);
    }
  } finally {
    await client.end();
  }
  return applied;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [flag, ...extra] = process.argv.slice(2);
  const url = process.env.BEACHHERO_ADMIN_DB_URL;
  if (!url || extra.length || (flag !== undefined && flag !== "--status")) {
    throw new Error("usage: BEACHHERO_ADMIN_DB_URL=<url> db-migrate.mts [--status]  (the URL is never taken from the command line)");
  }
  if (flag === "--status") {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    const { rows } = await client.query("select version, name, applied_at from beachhero_migrations.applied order by version");
    await client.end();
    for (const row of rows) console.log(`${row.version} ${row.name}`);
    const pending = readMigrations().filter((m) => !rows.some((r) => r.version === m.version));
    console.log(`${rows.length} applied, ${pending.length} pending`);
  } else {
    const applied = await migrate(url, { log: (line) => console.log(line) });
    console.log(`${applied.length} migration(s) applied`);
  }
}
