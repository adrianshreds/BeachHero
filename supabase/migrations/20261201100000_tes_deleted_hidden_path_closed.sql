-- TES-3: keep a hidden item's owner path closed after its record is deleted.
--
-- Migration 20261124110000 refuses owner writes to the vacated path of their own
-- moderator-hidden media, but only while the media record exists. Storage signed
-- URLs are bound to the object path, so once the owner deleted the hidden
-- upload they could upload to that path again and revive an unexpired link
-- they shared before the hide.
--
-- Deleting a media-private record that is hidden (moderation_status = removed)
-- now also records its path, in the same transaction and for every way the
-- record can be deleted. Two more restrictive Storage policies refuse an insert,
-- upsert or move into a recorded path of the caller's own. Only an owner can
-- write in their folder, so checking the caller's own rows is enough.
--
-- Holds the owner id and path only, and goes with the account: during an account
-- deletion nothing is recorded, because the profile is already gone.
-- Paths deleted before this migration are not covered. No existing policy,
-- function or grant changes. The service role bypasses RLS and is unaffected.
-- Other buckets are unaffected.
--
-- Authored for disposable local / CI stacks. Applying it to a hosted project
-- is a release decision. Rollback: supabase/rollbacks/20261201100000_tes_deleted_hidden_path_closed.down.sql

-- "if not exists": the rollback keeps the recorded paths.
create table if not exists public.deleted_hidden_media_paths (
  owner_id uuid not null references public.profiles (id) on delete cascade,
  storage_path text not null,
  deleted_at timestamptz not null default now(),
  primary key (owner_id, storage_path)
);

alter table public.deleted_hidden_media_paths enable row level security;
-- No client or service access: written by the trigger, read by the helper below.
revoke all on table public.deleted_hidden_media_paths from public, anon, authenticated, service_role;

comment on table public.deleted_hidden_media_paths is
  'TES-3: media-private paths of deleted moderator-hidden media, closed to new owner writes. No API access.';

create or replace function public.record_deleted_hidden_media_path()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  insert into public.deleted_hidden_media_paths (owner_id, storage_path)
  select old.photographer_id, old.storage_path
  where exists (select 1 from public.profiles p where p.id = old.photographer_id)
  on conflict do nothing;
  return null;
end;
$$;

revoke all on function public.record_deleted_hidden_media_path() from public, anon, authenticated, service_role;

drop trigger if exists media_assets_record_deleted_hidden_path on public.media_assets;
create trigger media_assets_record_deleted_hidden_path
  after delete on public.media_assets
  for each row
  when (old.storage_bucket = 'media-private' and old.moderation_status = 'removed')
  execute function public.record_deleted_hidden_media_path();

create or replace function public.media_private_path_was_hidden(p_name text)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select exists (
    select 1
    from public.deleted_hidden_media_paths d
    where d.owner_id = auth.uid()
      and d.storage_path = p_name
  );
$$;

revoke all on function public.media_private_path_was_hidden(text) from public, anon, service_role;
grant execute on function public.media_private_path_was_hidden(text) to anon, authenticated;

comment on function public.media_private_path_was_hidden(text) is
  'TES-3: true when a media-private path belonged to the caller''s own deleted moderator-hidden media. Used by restrictive Storage policies.';

drop policy if exists media_private_deleted_hidden_path_insert_closed on storage.objects;
create policy media_private_deleted_hidden_path_insert_closed
  on storage.objects
  as restrictive
  for insert
  to anon, authenticated
  with check (
    bucket_id is distinct from 'media-private'
    or not public.media_private_path_was_hidden(name)
  );

drop policy if exists media_private_deleted_hidden_path_update_closed on storage.objects;
create policy media_private_deleted_hidden_path_update_closed
  on storage.objects
  as restrictive
  for update
  to anon, authenticated
  with check (
    bucket_id is distinct from 'media-private'
    or not public.media_private_path_was_hidden(name)
  );
