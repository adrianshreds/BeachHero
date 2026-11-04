-- HERO-19 Part A: audited media takedown + provisional 30-day retention/purge.
--
-- Provisional policy (Adrian-approved defaults; changeable later):
-- * Moderator takedown blocks access immediately on every delivery path via
--   moderation_status = 'removed' (gallery, app content proxies, Storage RLS).
-- * Storage object bytes stay at their original bucket/path through the window.
--   Do NOT rename storage.objects in SQL — that only moves metadata and
--   diverges from the Storage backend key (download/remove break).
-- * 30-day appeal/reinstatement window; reinstate restores only via normal
--   visibility/moderation rules (never bypasses them).
-- * After 30 days, ops purge via Storage API permanently deletes Storage bytes
--   at the recorded original key (SQL only lists + records completion)
--   and keeps only a minimal audit row.
-- * Moderators cannot take down or reinstate media they uploaded (self-review).
-- * Report triage remains separate from media takedown (see prior HERO-19 groundwork).
--
-- HERO-25 reuse: a future hide_media_pending_review RPC can follow the same
-- audited security-definer + beachhero.* session-flag pattern without purging.

-- ---------------------------------------------------------------------------
-- Appeal window (provisional)
-- ---------------------------------------------------------------------------

create or replace function public.media_takedown_appeal_days()
returns integer
language sql
immutable
as $$
  select 30;
$$;

revoke all on function public.media_takedown_appeal_days() from public;
grant execute on function public.media_takedown_appeal_days() to authenticated, service_role;

comment on function public.media_takedown_appeal_days() is
  'Provisional HERO-19 appeal/reinstate window in days (default 30).';

-- ---------------------------------------------------------------------------
-- Minimal takedown audit (ids + reason + timestamps; never content)
-- ---------------------------------------------------------------------------

create table public.media_takedown_events (
  id uuid primary key default gen_random_uuid(),
  media_asset_id uuid not null references public.media_assets (id) on delete restrict,
  moderator_id uuid not null references public.profiles (id),
  reason text not null,
  report_id uuid references public.moderation_reports (id) on delete set null,
  previous_visibility public.media_visibility not null,
  previous_moderation_status public.moderation_status not null,
  previous_storage_bucket text not null,
  previous_storage_path text,
  revoked_storage_bucket text,
  revoked_storage_path text,
  taken_down_at timestamptz not null default now(),
  reinstate_deadline_at timestamptz not null,
  reinstated_at timestamptz,
  reinstated_by uuid references public.profiles (id),
  purged_at timestamptz,
  created_at timestamptz not null default now(),
  constraint media_takedown_reason_len check (
    char_length(btrim(reason)) between 1 and 2000
  ),
  constraint media_takedown_deadline_after_taken check (
    reinstate_deadline_at >= taken_down_at
  ),
  constraint media_takedown_reinstated_xor_purged check (
    reinstated_at is null or purged_at is null
  )
);

create unique index media_takedown_events_one_active
  on public.media_takedown_events (media_asset_id)
  where reinstated_at is null and purged_at is null;

create index media_takedown_events_purge_due_idx
  on public.media_takedown_events (reinstate_deadline_at)
  where reinstated_at is null and purged_at is null;

create index media_takedown_events_media_idx
  on public.media_takedown_events (media_asset_id, taken_down_at desc);

comment on table public.media_takedown_events is
  'HERO-19 media takedown audit. Stores ids/reason/moderator/timestamps and the real Storage bucket/path for later purge — never media bytes or content. Provisional 30-day reinstate window then purge.';

alter table public.media_takedown_events enable row level security;
alter table public.media_takedown_events force row level security;

create policy media_takedown_events_moderator_select
  on public.media_takedown_events for select
  using (public.is_moderator());

-- Moderators read the audit trail through RLS, but never internal Storage
-- locations (column-level grant). Anon gets nothing.
-- No INSERT/UPDATE/DELETE for clients: mutations go through security-definer RPCs only.
revoke all on table public.media_takedown_events from anon, authenticated;
grant select (
  id, media_asset_id, moderator_id, reason, report_id,
  previous_visibility, previous_moderation_status,
  taken_down_at, reinstate_deadline_at, reinstated_at, reinstated_by,
  purged_at, created_at
) on public.media_takedown_events to authenticated;
grant all on table public.media_takedown_events to service_role;

