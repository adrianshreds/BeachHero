-- Break RLS recursion between media_assets <-> footage_candidates / profiles.

create or replace function public.surfer_can_view_media(asset_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.footage_candidates c
    where c.media_asset_id = asset_id
      and c.surfer_id = auth.uid()
      and c.authorization_status = 'visible_to_surfer'
  );
$$;

create or replace function public.is_photographer_of_media(asset_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.media_assets m
    where m.id = asset_id
      and m.photographer_id = auth.uid()
  );
$$;

create or replace function public.is_public_gallery_photographer(profile_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.media_assets m
    where m.photographer_id = profile_id
      and m.visibility = 'public'
      and m.moderation_status = 'approved'
      and m.status = 'ready'
  );
$$;

create or replace function public.surf_drop_has_public_media(drop_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.media_assets m
    where m.surf_drop_id = drop_id
      and m.visibility = 'public'
      and m.moderation_status = 'approved'
      and m.status = 'ready'
  );
$$;

drop policy if exists profiles_select_own_or_public_display on public.profiles;
create policy profiles_select_own_or_public_display
  on public.profiles for select
  using (
    id = auth.uid()
    or public.is_moderator()
    or public.is_public_gallery_photographer(id)
  );

drop policy if exists media_assets_public_read on public.media_assets;
create policy media_assets_public_read
  on public.media_assets for select
  using (
    (
      visibility = 'public'
      and moderation_status = 'approved'
      and status = 'ready'
    )
    or photographer_id = auth.uid()
    or public.is_moderator()
    or public.surfer_can_view_media(id)
  );

drop policy if exists footage_candidates_surfer_select on public.footage_candidates;
create policy footage_candidates_surfer_select
  on public.footage_candidates for select
  using (
    (
      surfer_id = auth.uid()
      and authorization_status = 'visible_to_surfer'
    )
    or public.is_moderator()
    or public.is_photographer_of_media(media_asset_id)
  );

drop policy if exists footage_candidates_update_auth on public.footage_candidates;
create policy footage_candidates_update_auth
  on public.footage_candidates for update
  using (
    public.is_moderator()
    or public.is_photographer_of_media(media_asset_id)
  )
  with check (
    public.is_moderator()
    or public.is_photographer_of_media(media_asset_id)
  );

drop policy if exists surf_drops_public_metadata_via_media on public.surf_drops;
create policy surf_drops_public_metadata_via_media
  on public.surf_drops for select
  using (
    photographer_id = auth.uid()
    or public.is_moderator()
    or public.surf_drop_has_public_media(id)
  );
