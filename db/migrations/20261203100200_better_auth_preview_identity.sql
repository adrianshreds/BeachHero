-- Prototype: application UUIDs outlive the identity provider that verified them.
create table beachhero_private.accounts (id uuid primary key);
insert into beachhero_private.accounts select id from auth.users;

alter table public.profiles drop constraint profiles_id_fkey,
  add foreign key (id) references beachhero_private.accounts(id) on delete cascade;
alter table public.media drop constraint media_owner_id_fkey,
  drop constraint media_hidden_by_fkey,
  add foreign key (owner_id) references beachhero_private.accounts(id) on delete restrict,
  add foreign key (hidden_by) references beachhero_private.accounts(id) on delete set null;
alter table public.reports drop constraint reports_reporter_id_fkey,
  drop constraint reports_resolved_by_fkey,
  add foreign key (reporter_id) references beachhero_private.accounts(id) on delete cascade,
  add foreign key (resolved_by) references beachhero_private.accounts(id) on delete set null;
alter table public.moderation_actions drop constraint moderation_actions_moderator_id_fkey,
  add foreign key (moderator_id) references beachhero_private.accounts(id) on delete set null;

create table beachhero_private.better_auth_identities (
  issuer text not null,
  subject text not null,
  account_id uuid not null unique references beachhero_private.accounts(id) on delete restrict,
  primary key (issuer, subject)
);
revoke all on beachhero_private.accounts, beachhero_private.better_auth_identities from public, anon, authenticated;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into beachhero_private.accounts values (new.id) on conflict do nothing;
  insert into public.profiles (id) values (new.id) on conflict do nothing;
  return new;
end;
$$;

create function beachhero_private.remove_native_account() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from beachhero_private.accounts
    where id = old.id and not exists (
      select 1 from beachhero_private.better_auth_identities where account_id = old.id
    );
  return old;
end;
$$;
revoke all on function beachhero_private.remove_native_account() from public, anon, authenticated;
create trigger beachhero_native_account_removed after delete on auth.users
  for each row execute function beachhero_private.remove_native_account();

do $$ begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'beachhero_identity_bridge') then
    create role beachhero_identity_bridge nologin nobypassrls;
  end if;
end $$;

-- Only the server gets this role. There is deliberately no email lookup or
-- requested account UUID. Linking historical accounts is a separate operation.
create function beachhero_private.resolve_better_auth_account(p_issuer text, p_subject text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  if length(p_issuer) not between 1 and 255 or length(p_subject) not between 1 and 255
      or p_issuer is null or p_subject is null then
    raise exception 'Invalid identity';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    pg_catalog.jsonb_build_array(p_issuer, p_subject)::text, 0));
  select account_id into v_id from beachhero_private.better_auth_identities
    where issuer = p_issuer and subject = p_subject;
  if v_id is not null then return v_id; end if;

  v_id := pg_catalog.gen_random_uuid();
  insert into beachhero_private.accounts values (v_id);
  insert into public.profiles (id) values (v_id);
  insert into beachhero_private.better_auth_identities values (p_issuer, p_subject, v_id);
  return v_id;
end;
$$;
revoke all on function beachhero_private.resolve_better_auth_account(text, text) from public, anon, authenticated;
grant usage on schema beachhero_private to beachhero_identity_bridge;
grant execute on function beachhero_private.resolve_better_auth_account(text, text) to beachhero_identity_bridge;
