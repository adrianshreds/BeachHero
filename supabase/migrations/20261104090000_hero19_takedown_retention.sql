-- HERO-19 Part A: audited media takedown + provisional 30-day retention/purge.
--
-- Provisional policy (Adrian-approved defaults; changeable later):
-- * Moderator takedown / owner withdrawal blocks access immediately via
--   moderation_status = 'removed' and/or status = 'removed' (gallery, app
--   content proxies, Storage RLS). Owners and moderators cannot SELECT or mint
--   signed URLs for removed objects (service_role only).
-- * After status block, the app quarantines bytes via the Storage API (move, or
--   copy+remove across buckets) into media-private quarantine/<event_id>/…
--   Outstanding path-bound signed URLs for the original key then fail. SQL must
--   never UPDATE storage.objects.name for live takedown (metadata/backend
--   divergence). media_assets.storage_path keeps the original key for reinstate.
-- * 30-day appeal/reinstatement window; reinstate moves bytes back via Storage
--   API first, then restores prior visibility/moderation only via normal rules.
-- * After 30 days, ops purge deletes the quarantine key (or original when
--   quarantine never completed) via the Storage API, confirms absence, then
--   records completion. SQL only lists + completes.
-- * Moderators cannot take down or reinstate media they uploaded (self-review).
-- * Report triage remains separate from media takedown.
-- * Legacy HERO-15 `.revoked-*` SQL-rename orphans are reconciled by realigning
--   metadata to the original key (the one permitted SQL metadata edit), then
--   deleting via the Storage API.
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
-- Minimal takedown / withdrawal audit (ids + reason + timestamps; never content)
-- ---------------------------------------------------------------------------

create type public.media_retention_event_type as enum (
  'moderator_takedown',
  'owner_withdrawal'
);

create type public.media_quarantine_status as enum (
  'pending',
  'done'
);

create table public.media_takedown_events (
  id uuid primary key default gen_random_uuid(),
  media_asset_id uuid not null references public.media_assets (id) on delete restrict,
  event_type public.media_retention_event_type not null default 'moderator_takedown',
  moderator_id uuid references public.profiles (id),
  reason text not null,
  report_id uuid references public.moderation_reports (id) on delete set null,
  previous_visibility public.media_visibility not null,
  previous_moderation_status public.moderation_status not null,
  previous_status public.media_asset_status not null default 'ready',
  previous_storage_bucket text not null,
  previous_storage_path text,
  -- Legacy aliases kept for purge listing compatibility; prefer quarantine_*.
  revoked_storage_bucket text,
  revoked_storage_path text,
  quarantine_status public.media_quarantine_status not null default 'pending',
  quarantine_storage_bucket text,
  quarantine_storage_path text,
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
  ),
  constraint media_takedown_actor_by_type check (
    (event_type = 'moderator_takedown' and moderator_id is not null)
    or (event_type = 'owner_withdrawal' and moderator_id is null)
  ),
  constraint media_takedown_quarantine_done_has_path check (
    quarantine_status = 'pending'
    or reinstated_at is not null
    or purged_at is not null
    or (
      quarantine_storage_bucket is not null
      and quarantine_storage_path is not null
    )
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

create index media_takedown_events_quarantine_pending_idx
  on public.media_takedown_events (taken_down_at)
  where quarantine_status = 'pending'
    and reinstated_at is null
    and purged_at is null;

comment on table public.media_takedown_events is
  'HERO-19 media retention audit (moderator takedown + owner withdrawal). Stores ids/reason/actor/timestamps, original Storage key, and service-only quarantine location — never media bytes. Provisional 30-day reinstate window then purge.';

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
  id, media_asset_id, event_type, moderator_id, reason, report_id,
  previous_visibility, previous_moderation_status, previous_status,
  quarantine_status,
  taken_down_at, reinstate_deadline_at, reinstated_at, reinstated_by,
  purged_at, created_at
) on public.media_takedown_events to authenticated;
grant all on table public.media_takedown_events to service_role;

