-- The identity realm identifies this Better Auth database, independently of the
-- web URL or the OIDC discovery address. A uniqueness conflict aborts migration.
update beachhero_private.better_auth_identities
set issuer = 'urn:beachhero:identity:better-auth:primary';

create table beachhero_private.deleted_accounts (id uuid primary key);
revoke all on beachhero_private.deleted_accounts from public, anon, authenticated;

create function beachhero_private.account_active(p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from beachhero_private.accounts where id = p_id)
    and not exists (select 1 from public.account_deletions where user_id = p_id)
    and not exists (select 1 from beachhero_private.deleted_accounts where id = p_id);
$$;

create function public.beachhero_active_session() returns boolean
language sql stable security definer set search_path = '' as $$
  select beachhero_private.account_active(auth.uid());
$$;

revoke all on function beachhero_private.account_active(uuid), public.beachhero_active_session() from public, anon, authenticated;
grant execute on function public.beachhero_active_session() to authenticated;

-- Stale JWTs must not retain writes, owner reads or moderator privileges.
create policy active_profiles on public.profiles as restrictive to authenticated
  using ((select public.beachhero_active_session()));
create policy active_media on public.media as restrictive to authenticated
  using ((select public.beachhero_active_session()));
create policy active_reports on public.reports as restrictive to authenticated
  using ((select public.beachhero_active_session()));
create policy active_audit on public.moderation_actions as restrictive to authenticated
  using ((select public.beachhero_active_session()));
create policy active_media_objects on storage.objects as restrictive to authenticated
  using (bucket_id <> 'media' or (select public.beachhero_active_session()));

create or replace function public.is_moderator() returns boolean
language sql stable security definer set search_path = '' as $$
  select beachhero_private.account_active(auth.uid()) and
    coalesce((select is_moderator from public.profiles where id = auth.uid()), false);
$$;

create or replace function public.beachhero_access_token(event jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_user_id uuid := (event->>'user_id')::uuid;
  v_method text := event->>'authentication_method';
  v_amr jsonb := event->'claims'->'amr';
begin
  if not beachhero_private.account_active(v_user_id)
    or ((v_method = 'password' or (
        v_method = 'token_refresh' and v_amr @> '[{"method":"password"}]'::jsonb
        and not (v_amr @> '[{"method":"otp"}]'::jsonb or v_amr @> '[{"method":"magiclink"}]'::jsonb)
      )) and not beachhero_private.password_login_is_enabled(v_user_id)) then
    return jsonb_build_object('error', jsonb_build_object('http_code', 400, 'message', 'Invalid login credentials'));
  end if;
  return jsonb_build_object('claims', event->'claims');
end;
$$;

-- Keep the deletion marker across native provider removal, until both
-- providers and the canonical account have been removed.
alter table public.account_deletions drop constraint account_deletions_user_id_fkey,
  add foreign key (user_id) references beachhero_private.accounts(id) on delete cascade;

create function beachhero_private.account_for_better_auth(p_issuer text, p_subject text)
returns uuid language sql stable security definer set search_path = '' as $$
  select account_id from beachhero_private.better_auth_identities
    where issuer = p_issuer and subject = p_subject and beachhero_private.account_active(account_id);
$$;

create function beachhero_private.lock_better_auth_subject(p_issuer text, p_subject text)
returns void language sql set search_path = '' as $$
  select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    pg_catalog.jsonb_build_array(p_issuer, p_subject)::text, 0));
$$;

