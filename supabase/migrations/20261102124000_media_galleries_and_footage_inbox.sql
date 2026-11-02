-- HERO-15: moderated public beach galleries + private Your Footage inbox helpers.
--
-- Policy:
-- * Public gallery = approved + public + ready media in media-public only.
-- * Private inbox rows are owned by the surfer; media bytes require
--   authorization_status = visible_to_surfer (and server signed URLs for media-private).
-- * Beach/time overlap alone never grants private media access.

-- ---------------------------------------------------------------------------
-- Public gallery view (safe attribution fields)
-- ---------------------------------------------------------------------------

drop view if exists public.media_public_gallery;

create view public.media_public_gallery
with (security_invoker = false)
as
select
  m.id,
  m.beach_id,
  b.slug as beach_slug,
  b.name as beach_name,
  m.photographer_id,
  coalesce(nullif(btrim(p.display_name), ''), 'BeachHero member') as photographer_display_name,
  m.media_type,
  m.storage_bucket,
  m.storage_path,
  m.capture_local_date,
  m.uploaded_at,
  m.width_px,
  m.height_px,
  m.duration_seconds,
  m.moderation_status,
  m.visibility
from public.media_assets m
join public.beaches b on b.id = m.beach_id
join public.profiles p on p.id = m.photographer_id
where m.visibility = 'public'
  and m.moderation_status = 'approved'
  and m.status = 'ready'
  and m.storage_bucket = 'media-public'
  and b.is_public;

grant select on public.media_public_gallery to anon, authenticated;

comment on view public.media_public_gallery is
  'Approved public Surf Drop media for beach galleries. No private buckets or candidate identities.';

-- ---------------------------------------------------------------------------
-- Surfers may see their own candidate rows for inbox status messaging.
-- Media asset bytes remain gated by surfer_can_view_media (visible_to_surfer only).
-- ---------------------------------------------------------------------------

drop policy if exists footage_candidates_surfer_select on public.footage_candidates;
create policy footage_candidates_surfer_select
  on public.footage_candidates for select
  using (
    surfer_id = auth.uid()
    or public.is_moderator()
    or public.is_photographer_of_media(media_asset_id)
  );

-- ---------------------------------------------------------------------------
-- Safe inbox projection: never expose storage paths unless authorized.
-- ---------------------------------------------------------------------------

create or replace view public.footage_inbox
with (security_invoker = false)
as
select
  c.id as candidate_id,
  c.surfer_id,
  c.authorization_status,
  c.authorized_at,
  c.match_basis,
  c.created_at,
  c.updated_at,
  c.media_asset_id,
  c.search_request_id,
  c.surf_session_id,
  m.media_type,
  m.capture_local_date,
  m.status as media_status,
  m.visibility as media_visibility,
  m.moderation_status,
  m.photographer_id,
  coalesce(nullif(btrim(p.display_name), ''), 'BeachHero member') as photographer_display_name,
  b.id as beach_id,
  b.slug as beach_slug,
  b.name as beach_name,
  case
    when c.authorization_status = 'visible_to_surfer'
      and m.status = 'ready'
      and m.moderation_status is distinct from 'rejected'
      and m.moderation_status is distinct from 'removed'
    then m.storage_bucket
    else null
  end as preview_storage_bucket,
  case
    when c.authorization_status = 'visible_to_surfer'
      and m.status = 'ready'
      and m.moderation_status is distinct from 'rejected'
      and m.moderation_status is distinct from 'removed'
    then m.storage_path
    else null
  end as preview_storage_path,
  (
    c.authorization_status = 'visible_to_surfer'
    and m.status = 'ready'
    and m.moderation_status is distinct from 'rejected'
    and m.moderation_status is distinct from 'removed'
  ) as preview_available
from public.footage_candidates c
join public.media_assets m on m.id = c.media_asset_id
join public.profiles p on p.id = m.photographer_id
join public.beaches b on b.id = m.beach_id
where c.surfer_id = auth.uid();

-- security_invoker=false runs as owner, so re-scope rows to the calling user via auth.uid().
-- Grant execute/select only to authenticated; anon gets nothing useful (auth.uid() null → empty).

revoke all on public.footage_inbox from public, anon;
grant select on public.footage_inbox to authenticated;

comment on view public.footage_inbox is
  'Surfer-owned Your Footage inbox. Storage paths only when authorization_status = visible_to_surfer.';

-- ---------------------------------------------------------------------------
-- Guest report insert helper validation (reason length / target)
-- ---------------------------------------------------------------------------

create or replace function public.submit_media_report(
  p_media_id uuid,
  p_reason text,
  p_details text default null
)
returns public.moderation_reports
language plpgsql
security definer
set search_path = public
as $$
declare
  reason_clean text := left(btrim(coalesce(p_reason, '')), 200);
  details_clean text := nullif(left(btrim(coalesce(p_details, '')), 2000), '');
  media_exists boolean;
  report public.moderation_reports%rowtype;
begin
  if auth.uid() is null then
    raise exception 'authentication required';
  end if;
  if reason_clean = '' then
    raise exception 'report reason is required';
  end if;

  select exists (
    select 1 from public.media_assets m where m.id = p_media_id
  ) into media_exists;
  if not media_exists then
    raise exception 'media not found';
  end if;

  -- Reporter must be able to see the media under RLS rules (public approved or authorized).
  if not exists (
    select 1
    from public.media_assets m
    where m.id = p_media_id
      and (
        (
          m.visibility = 'public'
          and m.moderation_status = 'approved'
          and m.status = 'ready'
        )
        or m.photographer_id = auth.uid()
        or public.is_moderator()
        or public.surfer_can_view_media(m.id)
      )
  ) then
    raise exception 'media not found';
  end if;

  insert into public.moderation_reports (
    reporter_id, target_table, target_id, reason, details, status
  ) values (
    auth.uid(), 'media_assets', p_media_id, reason_clean, details_clean, 'open'
  )
  returning * into report;

  return report;
end;
$$;

revoke all on function public.submit_media_report(uuid, text, text) from public;
grant execute on function public.submit_media_report(uuid, text, text) to authenticated;

comment on function public.submit_media_report(uuid, text, text) is
  'Authenticated report entry for visible media. Does not expose private media existence beyond access rules.';