-- ---------------------------------------------------------------------------
-- Guard: removed transitions require audited RPC (except trusted service/postgres)
-- ---------------------------------------------------------------------------

create or replace function public.media_assets_takedown_transition_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  taking_down text := coalesce(nullif(current_setting('beachhero.taking_down_media', true), ''), '');
  reinstating text := coalesce(nullif(current_setting('beachhero.reinstating_media', true), ''), '');
begin
  if tg_op is distinct from 'UPDATE' then
    return new;
  end if;

  if public.is_service_or_postgres() then
    return new;
  end if;

  if new.moderation_status = 'removed'
     and old.moderation_status is distinct from 'removed'
     and taking_down is distinct from '1' then
    raise exception 'media takedown may only change via take_down_media_asset';
  end if;

  if old.moderation_status = 'removed'
     and new.moderation_status is distinct from 'removed'
     and reinstating is distinct from '1' then
    raise exception 'media reinstate may only change via reinstate_media_asset';
  end if;

  return new;
end;
$$;

drop trigger if exists media_assets_takedown_transition_guard on public.media_assets;
create trigger media_assets_takedown_transition_guard
  before update on public.media_assets
  for each row
  execute function public.media_assets_takedown_transition_guard();

comment on function public.media_assets_takedown_transition_guard() is
  'Requires audited take_down_media_asset / reinstate_media_asset for removed transitions (service_role/postgres exempt for fixtures).';

-- Audited HERO-19 take_down / reinstate rely on moderation_status for access
-- blocking. Skip the HERO-15 SQL metadata rename for those RPCs only so Storage
-- backend keys stay aligned with storage.objects.name. The HERO-15 migration
-- file is unchanged; non-audited leave-gallery paths still SQL-rename (follow-up).
create or replace function public.media_assets_public_takedown()
returns trigger
language plpgsql
security definer
set search_path = public, storage
as $$
declare
  was_public_gallery boolean;
  still_public_gallery boolean;
  taking_down text := coalesce(nullif(current_setting('beachhero.taking_down_media', true), ''), '');
  reinstating text := coalesce(nullif(current_setting('beachhero.reinstating_media', true), ''), '');
begin
  -- HERO-19 audited RPCs: status alone blocks delivery; do not SQL-rename.
  if taking_down = '1' or reinstating = '1' then
    return new;
  end if;

  was_public_gallery :=
    old.visibility = 'public'
    and old.moderation_status = 'approved'
    and old.status = 'ready'
    and old.storage_bucket = 'media-public';

  still_public_gallery :=
    new.visibility = 'public'
    and new.moderation_status = 'approved'
    and new.status = 'ready'
    and new.storage_bucket = 'media-public';

  -- Storage.protect_delete blocks DELETE; rename so prior signed URLs (path-bound) fail.
  -- NOTE: SQL rename only moves storage.objects metadata; backend bytes stay under
  -- the original key (HERO-15 follow-up — needs a Storage API based fix).
  if was_public_gallery and not still_public_gallery then
    update storage.objects
    set name = old.storage_path || '.revoked-' || gen_random_uuid()::text
    where bucket_id = 'media-public'
      and name = old.storage_path;
  end if;

  if was_public_gallery
     and still_public_gallery
     and old.storage_path is distinct from new.storage_path then
    update storage.objects
    set name = old.storage_path || '.revoked-' || gen_random_uuid()::text
    where bucket_id = 'media-public'
      and name = old.storage_path;
  end if;

  return new;
end;
$$;

comment on function public.media_assets_public_takedown() is
  'HERO-15: renames media-public Storage metadata when media leaves approved public gallery eligibility (non-audited paths). Skipped during HERO-19 take_down_media_asset / reinstate_media_asset — those rely on moderation_status and keep the original Storage key.';

-- ---------------------------------------------------------------------------
-- take_down_media_asset
-- ---------------------------------------------------------------------------

-- Client-facing result of takedown/reinstate RPCs: no Storage locations.
create type public.media_takedown_receipt as (
  event_id uuid,
  media_asset_id uuid,
  taken_down_at timestamptz,
  reinstate_deadline_at timestamptz,
  reinstated_at timestamptz,
  purged_at timestamptz
);