create or replace function beachhero_private.resolve_better_auth_account(p_issuer text, p_subject text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  if p_issuer is distinct from 'urn:beachhero:identity:better-auth:primary'
      or coalesce(length(p_subject), 0) not between 1 and 255 then
    raise exception 'Invalid identity' using errcode = '22023';
  end if;

  perform beachhero_private.lock_better_auth_subject(p_issuer, p_subject);
  select account_id into v_id from beachhero_private.better_auth_identities
    where issuer = p_issuer and subject = p_subject;
  if found then
    return case when beachhero_private.account_active(v_id) then v_id end;
  end if;

  v_id := pg_catalog.gen_random_uuid();
  insert into beachhero_private.accounts values (v_id);
  insert into public.profiles (id) values (v_id);
  insert into beachhero_private.better_auth_identities values (p_issuer, p_subject, v_id);
  return v_id;
end;
$$;

-- Only the server calls this after verifying both provider sessions. The email
-- proves mailbox control; this RPC never looks up the destination by email.
create function beachhero_private.link_verified_native_account(p_issuer text, p_subject text, p_native uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_existing uuid;
begin
  if p_issuer is distinct from 'urn:beachhero:identity:better-auth:primary'
      or coalesce(length(p_subject), 0) not between 1 and 255 or p_native is null then
    return false;
  end if;
  perform beachhero_private.lock_better_auth_subject(p_issuer, p_subject);
  perform pg_catalog.pg_advisory_xact_lock(public.media_owner_lock_key(p_native));
  if not beachhero_private.account_active(p_native)
      or not exists (select 1 from auth.users where id = p_native and email_confirmed_at is not null) then
    return false;
  end if;
  select account_id into v_existing from beachhero_private.better_auth_identities
    where issuer = p_issuer and subject = p_subject;
  if found then return v_existing = p_native; end if;
  insert into beachhero_private.better_auth_identities values (p_issuer, p_subject, p_native)
    on conflict do nothing;
  return found;
end;
$$;

-- Serialize the email-link/credential SDK calls with deletion. The lock
-- stores no address, token, or password and is held only for a transaction.
create function beachhero_private.lock_auth_mailbox(p_email text) returns void
language sql set search_path = '' as $$
  select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'beachhero.auth_mailbox:' || pg_catalog.lower(p_email), 0));
$$;

-- Better Auth tables are installed by the preview bootstrap, after Supabase
-- runs migrations. Fail closed for mapped identities until they are available.
create function beachhero_private.mailbox_deletion_pending(p_email text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  v_pending boolean;
begin
  if exists (select 1 from auth.users u join public.account_deletions d on d.user_id = u.id
      where pg_catalog.lower(u.email) = p_email) then return true; end if;
  if pg_catalog.to_regclass('better_auth."user"') is null then return false; end if;
  execute 'select exists (
    select 1 from better_auth."user" u
      join beachhero_private.better_auth_identities i on i.subject = u.id
      join public.account_deletions d on d.user_id = i.account_id
    where pg_catalog.lower(u.email) = $1)' into v_pending using p_email;
  return v_pending;
end;
$$;

revoke all on function beachhero_private.account_for_better_auth(text, text),
  beachhero_private.lock_better_auth_subject(text, text),
  beachhero_private.link_verified_native_account(text, text, uuid),
  beachhero_private.lock_auth_mailbox(text), beachhero_private.mailbox_deletion_pending(text)
  from public, anon, authenticated;
grant execute on function beachhero_private.account_for_better_auth(text, text),
  beachhero_private.link_verified_native_account(text, text, uuid),
  beachhero_private.lock_auth_mailbox(text), beachhero_private.mailbox_deletion_pending(text)
  to beachhero_identity_bridge;

