import { getMigrations } from "better-auth/db/migration";
import type { buildConfig } from "../../src/lib/better-auth/config.ts";

export async function installAuthSchema({ auth, pool }: ReturnType<typeof buildConfig>) {
  const migrations = await getMigrations(auth.options);
  await migrations.runMigrations();

  await pool.query(`begin;
    create table if not exists settings_proof (
      id text primary key, expires_at timestamptz not null
    );
    create table if not exists auth_budget (
      bucket text primary key, count integer not null, expires_at timestamptz not null
    );
    create table if not exists legacy_link_challenge (
      id text primary key, user_id text not null references "user"(id) on delete cascade,
      verifier text not null, expires_at timestamptz not null
    );
    -- Existing private deletion functions are owned by the migration owner.
    grant select (id, email, "emailVerified"), delete on table "user" to postgres;
    grant select ("userId"), delete on table session to postgres;
    grant select (identifier, value), delete on table verification to postgres;
  commit;`);
}
