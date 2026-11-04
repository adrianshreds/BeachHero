-- HERO-19 Part A: audited media takedown + provisional 30-day retention/purge.
--
-- Provisional policy (Adrian-approved defaults; changeable later):
-- * Moderator takedown blocks access immediately on every delivery path.
-- * 30-day appeal/reinstatement window; reinstate restores only via normal
--   visibility/moderation rules (never bypasses them).
-- * After 30 days, a trusted purge permanently deletes Storage bytes for
--   taken-down / .revoked-* objects and keeps only a minimal audit row.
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
  'HERO-19 media takedown audit. Stores ids/reason/moderator/timestamps only — never media bytes or content. Provisional 30-day reinstate window then purge.';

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

comment on function public.media_assets_public_takedown() is
  'Renames media-public Storage objects to <path>.revoked-<uuid> when media leaves approved public gallery eligibility. Private takedown rename is handled by take_down_media_asset. Orphans retained until HERO-19 purge after the provisional appeal window.';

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
set search_path = public, storage
as $$
declare
  actor uuid := auth.uid();
  media public.media_assets%rowtype;
  prev_visibility public.media_visibility;
  prev_moderation public.moderation_status;
  prev_bucket text;
  prev_path text;
  reason_clean text := nullif(left(btrim(coalesce(p_reason, '')), 2000), '');
  revoked_name text;
  rename_count integer := 0;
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
  revoked_name := prev_path || '.revoked-' || gen_random_uuid()::text;

  update storage.objects
  set name = revoked_name
  where bucket_id = prev_bucket
    and name = prev_path;
  get diagnostics rename_count = row_count;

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
    case when rename_count > 0 then prev_bucket else null end,
    case when rename_count > 0 then revoked_name else null end,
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
  'Moderator-only audited media takedown. Renames Storage object, sets moderation_status=removed, writes media_takedown_events. No self-review. Reusable pattern for HERO-25 hide RPC.';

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
set search_path = public, storage
as $$
declare
  actor uuid := auth.uid();
  media public.media_assets%rowtype;
  event public.media_takedown_events%rowtype;
  notes_clean text := nullif(left(btrim(coalesce(p_notes, '')), 2000), '');
  rename_count integer := 0;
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

  -- Restore Storage object to the pre-takedown path before reapproval checks run.
  if event.revoked_storage_bucket is not null
     and event.revoked_storage_path is not null
     and event.previous_storage_path is not null then
    update storage.objects
    set name = event.previous_storage_path
    where bucket_id = event.revoked_storage_bucket
      and name = event.revoked_storage_path;
    get diagnostics rename_count = row_count;

    if rename_count = 0 then
      raise exception
        'cannot reinstate: revoked Storage object missing; upload a replacement then use trusted republish';
    end if;
  elsif event.previous_moderation_status = 'approved'
        and event.previous_visibility = 'public'
        and event.previous_storage_bucket = 'media-public' then
    raise exception
      'cannot reinstate public gallery media without a revoked Storage object to restore';
  end if;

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
  'Moderator-only reinstatement within the provisional 30-day window. Restores prior visibility/moderation only; never bypasses gallery reapproval rules. Denied after purge or deadline.';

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
set search_path = public, storage
as $$
declare
  lim integer := greatest(1, least(coalesce(p_limit, 100), 500));