-- ---------------------------------------------------------------------------
-- Storage SELECT: no non-service role may read removed objects (incl. owner/mod)
-- ---------------------------------------------------------------------------

drop policy if exists media_public_read_approved on storage.objects;
create policy media_public_read_approved
  on storage.objects for select
  using (
    bucket_id = 'media-public'
    and not exists (
      select 1
      from public.media_assets m
      where m.storage_bucket = 'media-public'
        and m.storage_path = name
        and (
          m.moderation_status = 'removed'
          or m.status = 'removed'
        )
    )
    and (
      public.is_moderator()
      or auth.uid()::text = (storage.foldername(name))[1]
      or exists (
        select 1
        from public.media_assets m
        where m.storage_bucket = 'media-public'
          and m.storage_path = name
          and m.visibility = 'public'
          and m.moderation_status = 'approved'
          and m.status = 'ready'
      )
    )
  );

drop policy if exists media_private_owner_read on storage.objects;
create policy media_private_owner_read
  on storage.objects for select
  using (
    bucket_id = 'media-private'
    -- Quarantine keys are service-role only (folder is not an owner uuid).
    and (storage.foldername(name))[1] is distinct from 'quarantine'
    and not exists (
      select 1
      from public.media_assets m
      where m.storage_bucket = 'media-private'
        and m.storage_path = name
        and (
          m.moderation_status = 'removed'
          or m.status = 'removed'
        )
    )
    and (
      auth.uid()::text = (storage.foldername(name))[1]
      or public.is_moderator()
      -- Authorized surfers receive bytes via app proxies with service role after
      -- footage_candidates.authorization_status = visible_to_surfer. Direct
      -- Storage RLS does not expose private objects to surfers.
    )
  );

comment on policy media_public_read_approved on storage.objects is
  'HERO-19: approved public gallery reads; owner/moderator folder access denied when media_assets is removed (moderation_status or status).';

comment on policy media_private_owner_read on storage.objects is
  'HERO-19: private owner/moderator reads; denied for removed media_assets and quarantine/* keys (service_role only).';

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
  withdrawing text := coalesce(nullif(current_setting('beachhero.withdrawing_media', true), ''), '');
begin
  if tg_op is distinct from 'UPDATE' then
    return new;
  end if;

  if public.is_service_or_postgres() then
    return new;
  end if;

  if new.moderation_status = 'removed'
     and old.moderation_status is distinct from 'removed'
     and taking_down is distinct from '1'
     and withdrawing is distinct from '1' then
    raise exception 'media takedown may only change via take_down_media_asset';
  end if;

  if old.moderation_status = 'removed'
     and new.moderation_status is distinct from 'removed'
     and reinstating is distinct from '1' then
    raise exception 'media reinstate may only change via reinstate_media_asset';
  end if;

  if new.status = 'removed'
     and old.status is distinct from 'removed'
     and withdrawing is distinct from '1'
     and taking_down is distinct from '1' then
    raise exception 'media withdrawal may only change via withdraw_own_media_asset';
  end if;

  if old.status = 'removed'
     and new.status is distinct from 'removed'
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
  'Requires audited take_down_media_asset / withdraw_own_media_asset / reinstate_media_asset for removed transitions (service_role/postgres exempt for fixtures).';

-- HERO-15 SQL metadata rename removed. Access is blocked by moderation_status /
-- status + Storage RLS. Outstanding signed URLs are invalidated by Storage API
-- quarantine on audited server paths (take_down / withdraw). Non-audited
-- leave-gallery transitions (e.g. moderator reject of approved public media with
-- no dedicated server quarantine path) rely on gallery eligibility + RLS; they
-- no longer SQL-rename. Documented residual: path-bound signed URLs minted
-- before a non-removed leave-gallery change are not moved unless a server path
-- quarantines them.
create or replace function public.media_assets_public_takedown()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- No-op: do not UPDATE storage.objects (SQL rename diverges from backend bytes).
  return new;
