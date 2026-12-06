-- An empty configuration preserves the disposable local gateway. A staging
-- operator pins the exact issuer and audience after enabling Custom OIDC.
create table beachhero_private.hosted_identity_gateway (
  singleton boolean primary key default true check (singleton),
  issuer text not null check (issuer ~ '^https://[a-zA-Z0-9.:-]+$'),
  audience text not null check (audience ~ '^https://[a-zA-Z0-9.:-]+$')
);
revoke all on beachhero_private.hosted_identity_gateway from public, anon, authenticated, beachhero_media_reader;

create function beachhero_private.hosted_gateway_enabled()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from beachhero_private.hosted_identity_gateway);
$$;
revoke all on function beachhero_private.hosted_gateway_enabled() from public, anon, authenticated;

-- This checks claims already verified by Supabase, not untrusted token strings.
create function beachhero_private.hosted_gateway_claims_match(p_claims jsonb)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from beachhero_private.hosted_identity_gateway config
    where p_claims->>'iss' = config.issuer
      and (p_claims->'aud' = to_jsonb(config.audience)
        or p_claims->'aud' = jsonb_build_array(config.audience))
      and (
        (p_claims->>'role' = 'beachhero_media_reader'
          and p_claims->>'scope' = 'beachhero:published'
          and p_claims->>'sub' = '00000000-0000-4000-8000-000000000000')
        or (p_claims->>'role' = 'authenticated'
          and p_claims->>'scope' = 'beachhero:data'
          and exists (
            select 1 from beachhero_private.better_auth_identities identity
            where identity.issuer = 'urn:beachhero:identity:better-auth:primary'
              and identity.subject = p_claims->>'bh_subject'
              and identity.account_id::text = p_claims->>'sub'
          ))
      )
  );
$$;
revoke all on function beachhero_private.hosted_gateway_claims_match(jsonb) from public, anon, authenticated, beachhero_media_reader;

create or replace function beachhero_private.account_active(p_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from beachhero_private.accounts where id = p_id)
    and not exists (select 1 from public.account_deletions where user_id = p_id)
    and not exists (select 1 from beachhero_private.deleted_accounts where id = p_id)
    and case when auth.jwt()->>'role' = 'authenticated'
      and auth.jwt()->>'sub' = p_id::text
      and beachhero_private.hosted_gateway_enabled()
      then beachhero_private.hosted_gateway_claims_match(auth.jwt())
      else true end;
$$;

create function public.hosted_credential_ready()
returns boolean language sql stable security definer set search_path = '' as $$
  select case when not beachhero_private.hosted_gateway_claims_match(auth.jwt()) then false
    when auth.jwt()->>'role' = 'authenticated' then beachhero_private.account_active(auth.uid())
    else true end;
$$;
revoke all on function public.hosted_credential_ready() from public, anon, authenticated, beachhero_media_reader;
grant execute on function public.hosted_credential_ready() to authenticated, beachhero_media_reader;

-- Native Auth still proves control of a pre-existing mailbox. Its access
-- token is deliberately unable to act as a photographer in the hosted app.
create or replace function public.beachhero_access_token(event jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_user_id uuid := (event->>'user_id')::uuid;
  v_method text := event->>'authentication_method';
  v_amr jsonb := event->'claims'->'amr';
begin
  if not beachhero_private.account_active(v_user_id)
    or (beachhero_private.hosted_gateway_enabled()
      and v_method is distinct from 'magiclink' and v_method is distinct from 'otp')
    or ((v_method = 'password' or (
        v_method = 'token_refresh' and v_amr @> '[{"method":"password"}]'::jsonb
        and not (v_amr @> '[{"method":"otp"}]'::jsonb or v_amr @> '[{"method":"magiclink"}]'::jsonb)
      )) and not beachhero_private.password_login_is_enabled(v_user_id)) then
    return jsonb_build_object('error', jsonb_build_object('http_code', 400, 'message', 'Invalid login credentials'));
  end if;
  return jsonb_build_object('claims', event->'claims');
end;
$$;

-- Keep the reader constrained even if another provider issued a token
-- carrying this role. Reuse the predicate for fresh range and whole reads.
create or replace function public.published_media_rendition(p_media_id uuid)
returns table (storage_path text, content_type text, byte_size bigint, revision text)
language sql stable security definer set search_path = '' as $$
  select r.storage_path, r.content_type, r.byte_size, r.revision
    from beachhero_private.media_renditions r
    join public.media m on m.id = r.media_id
    join storage.objects o on o.bucket_id = 'media' and o.name = r.storage_path
      and o.id = r.object_id and o.version = r.revision
      and o.archived_at is null and not coalesce(o.is_delete_marker, false)
    where r.media_id = p_media_id and m.status = 'published' and m.deleting_at is null
      and beachhero_private.valid_media_object(m.kind, r.content_type, o.metadata)
      and (o.metadata->>'size')::bigint = r.byte_size
      and (not beachhero_private.hosted_gateway_enabled()
        or auth.jwt()->>'role' is distinct from 'beachhero_media_reader'
        or public.hosted_credential_ready());
$$;

create function beachhero_private.hosted_active_subject(p_issuer text, p_account uuid)
returns text language sql stable security definer set search_path = '' as $$
  select i.subject from beachhero_private.better_auth_identities i
  where i.issuer = p_issuer and i.account_id = p_account
    and beachhero_private.active_better_auth_account(p_issuer, i.subject) = p_account;
$$;
revoke all on function beachhero_private.hosted_active_subject(text, uuid) from public, anon, authenticated;
grant execute on function beachhero_private.hosted_active_subject(text, uuid) to beachhero_identity_bridge;
