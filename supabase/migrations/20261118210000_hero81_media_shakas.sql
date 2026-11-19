-- HERO-81: a signed-in account can give one shaka per published public media
-- item and withdraw its own shaka.
--
-- Boundaries:
-- * Shakas are recognition only. Nothing here reads or writes identity claims,
--   points, ledgers or rankings, and no ranking reads this table.
-- * Public visibility is unchanged: every read and every new shaka goes through
--   the existing public_media_eligible(uuid). Unpublished, withdrawn, removed,
--   rejected or private media show no shaka summary and accept no new shaka.
-- * Clients never touch the table. Three SECURITY DEFINER functions are the only
--   interface: give (idempotent insert), withdraw (idempotent delete) and an
--   aggregate summary that exposes a count, never who gave a shaka.
-- * Shakas on media that later stops being public are kept but hidden; they
--   reappear only if the same item becomes publicly eligible again. A media
--   delete or an account delete cascades.
begin;
set local lock_timeout = '3s';

create table public.media_shakas (
  media_id uuid not null references public.media_assets(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (media_id, user_id)
);
create index media_shakas_user_id_idx on public.media_shakas(user_id);

alter table public.media_shakas enable row level security;
-- No policies and no grants: direct client reads and writes are denied.
revoke all on public.media_shakas from public, anon, authenticated, service_role;

comment on table public.media_shakas is
  'HERO-81 shaka reactions. Recognition only, never identity or scoring. No client access; use give_media_shaka, withdraw_media_shaka, media_shaka_summary.';

-- Signed-in, non-anonymous account with a profile (same rule as uploads).
create function public.media_shaka_actor() returns uuid
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select case when public.can_manage_own_media() then auth.uid() end;
$$;
revoke all on function public.media_shaka_actor() from public, anon, authenticated, service_role;

-- Internal aggregate. Zero rows when the item is not publicly eligible, so a
-- caller cannot learn anything about private or withdrawn media.
create function public.media_shaka_summary_for(p_media_id uuid, p_viewer uuid)
returns table(shaka_count bigint, viewer_has_shaka boolean, viewer_is_owner boolean)
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select
    (select count(*) from public.media_shakas s where s.media_id = m.id),
    p_viewer is not null and exists (
      select 1 from public.media_shakas s where s.media_id = m.id and s.user_id = p_viewer),
    p_viewer is not null and m.photographer_id = p_viewer
  from public.media_assets m
  where m.id = p_media_id and public.public_media_eligible(m.id);
$$;
revoke all on function public.media_shaka_summary_for(uuid, uuid) from public, anon, authenticated, service_role;

create function public.media_shaka_summary(p_media_id uuid)
returns table(shaka_count bigint, viewer_has_shaka boolean, viewer_is_owner boolean)
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select * from public.media_shaka_summary_for(p_media_id, public.media_shaka_actor());
$$;
revoke all on function public.media_shaka_summary(uuid) from public;
grant execute on function public.media_shaka_summary(uuid) to anon, authenticated;

create function public.give_media_shaka(p_media_id uuid)
returns table(shaka_count bigint, viewer_has_shaka boolean, viewer_is_owner boolean)
language plpgsql security definer set search_path = pg_catalog, public, pg_temp set lock_timeout = '3s' as $$
declare
  actor uuid := public.media_shaka_actor();
  owner_id uuid;
begin
  if actor is null then raise exception 'authentication required'; end if;
  -- FOR SHARE conflicts with withdraw_owned_media_publication (FOR UPDATE) and
  -- with moderator status/visibility updates, so the eligibility check below
  -- and the insert see one settled publication state. A shaka can never be
  -- added after a concurrent withdrawal or takedown has committed.
  select m.photographer_id into owner_id from public.media_assets m where m.id = p_media_id for share;
  if not found or not public.public_media_eligible(p_media_id) then
    raise exception 'media is not available for shakas';
  end if;
  if owner_id = actor then raise exception 'you cannot give a shaka to your own media'; end if;
  insert into public.media_shakas(media_id, user_id) values (p_media_id, actor)
  on conflict (media_id, user_id) do nothing;
  return query select * from public.media_shaka_summary_for(p_media_id, actor);
end $$;
revoke all on function public.give_media_shaka(uuid) from public, anon, service_role;
grant execute on function public.give_media_shaka(uuid) to authenticated;

-- Withdrawal is always allowed for the caller's own shaka, even after the media
-- stops being public. Returns the public summary (zero rows when not public).
create function public.withdraw_media_shaka(p_media_id uuid)
returns table(shaka_count bigint, viewer_has_shaka boolean, viewer_is_owner boolean)
language plpgsql security definer set search_path = pg_catalog, public, pg_temp set lock_timeout = '3s' as $$
declare
  actor uuid := public.media_shaka_actor();
begin
  if actor is null then raise exception 'authentication required'; end if;
  delete from public.media_shakas where media_id = p_media_id and user_id = actor;
  return query select * from public.media_shaka_summary_for(p_media_id, actor);
end $$;
revoke all on function public.withdraw_media_shaka(uuid) from public, anon, service_role;
grant execute on function public.withdraw_media_shaka(uuid) to authenticated;

commit;