create or replace function public.take_down_media_asset(
  p_media_id uuid,
  p_reason text,
  p_report_id uuid default null
)
returns public.media_takedown_receipt
language plpgsql
security definer
set search_path = public
as $$
declare
  actor uuid := auth.uid();
  media public.media_assets%rowtype;
  prev_visibility public.media_visibility;
  prev_moderation public.moderation_status;
  prev_bucket text;
  prev_path text;
  reason_clean text := nullif(left(btrim(coalesce(p_reason, '')), 2000), '');
  event public.media_takedown_events%rowtype;
  report public.moderation_reports%rowtype;
  appeal_days integer := public.media_takedown_appeal_days();
  taken_at timestamptz := now();
begin
  if actor is null then
    raise exception 'authentication required';
  end if;
  if not public.is_moderator() then
    raise exception 'moderator role required';
  end if;
  if reason_clean is null then
    raise exception 'takedown reason is required';
  end if;

  select * into media
  from public.media_assets
  where id = p_media_id
  for update;

  if not found then
    raise exception 'media not found';
  end if;

  if media.photographer_id = actor then
    raise exception 'moderators cannot take down their own media';
  end if;

  if media.moderation_status = 'removed' then
    raise exception 'media is already taken down';
  end if;

  if exists (
    select 1
    from public.media_takedown_events e
    where e.media_asset_id = p_media_id
      and e.reinstated_at is null
      and e.purged_at is null
  ) then
    raise exception 'media already has an active takedown event';
  end if;

  if p_report_id is not null then
    select * into report
    from public.moderation_reports
    where id = p_report_id;

    if not found then
      raise exception 'report not found';
    end if;
    if report.target_table is distinct from 'media_assets'
       or report.target_id is distinct from p_media_id then
      raise exception 'report does not target this media asset';
    end if;
  end if;

  prev_visibility := media.visibility;
  prev_moderation := media.moderation_status;
  prev_bucket := media.storage_bucket;
  prev_path := media.storage_path;

  -- Status blocks gallery + proxies + Storage RLS. Keep the real Storage key
  -- so reinstate and Storage API purge stay aligned with the backend object.
  perform set_config('beachhero.taking_down_media', '1', true);

  update public.media_assets
  set moderation_status = 'removed'
  where id = p_media_id;

  insert into public.media_takedown_events (
    media_asset_id,
    moderator_id,
    reason,
    report_id,
    previous_visibility,
    previous_moderation_status,
    previous_storage_bucket,
    previous_storage_path,
    revoked_storage_bucket,
    revoked_storage_path,
    taken_down_at,
    reinstate_deadline_at
  ) values (
    p_media_id,
    actor,
    reason_clean,
    p_report_id,
    prev_visibility,
    prev_moderation,
    prev_bucket,
    prev_path,
    -- Record the real key for purge (revoked_* mirrors previous_* for ops list).
    prev_bucket,
    prev_path,
    taken_at,
    taken_at + make_interval(days => appeal_days)
  )
  returning * into event;

  insert into public.moderation_actions (
    moderator_id, action_type, target_table, target_id, notes
  ) values (
    actor,
    'media_takedown',
    'media_assets',
    p_media_id,
    left(
      format(
        'takedown event %s; report %s; reason: %s',
        event.id::text,
        coalesce(p_report_id::text, 'none'),
        reason_clean
      ),
      2000
    )
  );

  -- Return a receipt only: never hand internal Storage locations to the client.
  return row(
    event.id, event.media_asset_id, event.taken_down_at,
    event.reinstate_deadline_at, event.reinstated_at, event.purged_at
  )::public.media_takedown_receipt;
end;
$$;

revoke all on function public.take_down_media_asset(uuid, text, uuid) from public;
grant execute on function public.take_down_media_asset(uuid, text, uuid) to authenticated;

comment on function public.take_down_media_asset(uuid, text, uuid) is
  'Moderator-only audited media takedown. Sets moderation_status=removed (blocks delivery via gallery/proxies/RLS), records the real Storage bucket/path for later purge, writes media_takedown_events. Does not rename Storage objects. No self-review. Reusable pattern for HERO-25 hide RPC.';