create or replace function public.begin_account_deletion(p_user_id uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_native_email text;
  v_better_email text;
  v_subject text;
  v_marked integer;
begin
  if p_user_id is null then raise exception 'user id is required' using errcode = '22023'; end if;
  select pg_catalog.lower(email) into v_native_email from auth.users where id = p_user_id;
  select subject into v_subject from beachhero_private.better_auth_identities where account_id = p_user_id;
  if v_subject is not null then
    execute 'select pg_catalog.lower(email) from better_auth."user" where id = $1'
      into v_better_email using v_subject;
  end if;
  -- Deterministic order if the two stored addresses have diverged.
  perform beachhero_private.lock_auth_mailbox(email)
    from (select distinct unnest(array[v_native_email, v_better_email]) as email order by email) addresses
    where email is not null;
  perform pg_catalog.pg_advisory_xact_lock(public.media_owner_lock_key(p_user_id));
  if not exists (select 1 from beachhero_private.accounts where id = p_user_id) then return 0; end if;

  insert into public.account_deletions (user_id) values (p_user_id) on conflict do nothing;
  update public.media set deleting_at = now()
    where owner_id = p_user_id and deleting_at is null;
  get diagnostics v_marked = row_count;

  delete from auth.sessions where user_id = p_user_id;

  -- Re-read after obtaining the locks in case a matching mailbox was linked.
  select subject into v_subject from beachhero_private.better_auth_identities where account_id = p_user_id;
  if v_subject is not null then
    execute 'delete from better_auth.session where "userId" = $1' using v_subject;
  end if;
  if pg_catalog.to_regclass('better_auth.verification') is not null then
    execute 'delete from better_auth.verification
      where (identifier like ''magic-link:%'' and value::jsonb->>''email'' in ($1, $2))
        or (identifier like ''reset-password:%'' and value = $3)'
      using v_native_email, v_better_email, v_subject;
  end if;
  return v_marked;
end;
$$;

create or replace function public.finish_account_media_deletion(p_user_id uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_deleted integer;
begin
  if p_user_id is null then raise exception 'user id is required' using errcode = '22023'; end if;
  perform pg_catalog.pg_advisory_xact_lock(public.media_owner_lock_key(p_user_id));
  if exists (select 1 from beachhero_private.accounts where id = p_user_id)
      and not exists (select 1 from public.account_deletions where user_id = p_user_id) then
    raise exception 'account deletion has not started' using errcode = '55000';
  end if;
  if exists (select 1 from storage.objects where bucket_id = 'media'
      and name like p_user_id::text || '/%') then
    raise exception 'files remain in the account folder' using errcode = '55000';
  end if;
  delete from public.media where owner_id = p_user_id and deleting_at is not null;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

create or replace function beachhero_private.remove_native_account() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.account_deletions where user_id = old.id) then return old; end if;
  if exists (select 1 from beachhero_private.better_auth_identities where account_id = old.id)
      or exists (select 1 from storage.objects where bucket_id = 'media' and name like old.id::text || '/%') then
    raise exception 'use canonical account deletion' using errcode = '55000';
  end if;
  delete from beachhero_private.accounts where id = old.id;
  return old;
end;
$$;

-- The operator removes native identities using the supported Auth Admin API.
-- The Better Auth database and mapping live together: their final deletion
-- and tombstone are one DB transaction. Cascades remove Better Auth artifacts.
create function public.finish_canonical_account_deletion(p_user_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_subject text;
  v_email text;
begin
  select subject into v_subject from beachhero_private.better_auth_identities where account_id = p_user_id;
  if v_subject is not null then
    execute 'select pg_catalog.lower(email) from better_auth."user" where id = $1' into v_email using v_subject;
    if v_email is not null then perform beachhero_private.lock_auth_mailbox(v_email); end if;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(public.media_owner_lock_key(p_user_id));
  if not exists (select 1 from beachhero_private.accounts where id = p_user_id) then return false; end if;
  if not exists (select 1 from public.account_deletions where user_id = p_user_id)
      or exists (select 1 from auth.users where id = p_user_id)
      or exists (select 1 from public.media where owner_id = p_user_id)
      or exists (select 1 from storage.objects where bucket_id = 'media' and name like p_user_id::text || '/%') then
    raise exception 'account still has identities or media' using errcode = '55000';
  end if;

  if v_subject is not null then
    execute 'delete from better_auth."user" where id = $1' using v_subject;
    delete from beachhero_private.better_auth_identities where account_id = p_user_id;
  end if;
  insert into beachhero_private.deleted_accounts values (p_user_id) on conflict do nothing;
  delete from beachhero_private.accounts where id = p_user_id;
  return found;
end;
$$;

revoke all on function public.finish_canonical_account_deletion(uuid) from public, anon, authenticated;
grant execute on function public.finish_canonical_account_deletion(uuid) to service_role;