begin
  if not public.is_service_or_postgres() then
    raise exception 'revoked media purge listing requires service role';
  end if;

  return query
  select *
  from (
    select
      e.id as event_id,
      e.media_asset_id,
      e.revoked_storage_bucket as storage_bucket,
      e.revoked_storage_path as storage_path,
      e.taken_down_at,
      e.reinstate_deadline_at,
      'takedown_event'::text as source
    from public.media_takedown_events e
    where e.reinstated_at is null
      and e.purged_at is null
      and e.reinstate_deadline_at <= now()
      and e.revoked_storage_bucket is not null
      and e.revoked_storage_path is not null

    union all

    -- Orphan .revoked-* blobs (e.g. HERO-15 public rename without an event row).
    select
      null::uuid as event_id,
      null::uuid as media_asset_id,
      o.bucket_id as storage_bucket,
      o.name as storage_path,
      o.updated_at as taken_down_at,
      o.updated_at + make_interval(days => public.media_takedown_appeal_days())
        as reinstate_deadline_at,
      'orphan_revoked'::text as source
    from storage.objects o
    where o.bucket_id in ('media-public', 'media-private')
      and o.name like '%.revoked-%'
      and o.updated_at <= now() - make_interval(days => public.media_takedown_appeal_days())
      and not exists (
        select 1
        from public.media_assets m
        where m.storage_bucket = o.bucket_id
          and m.storage_path = o.name
      )
      and not exists (
        select 1
        from public.media_takedown_events e
        where e.revoked_storage_bucket = o.bucket_id
          and e.revoked_storage_path = o.name
          and e.purged_at is null
          and e.reinstated_at is null
      )
  ) due_rows
  order by due_rows.reinstate_deadline_at asc
  limit lim;
end;
$$;

revoke all on function public.list_revoked_media_due_for_purge(integer) from public;
grant execute on function public.list_revoked_media_due_for_purge(integer) to service_role;

comment on function public.list_revoked_media_due_for_purge(integer) is
  'Service-role only. Lists expired takedown revoked paths and aged orphan .revoked-* objects for purge. Never returns media content.';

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
  'Service-role only. Marks takedown events purged and clears retained Storage path fields. Idempotent.';

create or replace function public.purge_expired_revoked_media_storage(
  p_limit integer default 100
)
returns table (
  purged_event_id uuid,
  purged_bucket text,
  purged_path text,
  source text
)
language plpgsql
security definer
set search_path = public, storage
as $$
declare
  rec record;
  deleted_count integer;
  event_ids uuid[] := array[]::uuid[];
begin
  if not public.is_service_or_postgres() then
    raise exception 'revoked media storage purge requires service role';
  end if;

  -- Allow Storage metadata DELETE for this trusted purge only.
  perform set_config('storage.allow_delete_query', 'true', true);

  for rec in
    select *
    from public.list_revoked_media_due_for_purge(p_limit)
  loop
    -- Never delete an object that is still the live path of approved/ready media.
    if exists (
      select 1
      from public.media_assets m
      where m.storage_bucket = rec.storage_bucket
        and m.storage_path = rec.storage_path
        and m.moderation_status = 'approved'
        and m.status = 'ready'
    ) then
      continue;
    end if;

    delete from storage.objects
    where bucket_id = rec.storage_bucket
      and name = rec.storage_path;
    get diagnostics deleted_count = row_count;

    if rec.event_id is not null then
      event_ids := array_append(event_ids, rec.event_id);
    end if;

    purged_event_id := rec.event_id;
    purged_bucket := rec.storage_bucket;
    purged_path := rec.storage_path;
    source := rec.source;
    return next;
  end loop;

  perform public.complete_revoked_media_purge(event_ids);

  -- Mark past-deadline events with no Storage path (already missing object).
  update public.media_takedown_events e
  set
    purged_at = coalesce(e.purged_at, now()),
    previous_storage_path = null,
    revoked_storage_bucket = null,
    revoked_storage_path = null
  where e.reinstated_at is null
    and e.purged_at is null
    and e.reinstate_deadline_at <= now()
    and e.revoked_storage_path is null;
end;
$$;

revoke all on function public.purge_expired_revoked_media_storage(integer) from public;
grant execute on function public.purge_expired_revoked_media_storage(integer) to service_role;

comment on function public.purge_expired_revoked_media_storage(integer) is
  'Service-role/postgres only. Idempotent purge of expired revoked Storage objects. Never deletes active approved content. Scheduling is out of scope (HERO-22); run via ops script.';
