-- Plain PostgreSQL platform for the migrations that follow.
--
-- BeachHero's privacy model lives in Postgres (RLS, column grants, SECURITY
-- DEFINER functions). Those migrations were written against three things a
-- managed backend used to provide. This file supplies them on plain
-- PostgreSQL so the reviewed SQL runs unchanged:
--   * the roles anon / authenticated / service_role;
--   * auth.uid() / auth.jwt(), read from the per-transaction setting
--     request.jwt.claims that the application server writes (src/lib/db);
--   * a storage schema: buckets and one storage.objects row per stored file.
--     The application writes these rows itself; the bytes live on disk behind
--     src/lib/storage. Row-level security on storage.objects stays the gate.
-- No component of this schema ever issues tokens or stores bytes.

-- ---------------------------------------------------------------------------
-- Roles. None can log in; the application login becomes one of them for the
-- length of one transaction (SET LOCAL ROLE). service_role bypasses RLS for
-- operator tooling and is never granted to the application login.
-- ---------------------------------------------------------------------------
do $$
declare
  v_role text;
begin
  foreach v_role in array array['anon', 'authenticated', 'service_role', 'authenticator', 'supabase_auth_admin'] loop
    if not exists (select 1 from pg_catalog.pg_roles where rolname = v_role) then
      execute format('create role %I nologin %s', v_role,
        case when v_role = 'service_role' then 'bypassrls' else 'nobypassrls' end);
    end if;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- auth: claims of the current transaction, and an empty account stub that the
-- first migrations still reference. Nothing here ever holds an account.
-- ---------------------------------------------------------------------------
create schema if not exists auth;

create function auth.jwt() returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(nullif(pg_catalog.current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
$$;

create function auth.uid() returns uuid
language sql stable set search_path = '' as $$
  select nullif(auth.jwt() ->> 'sub', '')::uuid;
$$;

create function auth.role() returns text
language sql stable set search_path = '' as $$
  select nullif(auth.jwt() ->> 'role', '');
$$;

create table auth.users (
  id uuid primary key default gen_random_uuid(),
  aud text,
  role text,
  email text,
  encrypted_password text,
  raw_user_meta_data jsonb,
  email_confirmed_at timestamptz,
  created_at timestamptz not null default now()
);
create table auth.sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade
);
alter table auth.users enable row level security;
alter table auth.sessions enable row level security;
revoke all on auth.users, auth.sessions from public, anon, authenticated, service_role;

grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.jwt(), auth.uid(), auth.role() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- storage: bucket settings and the registry of stored files.
-- A file's bytes exist only while a row exists for them; the row is written
-- after the bytes are durable and removed after the bytes are gone.
-- ---------------------------------------------------------------------------
create schema if not exists storage;

create table storage.buckets (
  id text primary key,
  name text not null unique,
  public boolean default false,
  file_size_limit bigint,
  allowed_mime_types text[],
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets (id),
  name text,
  owner uuid,
  owner_id text,
  version text,
  metadata jsonb,
  user_metadata jsonb,
  path_tokens text[] generated always as (string_to_array(name, '/')) stored,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  last_accessed_at timestamptz default now(),
  archived_at timestamptz,
  is_delete_marker boolean not null default false,
  is_versioned boolean not null default false
);
-- One current object per path (the same constraint a managed Storage enforces).
create unique index idx_objects_bucket_id_name on storage.objects (bucket_id, name collate "C");
create index idx_objects_name_prefix on storage.objects (name text_pattern_ops);

alter table storage.objects enable row level security;
alter table storage.buckets enable row level security;
revoke all on storage.objects, storage.buckets from public, anon, authenticated, service_role;
grant select, insert, update, delete on storage.objects to anon, authenticated;

create function storage.objects_before_write() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- The version of an immutable file is its id unless the writer chose one.
  if tg_op = 'INSERT' then
    new.version := coalesce(nullif(new.version, ''), new.id::text);
  else
    new.updated_at := pg_catalog.now();
  end if;
  return new;
end;
$$;
create trigger objects_before_write before insert or update on storage.objects
  for each row execute function storage.objects_before_write();

-- The operation that the application declares for the current transaction
-- ('object.get_authenticated', 'object.move', 'object.delete', ...). A policy
-- that names one never matches while none is declared.
create function storage.operation() returns text
language sql stable set search_path = '' as $$
  select pg_catalog.current_setting('storage.operation', true);
$$;

create function storage.allow_only_operation(expected_operation text) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(
    nullif(expected_operation, '') is not null
      and pg_catalog.regexp_replace(storage.operation(), '^storage\.', '') =
          pg_catalog.regexp_replace(expected_operation, '^storage\.', ''),
    false);
$$;

create function storage.allow_any_operation(expected_operations text[]) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(exists (
    select 1 from pg_catalog.unnest(expected_operations) as expected(operation)
    where nullif(expected.operation, '') is not null
      and pg_catalog.regexp_replace(storage.operation(), '^storage\.', '') =
          pg_catalog.regexp_replace(expected.operation, '^storage\.', '')
  ), false);
$$;

grant usage on schema storage to anon, authenticated, service_role;
grant execute on function storage.operation(), storage.allow_only_operation(text),
  storage.allow_any_operation(text[]) to anon, authenticated, service_role;
