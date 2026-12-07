-- The two application logins, created by the operator AFTER the migrations.
--   psql -v ON_ERROR_STOP=1 -v app_password="$(cat <secret file>)" -v auth_password="$(cat <secret file>)" -v sweep_password="$(cat <secret file>)" \
--        -d beachhero -f db/provision-roles.sql
-- Passwords arrive as psql variables from files the operator controls; nothing here is a secret.
-- Neither login owns an object, bypasses row security or can log in to anything but `beachhero`.
--
--   bh_app             The data pool. Holds NO privileges of its own: every call switches to
--                      anon / authenticated / beachhero_media_reader for one transaction
--                      (SET LOCAL ROLE), so the policies and functions decide. Never service_role.
--   bh_sweep           The hourly orphan sweep: may only ask beachhero_private.media_object_registered(id).
--   bh_better_auth_app Better Auth's pool and the publication worker. Owns its private
--                      `better_auth` schema's tables and holds the narrow identity, clip verifier,
--                      avatar writer and legacy-backfill capabilities, nothing else.
\set ON_ERROR_STOP on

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
  execute format('revoke connect on database %I from public', current_database());
  execute format('grant connect on database %I to bh_app, bh_better_auth_app, bh_sweep', current_database());
end $$;
