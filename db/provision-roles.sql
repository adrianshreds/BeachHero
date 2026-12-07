-- The three application logins, created by the operator AFTER the migrations (db/migrations).
--
--   BEACHHERO_APP_PASSWORD=... BEACHHERO_AUTH_PASSWORD=... BEACHHERO_SWEEP_PASSWORD=... \
--     psql -X -v ON_ERROR_STOP=1 -d beachhero -f db/provision-roles.sql
--
-- The passwords are read from the ENVIRONMENT of the psql process (\getenv), so they never appear in
-- a process list. Callers that already pass psql variables (-v app_password=... auth_password=...
-- sweep_password=...) keep working, but the argument list of that command is visible to every account
-- on the machine: use the environment. The script also keeps the statements that carry a password out
-- of the server log, whatever log_statement says. Nothing in this file is a secret.
--
-- What it sets up:
--   * Neither login owns an object (apart from Better Auth's own schema), bypasses row security or
--     can use any database but `beachhero`: CONNECT is revoked from PUBLIC on `beachhero`, `postgres`
--     and `template1` and granted back to these logins on `beachhero` only. TEMP is revoked from
--     PUBLIC on `beachhero`: no application login creates temporary tables. This is defence in depth;
--     the first line of defence is pg_hba.conf (deploy/postgres/pg_hba.conf.example), which should
--     name these logins and this database only.
--
--   bh_app             The data pool. Holds NO privileges of its own: every call switches to
--                      anon / authenticated / beachhero_media_reader for one transaction
--                      (SET LOCAL ROLE), so the policies and functions decide. Never service_role.
--   bh_sweep           The operator timers (orphan sweep, draft expiry): may only call the
--                      beachhero_private.media_object_registered and expire_draft_* / stale_drafts functions.
--   bh_better_auth_app Better Auth's pool and the publication worker. Owns its private
--                      `better_auth` schema's tables and holds the narrow identity, clip verifier,
--                      avatar writer and legacy-backfill capabilities, nothing else.
\set ON_ERROR_STOP on

-- Passwords: psql variables if the caller set them, else the environment. Never printed or logged.
\if :{?app_password}
\else
  \getenv app_password BEACHHERO_APP_PASSWORD
\endif
\if :{?auth_password}
\else
  \getenv auth_password BEACHHERO_AUTH_PASSWORD
\endif
\if :{?sweep_password}
\else
  \getenv sweep_password BEACHHERO_SWEEP_PASSWORD
\endif
\if :{?app_password}
\if :{?auth_password}
\if :{?sweep_password}
\else
  do $$ begin raise exception 'BEACHHERO_SWEEP_PASSWORD is not set'; end $$;
\endif
\else
  do $$ begin raise exception 'BEACHHERO_AUTH_PASSWORD is not set'; end $$;
\endif
\else
  do $$ begin raise exception 'BEACHHERO_APP_PASSWORD is not set'; end $$;
\endif
-- The statements below carry passwords: keep them out of the server log, also when one fails.
set log_statement = 'none';
set log_min_error_statement = 'panic';
set log_min_duration_statement = -1;

select exists (select 1 from pg_catalog.pg_roles where rolname = 'bh_app') as app_exists \gset
\if :app_exists
  alter role bh_app login nobypassrls nosuperuser nocreatedb nocreaterole noinherit password :'app_password';
\else
  create role bh_app login nobypassrls nosuperuser nocreatedb nocreaterole noinherit password :'app_password';
\endif

select exists (select 1 from pg_catalog.pg_roles where rolname = 'bh_better_auth_app') as auth_exists \gset
\if :auth_exists
  alter role bh_better_auth_app login nobypassrls nosuperuser nocreatedb nocreaterole password :'auth_password';
\else
  create role bh_better_auth_app login nobypassrls nosuperuser nocreatedb nocreaterole password :'auth_password';
\endif

select exists (select 1 from pg_catalog.pg_roles where rolname = 'bh_sweep') as sweep_exists \gset
\if :sweep_exists
  alter role bh_sweep login nobypassrls nosuperuser nocreatedb nocreaterole noinherit password :'sweep_password';
\else
  create role bh_sweep login nobypassrls nosuperuser nocreatedb nocreaterole noinherit password :'sweep_password';
\endif
grant beachhero_sweeper to bh_sweep with inherit true, set false;

-- bh_app may SWITCH to the three request roles, and inherits nothing from them.
grant authenticated, anon, beachhero_media_reader to bh_app with inherit false, set true;
revoke service_role from bh_app;

grant beachhero_identity_bridge, beachhero_clip_verifier, beachhero_profile_avatar_writer
  to bh_better_auth_app;

create schema if not exists better_auth authorization bh_better_auth_app;

-- Only the intended database; no other login reaches these.
do $$
begin
  -- The maintenance databases are for the operator only.
  revoke connect on database postgres, template1 from public;
  execute format('revoke connect, temporary on database %I from public', current_database());
  execute format('grant connect on database %I to bh_app, bh_better_auth_app, bh_sweep', current_database());
end $$;
reset log_statement;
reset log_min_error_statement;
reset log_min_duration_statement;
