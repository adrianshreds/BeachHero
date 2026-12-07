-- The hosted platform is plain Postgres with Better Auth magic links. Nothing issues, verifies or
-- forwards a JWT any more, so the objects that served that stack are removed: the Supabase Auth hook
-- functions, the native-account linking helper, the gateway pin and its predicates, and the two
-- Supabase service roles. Forward-only: nothing earlier is edited.

-- The two functions that consulted the gateway keep their behaviour without it.
create or replace function beachhero_private.account_active(p_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from beachhero_private.accounts where id = p_id)
    and not exists (select 1 from public.account_deletions where user_id = p_id)
    and not exists (select 1 from beachhero_private.deleted_accounts where id = p_id);
$$;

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
      and (o.metadata->>'size')::bigint = r.byte_size;
$$;

drop function public.hosted_credential_ready();
drop function public.beachhero_access_token(jsonb);
drop function public.beachhero_password_verification(jsonb);
drop function beachhero_private.link_verified_native_account(text, text, uuid);
drop function beachhero_private.hosted_active_subject(text, uuid);
drop function beachhero_private.hosted_gateway_claims_match(jsonb);
drop function beachhero_private.hosted_gateway_enabled();
drop table beachhero_private.hosted_identity_gateway;

-- Supabase's two service roles. The platform shim only created them so that older migrations could
-- grant to them; nothing logs in as either.
do $$
declare
  v_role text;
begin
  foreach v_role in array array['authenticator', 'supabase_auth_admin'] loop
    if exists (select 1 from pg_catalog.pg_roles where rolname = v_role) then
      execute format('drop owned by %I', v_role);
      execute format('drop role %I', v_role);
    end if;
  end loop;
end $$;
