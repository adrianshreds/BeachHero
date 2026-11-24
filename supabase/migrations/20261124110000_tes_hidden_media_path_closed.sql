-- TES-3: keep a hidden item's vacated owner path closed.
--
-- After a moderator hide (moderator_hide_media), server code moves the private
-- original from `<owner id>/<file>` to `hidden/<media id>/<file>` in
-- media-private. Storage signed URLs are bound to the object path, so every
-- URL issued before the hide (full or Range) stops serving. No owner policy
-- covers `hidden/` (its first folder is never a user id).
--
-- The owner's existing insert policy allows any path in their own folder, so
-- without this they could upload bytes back to the vacated path and revive a
-- link they shared before the hide. These two restrictive policies refuse an
-- insert, upsert or move into any media-private path recorded as the
-- storage_path of the caller's own hidden (moderation_status = removed) media
-- row. Only an owner can write in their folder, so checking the caller's own
-- rows is enough, and the helper reveals nothing about anyone else's media.
-- The service role bypasses RLS and is unaffected. Other buckets are unaffected.
--
-- Authored for disposable local / CI stacks. Applying it to a hosted project
-- is a release decision. Rollback: supabase/rollbacks/20261124110000_tes_hidden_media_path_closed.down.sql

create or replace function public.media_private_path_is_hidden(p_name text)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select exists (
    select 1
    from public.media_assets m
    where m.photographer_id = auth.uid()
      and m.storage_bucket = 'media-private'
      and m.storage_path = p_name
      and m.moderation_status = 'removed'
  );
$$;

revoke all on function public.media_private_path_is_hidden(text) from public, anon, service_role;
grant execute on function public.media_private_path_is_hidden(text) to anon, authenticated;

comment on function public.media_private_path_is_hidden(text) is
  'TES-3: true when a media-private path belongs to the caller''s own moderator-hidden media. Used by restrictive Storage policies.';

drop policy if exists media_private_hidden_path_insert_closed on storage.objects;
create policy media_private_hidden_path_insert_closed
  on storage.objects
  as restrictive
  for insert
  to anon, authenticated
  with check (
    bucket_id is distinct from 'media-private'
    or not public.media_private_path_is_hidden(name)
  );

drop policy if exists media_private_hidden_path_update_closed on storage.objects;
create policy media_private_hidden_path_update_closed
  on storage.objects
  as restrictive
  for update
  to anon, authenticated
  with check (
    bucket_id is distinct from 'media-private'
    or not public.media_private_path_is_hidden(name)
  );