end;
$$;

comment on function public.media_assets_public_takedown() is
  'HERO-19: formerly HERO-15 SQL-renamed media-public objects on leave-gallery. Now a no-op — access blocking is status/RLS; Storage API quarantine is performed by audited server paths (take_down_media_asset / withdraw_own_media_asset). Does not rename Storage objects.';

-- ---------------------------------------------------------------------------
-- take_down_media_asset
-- ---------------------------------------------------------------------------

-- Client-facing result of takedown/reinstate/withdraw RPCs: no Storage locations.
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
  prev_status public.media_asset_status;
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

  if media.moderation_status = 'removed' or media.status = 'removed' then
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
  prev_status := media.status;
  prev_bucket := media.storage_bucket;
  prev_path := media.storage_path;

  -- Status blocks gallery + proxies + Storage RLS. Keep media_assets.storage_path
  -- at the original key; Storage API quarantine follows in the server action.
  perform set_config('beachhero.taking_down_media', '1', true);

  update public.media_assets
  set moderation_status = 'removed'
  where id = p_media_id;

  -- Scope the bypass flag to this single update (transaction-local GUCs
  -- would otherwise stay set for later statements in the same transaction).
  perform set_config('beachhero.taking_down_media', '', true);

  insert into public.media_takedown_events (
    media_asset_id,
    event_type,
    moderator_id,
    reason,
    report_id,
    previous_visibility,
    previous_moderation_status,
    previous_status,
    previous_storage_bucket,
    previous_storage_path,
    revoked_storage_bucket,
    revoked_storage_path,
    quarantine_status,
    taken_down_at,
    reinstate_deadline_at
  ) values (
    p_media_id,
    'moderator_takedown',
    actor,
    reason_clean,
    p_report_id,
    prev_visibility,
    prev_moderation,
    prev_status,
    prev_bucket,
    prev_path,
    -- Until quarantine completes, purge targets the original key.
    prev_bucket,
    prev_path,
    'pending',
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
  'Moderator-only audited media takedown. Sets moderation_status=removed (blocks delivery via gallery/proxies/RLS), records the original Storage bucket/path, sets quarantine_status=pending for Storage API quarantine. Does not rename Storage objects. No self-review. Reusable pattern for HERO-25 hide RPC.';

-- ---------------------------------------------------------------------------
-- withdraw_own_media_asset (owner ready → removed retention lifecycle)
-- ---------------------------------------------------------------------------

create or replace function public.withdraw_own_media_asset(
  p_media_id uuid,
  p_reason text default 'owner withdrawal'
)
returns public.media_takedown_receipt
language plpgsql
security definer
set search_path = public
as $$
declare
  actor uuid := auth.uid();
  media public.media_assets%rowtype;
  reason_clean text := nullif(left(btrim(coalesce(p_reason, '')), 2000), '');
  event public.media_takedown_events%rowtype;
  appeal_days integer := public.media_takedown_appeal_days();
  taken_at timestamptz := now();
begin
  if actor is null then
    raise exception 'authentication required';
  end if;
  if reason_clean is null then
    raise exception 'withdrawal reason is required';
  end if;

  select * into media
  from public.media_assets
  where id = p_media_id
  for update;

  if not found then
    raise exception 'media not found';
  end if;

  if media.photographer_id is distinct from actor then
    raise exception 'only the media owner may withdraw';
  end if;

  if media.status is distinct from 'ready' then
    raise exception 'only ready media can be withdrawn into retention';
  end if;

  if media.moderation_status = 'removed' or media.status = 'removed' then
    raise exception 'media is already removed';
  end if;

  if exists (
    select 1
    from public.media_takedown_events e
    where e.media_asset_id = p_media_id
      and e.reinstated_at is null
      and e.purged_at is null
  ) then
    raise exception 'media already has an active retention event';
  end if;

  perform set_config('beachhero.withdrawing_media', '1', true);

  update public.media_assets
  set status = 'removed'
  where id = p_media_id;

  perform set_config('beachhero.withdrawing_media', '', true);

  insert into public.media_takedown_events (
    media_asset_id,
    event_type,
    moderator_id,
    reason,
    previous_visibility,
    previous_moderation_status,
    previous_status,
    previous_storage_bucket,
    previous_storage_path,
    revoked_storage_bucket,
    revoked_storage_path,
    quarantine_status,
    taken_down_at,
    reinstate_deadline_at
  ) values (
    p_media_id,
    'owner_withdrawal',
    null,
    reason_clean,
    media.visibility,
    media.moderation_status,
    media.status,
    media.storage_bucket,
    media.storage_path,
    media.storage_bucket,
    media.storage_path,
    'pending',
    taken_at,
    taken_at + make_interval(days => appeal_days)
  )
  returning * into event;

  return row(
    event.id, event.media_asset_id, event.taken_down_at,
    event.reinstate_deadline_at, event.reinstated_at, event.purged_at
  )::public.media_takedown_receipt;
end;
$$;

revoke all on function public.withdraw_own_media_asset(uuid, text) from public;
grant execute on function public.withdraw_own_media_asset(uuid, text) to authenticated;

comment on function public.withdraw_own_media_asset(uuid, text) is
  'Owner-only withdrawal of ready media into the HERO-19 retention lifecycle. Sets status=removed (blocks Storage SELECT / delivery), records owner_withdrawal event with quarantine_status=pending. Storage API quarantine follows in the server action. Does not rename Storage objects.';

-- ---------------------------------------------------------------------------
-- record_media_quarantine (service_role only)
-- ---------------------------------------------------------------------------

create or replace function public.record_media_quarantine(
  p_event_id uuid,
  p_bucket text,
  p_path text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  updated integer := 0;
begin
  if not public.is_service_or_postgres() then
    raise exception 'record_media_quarantine requires service role';
  end if;

  if p_event_id is null
     or nullif(btrim(coalesce(p_bucket, '')), '') is null
     or nullif(btrim(coalesce(p_path, '')), '') is null then
    raise exception 'event id, bucket, and path are required';
  end if;

  update public.media_takedown_events e
  set
    quarantine_status = 'done',
    quarantine_storage_bucket = btrim(p_bucket),
    quarantine_storage_path = btrim(p_path),
    revoked_storage_bucket = btrim(p_bucket),
    revoked_storage_path = btrim(p_path)
  where e.id = p_event_id
    and e.reinstated_at is null
    and e.purged_at is null
    and e.quarantine_status = 'pending';

  get diagnostics updated = row_count;
  return updated > 0;
end;
$$;

revoke all on function public.record_media_quarantine(uuid, text, text) from public;
grant execute on function public.record_media_quarantine(uuid, text, text) to service_role;

comment on function public.record_media_quarantine(uuid, text, text) is
  'Service-role only. Records Storage API quarantine location and sets quarantine_status=done. media_assets.storage_path stays on the original key.';

-- ---------------------------------------------------------------------------
-- list_pending_media_quarantine (service_role / ops reconcile)
-- ---------------------------------------------------------------------------

create or replace function public.list_pending_media_quarantine(
  p_limit integer default 100
)
returns table (
  event_id uuid,
  media_asset_id uuid,
  event_type public.media_retention_event_type,
  storage_bucket text,
  storage_path text,
  taken_down_at timestamptz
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
    raise exception 'pending quarantine listing requires service role';
  end if;

  return query
  select
    e.id as event_id,
    e.media_asset_id,
    e.event_type,
    e.previous_storage_bucket as storage_bucket,
    e.previous_storage_path as storage_path,
    e.taken_down_at
  from public.media_takedown_events e
  where e.quarantine_status = 'pending'
    and e.reinstated_at is null
    and e.purged_at is null
    and e.previous_storage_path is not null
    and e.previous_storage_bucket is not null
  order by e.taken_down_at asc
  limit lim;
end;
$$;

revoke all on function public.list_pending_media_quarantine(integer) from public;
grant execute on function public.list_pending_media_quarantine(integer) to service_role;

comment on function public.list_pending_media_quarantine(integer) is
  'Service-role only. Lists retention events still awaiting Storage API quarantine for ops reconcile.';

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

  if event.event_type is distinct from 'moderator_takedown' then
    raise exception 'only moderator takedowns can be reinstated';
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

  -- App must Storage API move bytes back to previous_storage_path before calling
  -- when quarantine_status = done. Public reapproval still needs a live object.
  perform set_config('beachhero.reinstating_media', '1', true);

  update public.media_assets
  set
    moderation_status = event.previous_moderation_status,
    visibility = event.previous_visibility,
    status = event.previous_status
  where id = p_media_id;

  perform set_config('beachhero.reinstating_media', '', true);

  update public.media_takedown_events
  set
    reinstated_at = now(),
    reinstated_by = actor,
    revoked_storage_bucket = null,
    revoked_storage_path = null,
    quarantine_storage_bucket = null,
    quarantine_storage_path = null,
    quarantine_status = 'done'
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

  return row(
    event.id, event.media_asset_id, event.taken_down_at,
    event.reinstate_deadline_at, event.reinstated_at, event.purged_at
  )::public.media_takedown_receipt;
end;
$$;

revoke all on function public.reinstate_media_asset(uuid, text) from public;
grant execute on function public.reinstate_media_asset(uuid, text) to authenticated;

comment on function public.reinstate_media_asset(uuid, text) is
  'Moderator-only reinstatement within the provisional 30-day window. Call only after Storage API move back to the original key when quarantined. Restores prior visibility/moderation/status only; never bypasses gallery reapproval rules. Denied after purge, deadline, or for owner_withdrawal events.';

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
    -- Expired retention events: purge quarantine key when done, else original.
    select
      e.id as event_id,
      e.media_asset_id,
      case
        when e.quarantine_status = 'done'
          then coalesce(e.quarantine_storage_bucket, e.revoked_storage_bucket)
        else coalesce(e.revoked_storage_bucket, e.previous_storage_bucket)
      end as storage_bucket,
      case
        when e.quarantine_status = 'done'
          then coalesce(e.quarantine_storage_path, e.revoked_storage_path)
        else coalesce(e.revoked_storage_path, e.previous_storage_path)
      end as storage_path,
      e.taken_down_at,
      e.reinstate_deadline_at,
      case
        when e.event_type = 'owner_withdrawal' then 'owner_withdrawal'
        when e.quarantine_status = 'done' then 'quarantined_takedown_event'
        else 'takedown_event'
      end::text as source
    from public.media_takedown_events e
    where e.reinstated_at is null
      and e.purged_at is null
      and e.reinstate_deadline_at <= now()
      and case
            when e.quarantine_status = 'done'
              then coalesce(e.quarantine_storage_path, e.revoked_storage_path)
            else coalesce(e.revoked_storage_path, e.previous_storage_path)
          end is not null
      and case
            when e.quarantine_status = 'done'
              then coalesce(e.quarantine_storage_bucket, e.revoked_storage_bucket)
            else coalesce(e.revoked_storage_bucket, e.previous_storage_bucket)
          end is not null
      -- Never list a path that is currently live approved/ready.
      and not exists (
        select 1
        from public.media_assets m
        where m.storage_bucket = e.previous_storage_bucket
          and m.storage_path = e.previous_storage_path
          and m.moderation_status = 'approved'
          and m.status = 'ready'
      )
      -- Never list when the asset is still non-removed on both axes.
      and not exists (
        select 1
        from public.media_assets m
        where m.storage_bucket = e.previous_storage_bucket
          and m.storage_path = e.previous_storage_path
          and m.moderation_status is distinct from 'removed'
          and m.status is distinct from 'removed'
      )

    union all

    -- Expired events with no Storage path recorded (nothing to delete).
    select
      e.id as event_id,
      e.media_asset_id,
      coalesce(e.previous_storage_bucket, '') as storage_bucket,
      ''::text as storage_path,
      e.taken_down_at,
      e.reinstate_deadline_at,
      'pathless_takedown_event'::text as source
    from public.media_takedown_events e
    where e.reinstated_at is null
      and e.purged_at is null
      and e.reinstate_deadline_at <= now()
      and e.previous_storage_path is null
      and e.quarantine_storage_path is null
  ) due
  order by due.reinstate_deadline_at asc
  limit lim;
end;
$$;

revoke all on function public.list_revoked_media_due_for_purge(integer) from public;
grant execute on function public.list_revoked_media_due_for_purge(integer) to service_role;

comment on function public.list_revoked_media_due_for_purge(integer) is
  'Service-role only. Lists expired retention events with quarantine key (when done) or original key (when pending) for Storage API purge. Excludes live/non-removed paths. Never returns media content.';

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
    revoked_storage_path = null,
    quarantine_storage_bucket = null,
    quarantine_storage_path = null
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
  'Service-role only. Marks retention events purged and clears retained Storage path fields for an exact event-id list after Storage API delete succeeded. Idempotent.';

-- Physical bytes MUST be deleted via the Storage API (storage.from(bucket).remove)
-- against the quarantine key (or original when quarantine never completed). Do not
-- remove Storage rows with SQL — that orphans backend objects.
-- Ops: apps/web `npm run ops:purge-revoked-media` lists via
-- list_revoked_media_due_for_purge, removes via Storage API, then calls
-- complete_revoked_media_purge for the exact successfully deleted event ids.

-- ---------------------------------------------------------------------------
-- Legacy HERO-15 `.revoked-*` metadata reconciliation (service_role)
-- ---------------------------------------------------------------------------

create or replace function public.list_legacy_revoked_metadata_for_reconcile(
  p_limit integer default 100
)
returns table (
  bucket_id text,
  revoked_name text,
  original_name text,
  object_created_at timestamptz,
  skip_reason text
)
language plpgsql
security definer
set search_path = public, storage
as $$
#variable_conflict use_column
declare
  lim integer := greatest(1, least(coalesce(p_limit, 100), 500));
  appeal_days integer := public.media_takedown_appeal_days();
begin
  if not public.is_service_or_postgres() then
    raise exception 'legacy revoked reconcile listing requires service role';
  end if;

  return query
  select
    o.bucket_id::text,
    o.name::text as revoked_name,
    regexp_replace(o.name, '\.revoked-[0-9a-f-]+$', '')::text as original_name,
    o.created_at as object_created_at,
    case
      when exists (
        select 1
        from public.media_assets m
        where m.storage_bucket = o.bucket_id
          and m.storage_path = regexp_replace(o.name, '\.revoked-[0-9a-f-]+$', '')
      ) then 'live_media_assets_references_original'
      when exists (
        select 1
        from storage.objects o2
        where o2.bucket_id = o.bucket_id
          and o2.name = regexp_replace(o.name, '\.revoked-[0-9a-f-]+$', '')
      ) then 'original_metadata_row_exists'
      else null
    end::text as skip_reason
  from storage.objects o
  where o.name ~ '\.revoked-[0-9a-f-]+$'
    and o.created_at <= now() - make_interval(days => appeal_days)
  order by o.created_at asc
  limit lim;
end;
$$;

revoke all on function public.list_legacy_revoked_metadata_for_reconcile(integer) from public;
grant execute on function public.list_legacy_revoked_metadata_for_reconcile(integer) to service_role;

comment on function public.list_legacy_revoked_metadata_for_reconcile(integer) is
  'Service-role only. Lists HERO-15 `.revoked-*` metadata rows older than the retention window. skip_reason set when a live media_assets row or original metadata name exists (ops must skip).';

-- The one permitted SQL metadata edit: inverse of the buggy HERO-15 rename so
-- Storage API remove targets the backend bytes key.
create or replace function public.realign_legacy_revoked_storage_metadata(
  p_bucket text,
  p_revoked_name text,
  p_original_name text
)
returns boolean
language plpgsql
security definer
set search_path = public, storage
as $$
declare
  updated integer := 0;
begin
  if not public.is_service_or_postgres() then
    raise exception 'legacy revoked realign requires service role';
  end if;

  if p_bucket is null or p_revoked_name is null or p_original_name is null then
    raise exception 'bucket, revoked name, and original name are required';
  end if;

  if p_revoked_name is not distinct from p_original_name then
    raise exception 'revoked name must differ from original name';
  end if;

  if p_revoked_name not like (p_original_name || '.revoked-%')
     or p_revoked_name !~ '\.revoked-[0-9a-f-]{36}$' then
    raise exception 'revoked name must be original with .revoked-<uuid> suffix';
  end if;

  -- Refuse if a live asset still references the original key.
  if exists (
    select 1
    from public.media_assets m
    where m.storage_bucket = p_bucket
      and m.storage_path = p_original_name
  ) then
    raise exception 'refusing to realign: media_assets references original path';
  end if;

  -- Refuse if original metadata already exists (would collide).
  if exists (
    select 1
    from storage.objects o
    where o.bucket_id = p_bucket
      and o.name = p_original_name
  ) then
    raise exception 'refusing to realign: original metadata row already exists';
  end if;

  update storage.objects o
  set name = p_original_name
  where o.bucket_id = p_bucket
    and o.name = p_revoked_name;

  get diagnostics updated = row_count;
  return updated > 0;
end;
$$;

revoke all on function public.realign_legacy_revoked_storage_metadata(text, text, text) from public;
grant execute on function public.realign_legacy_revoked_storage_metadata(text, text, text) to service_role;

comment on function public.realign_legacy_revoked_storage_metadata(text, text, text) is
  'Service-role only. Permitted SQL metadata edit: renames `.revoked-*` storage.objects.name back to the original key so Storage API remove deletes backend bytes. Limited to legacy HERO-15 orphans.';

-- Fixture helper: reproduce the buggy HERO-15 SQL rename (metadata only) and
-- age the row past the retention window for reconcile tests/ops drills.
create or replace function public.seed_legacy_revoked_metadata_fixture(
  p_bucket text,
  p_original_name text,
  p_age_days integer default 40
)
returns text
language plpgsql
security definer
set search_path = public, storage
as $$
declare
  new_name text;
  age_days integer := greatest(coalesce(p_age_days, 40), public.media_takedown_appeal_days());
begin
  if not public.is_service_or_postgres() then
    raise exception 'legacy revoked fixture seed requires service role';
  end if;

  new_name := p_original_name || '.revoked-' || gen_random_uuid()::text;

  update storage.objects o
  set
    name = new_name,
    created_at = now() - make_interval(days => age_days)
  where o.bucket_id = p_bucket
    and o.name = p_original_name;

  if not found then
    raise exception 'storage object not found for legacy fixture seed';
  end if;

  return new_name;
end;
$$;

revoke all on function public.seed_legacy_revoked_metadata_fixture(text, text, integer) from public;
grant execute on function public.seed_legacy_revoked_metadata_fixture(text, text, integer) to service_role;

comment on function public.seed_legacy_revoked_metadata_fixture(text, text, integer) is
  'Service-role only. Applies the old HERO-15 SQL metadata rename (bytes stay under original) and ages created_at for reconcile testing. Not used by product paths.';
