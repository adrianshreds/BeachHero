-- HERO-45 audit findings 3/4: ordinary OWNER destructive/withdraw routes must
-- enforce the existing public.can_manage_own_media() capability.
--
-- Forward-only, source-only migration (not executed by its author).
-- Narrowing only:
--   * Adds RESTRICTIVE policies (ANDed with the existing permissive ones) for
--     the client roles anon/authenticated. A restrictive policy can never grant
--     access, so no existing destructive privilege widens. Existing permissive
--     policies (ownership, uploading-only reservation cleanup, not-ready
--     Storage objects, moderator branches) are NOT dropped or rewritten.
--   * Each restrictive predicate is `is_moderator() or can_manage_own_media()`
--     so moderator paths stay exactly as the permissive policies define them
--     (moderator separation preserved; this migration neither endorses nor
--     changes the moderator verified-violation protocol).
--   * Re-creates withdraw_owned_media_publication with the prior body plus the
--     capability gate only; owner/grants preserved by create or replace and
--     restated identically.
-- Deliberately unchanged: can_manage_own_media(), roles, publish/finalize,
-- public_media_eligible / legacy publication architecture, media-public
-- Storage, private-share RPCs, triggers, historical rows.
-- Trusted roles (service_role, migration owner) are not targeted by these
-- policies; FK cascades are not subject to RLS.

-- Media DELETE (markMediaUploadFailedAction / direct PostgREST DELETE).
create policy media_assets_owner_delete_capability
  on public.media_assets
  as restrictive
  for delete
  to anon, authenticated
  using (public.is_moderator() or public.can_manage_own_media());

-- Surf Drop DELETE: surf_drops_owner_all checks the capability only in
-- WITH CHECK, which DELETE never evaluates.
create policy surf_drops_owner_delete_capability
  on public.surf_drops
  as restrictive
  for delete
  to anon, authenticated
  using (public.is_moderator() or public.can_manage_own_media());

-- Private Storage UPDATE (update / upsert / move) in media-private, old and
-- new row. Other buckets are unaffected.
create policy media_private_owner_update_capability
  on storage.objects
  as restrictive
  for update
  to anon, authenticated
  using (
    bucket_id is distinct from 'media-private'
    or public.is_moderator()
    or public.can_manage_own_media()
  )
  with check (
    bucket_id is distinct from 'media-private'
    or public.is_moderator()
    or public.can_manage_own_media()
  );

-- Private Storage DELETE (remove) in media-private.
create policy media_private_owner_delete_capability
  on storage.objects
  as restrictive
  for delete
  to anon, authenticated
  using (
    bucket_id is distinct from 'media-private'
    or public.is_moderator()
    or public.can_manage_own_media()
  );

-- Owner withdrawal RPC: prior body (20261111140000) plus the capability gate.
create or replace function public.withdraw_owned_media_publication(p_media_id uuid) returns uuid
language plpgsql security definer set search_path=pg_catalog,public,pg_temp set lock_timeout='3s' as $$
declare m public.media_assets%rowtype;
begin
 if auth.uid() is null or not public.can_manage_own_media() then raise exception 'authentication required'; end if;
 select * into m from public.media_assets where id=p_media_id for update;
 if not found or m.photographer_id is distinct from auth.uid() then raise exception 'media not found for your account'; end if;
 update public.owner_media_publications set withdrawn_at=coalesce(withdrawn_at,now()) where media_id=m.id;
 return m.id;
end $$;
revoke all on function public.withdraw_owned_media_publication(uuid) from public,anon,service_role;
grant execute on function public.withdraw_owned_media_publication(uuid) to authenticated;
