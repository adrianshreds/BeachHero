-- A password is usable only after an authenticated account explicitly sets it
-- up. Do not infer opt-in from existing Auth password hashes or user metadata.
create schema if not exists beachhero_private;
revoke all on schema beachhero_private from public, anon, authenticated;

create table beachhero_private.password_login (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled_fingerprint bytea,
  pending_fingerprint bytea,
  pending_session uuid,
  pending_until timestamptz
);
alter table beachhero_private.password_login enable row level security;
revoke all on beachhero_private.password_login from public, anon, authenticated;

create function beachhero_private.password_login_is_enabled(p_user_id uuid)
returns boolean
language sql stable
set search_path = ''
as $$
  select exists (
    select 1
    from beachhero_private.password_login p
    join auth.users u on u.id = p.user_id
    where p.user_id = p_user_id
      and nullif(u.encrypted_password, '') is not null
      and p.enabled_fingerprint = pg_catalog.sha256(pg_catalog.convert_to(u.encrypted_password, 'UTF8'))
  );
$$;
revoke all on function beachhero_private.password_login_is_enabled(uuid) from public, anon, authenticated;

create function public.password_login_enabled()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select beachhero_private.password_login_is_enabled(auth.uid());
$$;

create function public.begin_password_setup()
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

create function public.finish_password_setup()
returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_fingerprint bytea;
begin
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

revoke all on function public.password_login_enabled(), public.begin_password_setup(), public.finish_password_setup()
  from public, anon, authenticated;
grant execute on function public.password_login_enabled(), public.begin_password_setup(), public.finish_password_setup()
  to authenticated;

-- Configure this hook in hosted Auth as well as the local CLI. Deny new
-- password sessions and refreshes of historical password-only sessions.
create function public.beachhero_access_token(event jsonb)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_method text := event->>'authentication_method';
  v_amr jsonb := event->'claims'->'amr';
begin
  if (v_method = 'password' or (
        v_method = 'token_refresh' and v_amr @> '[{"method":"password"}]'::jsonb
        and not (v_amr @> '[{"method":"otp"}]'::jsonb or v_amr @> '[{"method":"magiclink"}]'::jsonb)
      )) and not beachhero_private.password_login_is_enabled((event->>'user_id')::uuid) then
    return jsonb_build_object('error', jsonb_build_object('http_code', 400, 'message', 'Sign in with an email link.'));
  end if;
  return jsonb_build_object('claims', event->'claims');
end;
$$;

revoke all on function public.beachhero_access_token(jsonb) from public, anon, authenticated;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.beachhero_access_token(jsonb) to supabase_auth_admin;
