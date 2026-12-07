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
    -- The email sign-in code (src/lib/better-auth/sign-in-code-store.ts): one row per requesting browser,
    -- no email address, IP address or usable token in the clear. Expired rows are purged when a code is issued.
    create table if not exists sign_in_code (
      id text primary key,
      intent_hash text not null unique,
      link_hash text not null unique,
      code_hash text not null,
      sealed text not null,
      purpose text not null,
      attempts integer not null default 0,
      expires_at timestamptz not null,
      created_at timestamptz not null default now()
    );
    create index if not exists sign_in_code_expires on sign_in_code (expires_at);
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