-- ---------------------------------------------------------------------------
-- reinstate_media_asset
-- ---------------------------------------------------------------------------

create or replace function public.reinstate_media_asset(
  p_media_id uuid,
  p_notes text default null
)
returns public.media_takedown_receipt
language plpgsql
security definer
set search_path = public
as $$
declare
  actor uuid := auth.uid();
  media public.media_assets%rowtype;
  event public.media_takedown_events%rowtype;
  notes_clean text := nullif(left(btrim(coalesce(p_notes, '')), 2000), '');
begin
  if actor is null then
    raise exception 'authentication required';
  end if;
  if not public.is_moderator() then
    raise exception 'moderator role required';
  end if;

  select * into media
  from public.media_assets
  where id = p_media_id
  for update;

  if not found then
    raise exception 'media not found';
  end if;

  if media.photographer_id = actor then
    raise exception 'moderators cannot reinstate their own media';
  end if;

  select * into event
  from public.media_takedown_events
  where media_asset_id = p_media_id
    and reinstated_at is null
    and purged_at is null
  order by taken_down_at desc
  limit 1
  for update;

  if not found then
    raise exception 'no active takedown event for media';
  end if;

  if event.purged_at is not null then
    raise exception 'cannot reinstate after purge';
  end if;

  if now() >= event.reinstate_deadline_at then
    raise exception 'reinstatement window has expired';
  end if;

  if media.moderation_status is distinct from 'removed' then
    raise exception 'media is not in taken-down state';
  end if;

  -- Bytes were never moved; reapproval still requires a live object at storage_path
  -- (enforced by existing public-gallery reapproval guards).
  perform set_config('beachhero.reinstating_media', '1', true);

  update public.media_assets
  set
    moderation_status = event.previous_moderation_status,
    visibility = event.previous_visibility
  where id = p_media_id;

  update public.media_takedown_events
  set
    reinstated_at = now(),
    reinstated_by = actor,
    revoked_storage_bucket = null,
    revoked_storage_path = null
  where id = event.id
  returning * into event;

  insert into public.moderation_actions (
    moderator_id, action_type, target_table, target_id, notes
  ) values (
    actor,
    'media_reinstate',
    'media_assets',
    p_media_id,
    coalesce(
      notes_clean,
      format('reinstate event %s within provisional appeal window', event.id::text)
    )
  );

  -- Return a receipt only: never hand internal Storage locations to the client.
  return row(
    event.id, event.media_asset_id, event.taken_down_at,
    event.reinstate_deadline_at, event.reinstated_at, event.purged_at
  )::public.media_takedown_receipt;
end;
$$;

revoke all on function public.reinstate_media_asset(uuid, text) from public;
grant execute on function public.reinstate_media_asset(uuid, text) to authenticated;

comment on function public.reinstate_media_asset(uuid, text) is
  'Moderator-only reinstatement within the provisional 30-day window. Restores prior visibility/moderation only; never bypasses gallery reapproval rules. Bytes stay at the original Storage key. Denied after purge or deadline.';

-- ---------------------------------------------------------------------------
-- Purge helpers (service_role / postgres only)
-- ---------------------------------------------------------------------------

