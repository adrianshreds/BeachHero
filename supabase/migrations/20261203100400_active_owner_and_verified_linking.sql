-- Serialize owner mutations with the operator marking an account for deletion.
create or replace function public.begin_media_deletion(p_media_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_media public.media%rowtype;
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(v_uid));
  if not beachhero_private.account_active(v_uid) then
    raise exception 'active account required' using errcode = '42501';
  end if;
  select * into v_media from public.media where id = p_media_id for update;
  if not found or v_media.owner_id <> v_uid then
    raise exception 'media not found' using errcode = 'P0002';
  end if;
  if v_media.deleting_at is null then
    update public.media set deleting_at = now() where id = p_media_id;
  end if;
  if v_media.quarantine_path is not null and exists (
    select 1 from storage.objects o
     where o.bucket_id = 'media' and o.name = v_media.quarantine_path
  ) then
    return v_media.quarantine_path;
  end if;
  return v_media.storage_path;
end;
$$;

create or replace function public.finish_media_deletion(p_media_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_media public.media%rowtype;
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(v_uid));
  if not beachhero_private.account_active(v_uid) then
    raise exception 'active account required' using errcode = '42501';
  end if;
  select * into v_media from public.media where id = p_media_id for update;
  if not found then
    return 'already_deleted';
  end if;
  if v_media.owner_id <> v_uid then
    raise exception 'media not found' using errcode = 'P0002';
  end if;
  if v_media.deleting_at is null then
    raise exception 'deletion was not started' using errcode = '55000';
  end if;
  if exists (
    select 1 from storage.objects o
    where o.bucket_id = 'media'
      and (o.name = v_media.storage_path or o.name = v_media.quarantine_path)
  ) then
    raise exception 'the stored file still exists' using errcode = '55000';
  end if;
  delete from public.media where id = p_media_id;
  return 'deleted';
end;
$$;

create or replace function public.password_login_enabled()
returns boolean language sql stable security definer set search_path = '' as $$
  select beachhero_private.account_active(auth.uid())
     and beachhero_private.password_login_is_enabled(auth.uid());
$$;

create or replace function public.begin_password_setup()
returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_session_id uuid := (auth.jwt()->>'session_id')::uuid;
  v_fingerprint bytea;
begin
  if v_user_id is null or v_session_id is null then return false; end if;
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(v_user_id));
  if not beachhero_private.account_active(v_user_id) then return false; end if;
  select pg_catalog.sha256(pg_catalog.convert_to(coalesce(encrypted_password, ''), 'UTF8'))
  into v_fingerprint from auth.users where id = v_user_id;
  if not found then return false; end if;

  insert into beachhero_private.password_login (user_id, pending_fingerprint, pending_session, pending_until)
  values (v_user_id, v_fingerprint, v_session_id, now() + interval '5 minutes')
  on conflict (user_id) do update set
    pending_fingerprint = excluded.pending_fingerprint,
    pending_session = excluded.pending_session,
    pending_until = excluded.pending_until;
  return true;
end;
$$;

create or replace function public.finish_password_setup()
returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_fingerprint bytea;
begin
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(v_user_id));
  if not beachhero_private.account_active(v_user_id) then return false; end if;
  select pg_catalog.sha256(pg_catalog.convert_to(nullif(encrypted_password, ''), 'UTF8'))
  into v_fingerprint from auth.users where id = v_user_id;
  if v_fingerprint is null then return false; end if;

  update beachhero_private.password_login
  set enabled_fingerprint = v_fingerprint, pending_fingerprint = null,
      pending_session = null, pending_until = null
  where user_id = v_user_id
    and pending_session = (auth.jwt()->>'session_id')::uuid
    and pending_until > now()
    and pending_fingerprint <> v_fingerprint;
  return found;
end;
$$;

-- The first verified email may route a user to native ownership proof. An
-- address match never supplies the UUID to the mapping operation.
create function beachhero_private.native_mailbox_matches(p_subject text)
returns uuid[] language plpgsql stable set search_path = '' as $$
declare
  v_matches uuid[];
begin
  select array(
    select native.id from auth.users native
    where native.email_confirmed_at is not null
      and pg_catalog.lower(native.email) = pg_catalog.lower(owner.email)
    limit 2
  )
  into v_matches from better_auth."user" owner
  where owner.id = p_subject and owner."emailVerified";
  return v_matches;
end;
$$;

create function beachhero_private.active_better_auth_account(p_issuer text, p_subject text)
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare
  v_account uuid := beachhero_private.account_for_better_auth(p_issuer, p_subject);
  v_matches uuid[];
begin
  if v_account is null then return null; end if;
  v_matches := beachhero_private.native_mailbox_matches(p_subject);
  if cardinality(v_matches) = 0 or v_matches = array[v_account] then return v_account; end if;
  return null;
end;
$$;

create function beachhero_private.prepare_better_auth_sign_in(p_issuer text, p_subject text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_matches uuid[];
  v_account uuid;
begin
  perform beachhero_private.lock_better_auth_subject(p_issuer, p_subject);
  v_matches := beachhero_private.native_mailbox_matches(p_subject);
  if v_matches is null then return 'blocked'; end if;
  if cardinality(v_matches) > 0 then
    v_account := beachhero_private.account_for_better_auth(p_issuer, p_subject);
    return case when v_account is not null and v_matches = array[v_account]
      then 'ready' else 'prove' end;
  end if;
  return case when beachhero_private.resolve_better_auth_account(p_issuer, p_subject) is not null
    then 'ready' else 'blocked' end;
end;
$$;

-- The application obtains p_native from the second, native provider session.
-- Recheck uniqueness and mailbox agreement before using the stable native ID.
create function beachhero_private.complete_better_auth_link(p_issuer text, p_subject text, p_native uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_native is null then return false; end if;
  perform beachhero_private.lock_better_auth_subject(p_issuer, p_subject);
  perform pg_catalog.pg_advisory_xact_lock(public.media_owner_lock_key(p_native));
  perform 1 from auth.users where id = p_native for share;
  if not found or beachhero_private.native_mailbox_matches(p_subject)
      is distinct from array[p_native] then return false; end if;
  return beachhero_private.link_verified_native_account(p_issuer, p_subject, p_native);
end;
$$;

revoke all on function beachhero_private.native_mailbox_matches(text),
  beachhero_private.active_better_auth_account(text, text),
  beachhero_private.prepare_better_auth_sign_in(text, text),
  beachhero_private.complete_better_auth_link(text, text, uuid) from public, anon, authenticated;
revoke execute on function beachhero_private.account_for_better_auth(text, text),
  beachhero_private.resolve_better_auth_account(text, text),
  beachhero_private.link_verified_native_account(text, text, uuid) from beachhero_identity_bridge;
grant execute on function beachhero_private.active_better_auth_account(text, text),
  beachhero_private.prepare_better_auth_sign_in(text, text),
  beachhero_private.complete_better_auth_link(text, text, uuid) to beachhero_identity_bridge;