create or replace function public.list_revoked_media_due_for_purge(
  p_limit integer default 100
)
returns table (
  event_id uuid,
  media_asset_id uuid,
  storage_bucket text,
  storage_path text,
  taken_down_at timestamptz,
  reinstate_deadline_at timestamptz,
  source text
)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  lim integer := greatest(1, least(coalesce(p_limit, 100), 500));
begin
  if not public.is_service_or_postgres() then
    raise exception 'revoked media purge listing requires service role';
  end if;

  return query
  select
    due.event_id,
    due.media_asset_id,
    due.storage_bucket,
    due.storage_path,
    due.taken_down_at,
    due.reinstate_deadline_at,
    due.source
  from (
    -- Expired takedown events: purge the recorded real Storage key.
    select
      e.id as event_id,
      e.media_asset_id,
      coalesce(e.revoked_storage_bucket, e.previous_storage_bucket) as storage_bucket,
      coalesce(e.revoked_storage_path, e.previous_storage_path) as storage_path,
      e.taken_down_at,
      e.reinstate_deadline_at,
      'takedown_event'::text as source
    from public.media_takedown_events e
    where e.reinstated_at is null
      and e.purged_at is null
      and e.reinstate_deadline_at <= now()
      and coalesce(e.revoked_storage_path, e.previous_storage_path) is not null
      and coalesce(e.revoked_storage_bucket, e.previous_storage_bucket) is not null
      -- Never list a path that is currently live approved/ready.
      and not exists (
        select 1
        from public.media_assets m
        where m.storage_bucket = coalesce(e.revoked_storage_bucket, e.previous_storage_bucket)
          and m.storage_path = coalesce(e.revoked_storage_path, e.previous_storage_path)
          and m.moderation_status = 'approved'
          and m.status = 'ready'
      )
      -- Never list a path that belongs to a non-removed asset.
      and not exists (
        select 1
        from public.media_assets m
        where m.storage_bucket = coalesce(e.revoked_storage_bucket, e.previous_storage_bucket)
          and m.storage_path = coalesce(e.revoked_storage_path, e.previous_storage_path)
          and m.moderation_status is distinct from 'removed'
      )

    union all

    -- Expired events with no Storage path recorded (nothing to delete).
    select
      e.id as event_id,
      e.media_asset_id,
      coalesce(e.revoked_storage_bucket, e.previous_storage_bucket, '') as storage_bucket,
      ''::text as storage_path,
      e.taken_down_at,
      e.reinstate_deadline_at,
      'pathless_takedown_event'::text as source
    from public.media_takedown_events e
    where e.reinstated_at is null
      and e.purged_at is null
      and e.reinstate_deadline_at <= now()
      and coalesce(e.revoked_storage_path, e.previous_storage_path) is null

    -- Legacy HERO-15 orphan .revoked-* metadata rows are intentionally NOT listed.
    -- SQL rename left backend bytes under the original key; Storage API
    -- remove(.revoked-*) would orphan bytes. Needs a Storage API based fix
    -- (see docs/MEDIA_TAKEDOWN_RETENTION.md).
  ) due
  order by due.reinstate_deadline_at asc
  limit lim;
end;
$$;

revoke all on function public.list_revoked_media_due_for_purge(integer) from public;
grant execute on function public.list_revoked_media_due_for_purge(integer) to service_role;

comment on function public.list_revoked_media_due_for_purge(integer) is
  'Service-role only. Lists expired takedown events with their recorded real Storage keys for Storage API purge. Excludes live/non-removed paths and legacy HERO-15 .revoked-* orphans (metadata/backend divergence). Never returns media content.';

create or replace function public.complete_revoked_media_purge(
  p_event_ids uuid[]
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  updated integer := 0;
begin
  if not public.is_service_or_postgres() then
    raise exception 'revoked media purge completion requires service role';
  end if;

  if p_event_ids is null or cardinality(p_event_ids) = 0 then
    return 0;
  end if;

  update public.media_takedown_events e
  set
    purged_at = coalesce(e.purged_at, now()),
    previous_storage_path = null,
    revoked_storage_bucket = null,
    revoked_storage_path = null
  where e.id = any (p_event_ids)
    and e.reinstated_at is null
    and e.reinstate_deadline_at <= now();

  get diagnostics updated = row_count;
  return updated;
end;
$$;

revoke all on function public.complete_revoked_media_purge(uuid[]) from public;
grant execute on function public.complete_revoked_media_purge(uuid[]) to service_role;

comment on function public.complete_revoked_media_purge(uuid[]) is
  'Service-role only. Marks takedown events purged and clears retained Storage path fields for an exact event-id list after Storage API delete succeeded. Idempotent.';

-- Physical bytes MUST be deleted via the Storage API (storage.from(bucket).remove)
-- against the recorded original key. Do not remove Storage rows with SQL — that
-- orphans backend objects (see Supabase docs: guides/storage/management/delete-objects).
-- Ops: apps/web `npm run ops:purge-revoked-media` lists via
-- list_revoked_media_due_for_purge, removes via Storage API, then calls
-- complete_revoked_media_purge for the exact successfully deleted event ids.
