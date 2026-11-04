-- HERO-19 Part A: audited media takedown + provisional 30-day retention/purge.
--
-- Durable Storage state machines (authorize/record → idempotent Storage → complete):
-- * Takedown / withdrawal: status blocks access; event stores a deterministic
--   quarantine key before any Storage step; quarantine inspects both locations
--   and is retry-safe; record_media_quarantine marks done.
-- * Per-event Storage lease (storage_op / storage_lease_token / storage_lease_until):
--   claim_media_storage_op serializes quarantine | restore | purge. Completing
--   RPCs require the matching token; begin and purge listing skip unexpired leases.
-- * Reinstate: begin_media_reinstatement requires quarantine_status=done (authz +
--   reinstate_status=restoring) → idempotent Storage restore (both locations,
--   overwrite original from quarantine, size-match before quarantine delete) →
--   complete_media_reinstatement (service_role). Purge skips restoring events and
--   unexpired leases. abandon_stale_media_reinstatement returns stuck restoring
--   events to idle when the lease is expired and the restore is past N hours or
--   the deadline.
-- * Purge: Storage API delete; pending (not done) deletes both original and
--   quarantine keys; never SQL DELETE storage.objects.
-- * Legacy HERO-15 `.revoked-*`: discovery inserts durable cleanup rows before
--   any metadata edit; processing retries from those rows. Live =
--   media_assets referencing the key with moderation_status <> removed AND
--   status <> removed. Terminal removed assets enter legacy_takedown events
--   and purge only after the retention window. legacy_takedown is excluded from
--   list_pending_media_quarantine (legacy bytes use the cleanup row).
--
-- HERO-25 reuse: audited security-definer + beachhero.* session-flag pattern.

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
revoke all on function public.media_takedown_appeal_days() from anon, authenticated;
grant execute on function public.media_takedown_appeal_days() to authenticated, service_role;

comment on function public.media_takedown_appeal_days() is
  'Provisional HERO-19 appeal/reinstate window in days (default 30).';

create or replace function public.media_reinstatement_stale_hours()
returns integer
language sql
immutable
as $$
  select 24;
$$;

revoke all on function public.media_reinstatement_stale_hours() from public;
revoke all on function public.media_reinstatement_stale_hours() from anon, authenticated;
grant execute on function public.media_reinstatement_stale_hours() to service_role;

comment on function public.media_reinstatement_stale_hours() is
  'Hours after which a stuck reinstate_status=restoring event (expired lease) may be abandoned back to idle.';

-- ---------------------------------------------------------------------------
-- Minimal takedown / withdrawal audit (ids + reason + timestamps; never content)
-- ---------------------------------------------------------------------------

create type public.media_retention_event_type as enum (
  'moderator_takedown',
  'owner_withdrawal',
  'legacy_takedown'
);

create type public.media_quarantine_status as enum (
  'pending',
  'done'
);

create type public.media_reinstate_status as enum (
  'idle',
  'restoring'
);

create type public.media_storage_op as enum (
  'quarantine',
  'restore',
  'purge'
);

create type public.legacy_cleanup_status as enum (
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
  reinstate_status public.media_reinstate_status not null default 'idle',
  reinstate_started_by uuid references public.profiles (id),
  reinstate_started_at timestamptz,
  reinstate_notes text,
  -- Per-event Storage lease: serializes quarantine / restore / purge workers.
  storage_op public.media_storage_op,
  storage_lease_token uuid,
  storage_lease_until timestamptz,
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
    or (event_type = 'legacy_takedown' and moderator_id is null)
  ),
  constraint media_takedown_quarantine_done_has_path check (
    quarantine_status = 'pending'
    or reinstated_at is not null
    or purged_at is not null
    or (
      quarantine_storage_bucket is not null
      and quarantine_storage_path is not null
    )
  ),
  constraint media_takedown_restoring_fields check (
    reinstate_status = 'idle'
    or (
      reinstate_started_by is not null
      and reinstate_started_at is not null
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

create index media_takedown_events_reinstate_restoring_idx
  on public.media_takedown_events (reinstate_started_at)
  where reinstate_status = 'restoring'
    and reinstated_at is null
    and purged_at is null;

comment on table public.media_takedown_events is
  'HERO-19 media retention audit. Stores ids/reason/actor/timestamps, original Storage key, deterministic quarantine key (set before Storage steps), reinstate_status for durable restore, and a per-event Storage lease (storage_op/token/until). Never media bytes. Provisional 30-day reinstate window then purge.';

alter table public.media_takedown_events enable row level security;
alter table public.media_takedown_events force row level security;

create policy media_takedown_events_moderator_select
  on public.media_takedown_events for select
  using (public.is_moderator());

revoke all on table public.media_takedown_events from anon, authenticated;
grant select (
  id, media_asset_id, event_type, moderator_id, reason, report_id,
  previous_visibility, previous_moderation_status, previous_status,
  quarantine_status, reinstate_status,
  taken_down_at, reinstate_deadline_at, reinstated_at, reinstated_by,
  purged_at, created_at
) on public.media_takedown_events to authenticated;
grant all on table public.media_takedown_events to service_role;

-- Durable legacy `.revoked-*` cleanup rows (service_role only).
create table public.legacy_revoked_object_cleanups (
  id uuid primary key default gen_random_uuid(),
  bucket text not null,
  revoked_name text not null,
  original_name text not null,
  media_asset_id uuid references public.media_assets (id) on delete set null,
  takedown_event_id uuid references public.media_takedown_events (id) on delete set null,
  status public.legacy_cleanup_status not null default 'pending',
  attempts integer not null default 0,
  last_error text,
  eligible_at timestamptz not null,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  constraint legacy_revoked_cleanup_names check (
    revoked_name is distinct from original_name
    and revoked_name like (original_name || '.revoked-%')
  ),
  constraint legacy_revoked_cleanup_unique unique (bucket, revoked_name)
);

create index legacy_revoked_object_cleanups_pending_idx
  on public.legacy_revoked_object_cleanups (eligible_at)
  where status = 'pending';

comment on table public.legacy_revoked_object_cleanups is
  'HERO-19 service-only durable targets for legacy HERO-15 `.revoked-*` metadata cleanup. Inserted before any metadata edit so retries survive rename.';

alter table public.legacy_revoked_object_cleanups enable row level security;
alter table public.legacy_revoked_object_cleanups force row level security;
revoke all on table public.legacy_revoked_object_cleanups from anon, authenticated;
grant all on table public.legacy_revoked_object_cleanups to service_role;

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
    raise exception 'media reinstate may only change via complete_media_reinstatement';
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
    raise exception 'media reinstate may only change via complete_media_reinstatement';
  end if;

  -- Owners must not rebind Storage identity or visibility while removed.
  if (old.status = 'removed' or old.moderation_status = 'removed')
     and (
       new.storage_bucket is distinct from old.storage_bucket
       or new.storage_path is distinct from old.storage_path
       or new.visibility is distinct from old.visibility
     ) then
    raise exception 'removed media cannot change storage_bucket, storage_path, or visibility';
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
  'Requires audited take_down_media_asset / withdraw_own_media_asset / complete_media_reinstatement for removed transitions (service_role/postgres exempt for fixtures).';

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

create or replace function public.media_quarantine_object_path(
  p_event_id uuid,
  p_original_path text
)
returns text
language sql
immutable
as $$
  select 'quarantine/' || p_event_id::text || '/' ||
    case
      when strpos(coalesce(p_original_path, ''), '/') > 0
        then regexp_replace(p_original_path, '^.*/', '')
      else coalesce(p_original_path, '')
    end;
$$;

revoke all on function public.media_quarantine_object_path(uuid, text) from public;
revoke all on function public.media_quarantine_object_path(uuid, text) from anon, authenticated;
grant execute on function public.media_quarantine_object_path(uuid, text) to authenticated, service_role;

-- Live = references bucket+path and is non-removed on BOTH axes.
create or replace function public.media_storage_path_is_live(
  p_bucket text,
  p_path text
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.media_assets m
    where m.storage_bucket = p_bucket
      and m.storage_path = p_path
      and m.moderation_status is distinct from 'removed'
      and m.status is distinct from 'removed'
  );
$$;

revoke all on function public.media_storage_path_is_live(text, text) from public;
revoke all on function public.media_storage_path_is_live(text, text) from anon, authenticated;
grant execute on function public.media_storage_path_is_live(text, text) to service_role;

-- ---------------------------------------------------------------------------
-- take_down_media_asset
-- ---------------------------------------------------------------------------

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
  new_event_id uuid := gen_random_uuid();
  q_path text;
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
  q_path := public.media_quarantine_object_path(new_event_id, prev_path);

  -- Status blocks gallery + proxies + Storage RLS. Keep media_assets.storage_path
  -- at the original key; Storage API quarantine follows in the server action.
  perform set_config('beachhero.taking_down_media', '1', true);

  update public.media_assets
  set moderation_status = 'removed'
  where id = p_media_id;

  -- Scope the bypass flag to this single update.
  perform set_config('beachhero.taking_down_media', '', true);

  insert into public.media_takedown_events (
    id,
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
    quarantine_storage_bucket,
    quarantine_storage_path,
    taken_down_at,
    reinstate_deadline_at
  ) values (
    new_event_id,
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
    -- Until quarantine completes, purge targets the original key (and the
    -- predetermined quarantine key when not confirmed done).
    prev_bucket,
    prev_path,
    'pending',
    'media-private',
    q_path,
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

  return row(
    event.id, event.media_asset_id, event.taken_down_at,
    event.reinstate_deadline_at, event.reinstated_at, event.purged_at
  )::public.media_takedown_receipt;
end;
$$;

revoke all on function public.take_down_media_asset(uuid, text, uuid) from public;
revoke all on function public.take_down_media_asset(uuid, text, uuid) from anon, authenticated;
grant execute on function public.take_down_media_asset(uuid, text, uuid) to authenticated;

comment on function public.take_down_media_asset(uuid, text, uuid) is
  'Moderator-only audited media takedown. Sets moderation_status=removed, records the original Storage key and a deterministic quarantine/<event_id>/… path before any Storage step (quarantine_status=pending). Does not rename Storage objects. No self-review. Reusable pattern for HERO-25 hide RPC.';

-- ---------------------------------------------------------------------------
-- withdraw_own_media_asset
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
  new_event_id uuid := gen_random_uuid();
  q_path text;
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

  q_path := public.media_quarantine_object_path(new_event_id, media.storage_path);

  perform set_config('beachhero.withdrawing_media', '1', true);

  update public.media_assets
  set status = 'removed'
  where id = p_media_id;

  perform set_config('beachhero.withdrawing_media', '', true);

  insert into public.media_takedown_events (
    id,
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
    quarantine_storage_bucket,
    quarantine_storage_path,
    taken_down_at,
    reinstate_deadline_at
  ) values (
    new_event_id,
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
    'media-private',
    q_path,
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
revoke all on function public.withdraw_own_media_asset(uuid, text) from anon, authenticated;
grant execute on function public.withdraw_own_media_asset(uuid, text) to authenticated;

comment on function public.withdraw_own_media_asset(uuid, text) is
  'Owner-only withdrawal of ready media into the HERO-19 retention lifecycle. Sets status=removed, records owner_withdrawal event with deterministic quarantine key and quarantine_status=pending. Storage API quarantine follows in the server action. Does not rename Storage objects.';

-- ---------------------------------------------------------------------------
-- Per-event Storage lease (service_role only)
-- ---------------------------------------------------------------------------

create or replace function public.claim_media_storage_op(
  p_event_id uuid,
  p_op public.media_storage_op,
  p_ttl_seconds integer default 300
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  event public.media_takedown_events%rowtype;
  ttl integer := greatest(30, least(coalesce(p_ttl_seconds, 300), 3600));
  token uuid := gen_random_uuid();
begin
  if not public.is_service_or_postgres() then
    raise exception 'claim_media_storage_op requires service role';
  end if;
  if p_event_id is null or p_op is null then
    raise exception 'event id and storage op are required';
  end if;

  select * into event
  from public.media_takedown_events
  where id = p_event_id
  for update;

  if not found then
    raise exception 'takedown event not found';
  end if;

  if event.reinstated_at is not null then
    raise exception 'event already reinstated';
  end if;
  if event.purged_at is not null then
    raise exception 'event already purged';
  end if;

  if event.storage_lease_until is not null
     and event.storage_lease_until > clock_timestamp() then
    raise exception 'storage operation lease held';
  end if;

  if p_op = 'quarantine' then
    if event.reinstate_status is distinct from 'idle' then
      raise exception 'quarantine lease requires reinstate_status=idle';
    end if;
    if event.quarantine_status is not distinct from 'done' then
      raise exception 'quarantine already done';
    end if;
  elsif p_op = 'restore' then
    if event.reinstate_status is distinct from 'restoring' then
      raise exception 'restore lease requires reinstate_status=restoring';
    end if;
    if event.quarantine_status is distinct from 'done' then
      raise exception 'restore lease requires quarantine_status=done';
    end if;
  elsif p_op = 'purge' then
    if event.reinstate_status is distinct from 'idle' then
      raise exception 'purge lease requires reinstate_status=idle';
    end if;
    if event.reinstate_deadline_at > clock_timestamp() then
      raise exception 'purge lease requires expired reinstate window';
    end if;
  else
    raise exception 'unknown storage op';
  end if;

  update public.media_takedown_events
  set
    storage_op = p_op,
    storage_lease_token = token,
    storage_lease_until = clock_timestamp() + make_interval(secs => ttl)
  where id = p_event_id;

  return token;
end;
$$;

revoke all on function public.claim_media_storage_op(uuid, public.media_storage_op, integer) from public;
revoke all on function public.claim_media_storage_op(uuid, public.media_storage_op, integer) from anon, authenticated;
grant execute on function public.claim_media_storage_op(uuid, public.media_storage_op, integer) to service_role;

comment on function public.claim_media_storage_op(uuid, public.media_storage_op, integer) is
  'Service-role only. SELECT … FOR UPDATE claim of a per-event Storage lease. Grants only when no unexpired lease and state matches the op (quarantine: idle, not done, not purged; restore: restoring + quarantine done; purge: idle + past deadline). Stale/expired leases are reclaimable.';

-- Release a lease early when a Storage step fails, so the next attempt can
-- retry immediately instead of waiting for the TTL. Only the holder's token
-- can release it.
create or replace function public.release_media_storage_op(
  p_event_id uuid,
  p_lease_token uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  released integer;
begin
  if not public.is_service_or_postgres() then
    raise exception 'storage lease release requires service role';
  end if;

  update public.media_takedown_events
  set
    storage_op = null,
    storage_lease_token = null,
    storage_lease_until = null
  where id = p_event_id
    and storage_lease_token = p_lease_token;
  get diagnostics released = row_count;
  return released > 0;
end;
$$;

revoke all on function public.release_media_storage_op(uuid, uuid) from public;
revoke all on function public.release_media_storage_op(uuid, uuid) from anon, authenticated;
grant execute on function public.release_media_storage_op(uuid, uuid) to service_role;

comment on function public.release_media_storage_op(uuid, uuid) is
  'Service-role only. Clears a Storage lease held by the given token (failure path), so retries need not wait for the TTL.';

create or replace function public.validate_media_storage_lease(
  p_event_id uuid,
  p_op public.media_storage_op,
  p_lease_token uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  event public.media_takedown_events%rowtype;
begin
  if not public.is_service_or_postgres() then
    raise exception 'validate_media_storage_lease requires service role';
  end if;

  select * into event
  from public.media_takedown_events
  where id = p_event_id;

  if not found then
    return false;
  end if;

  if event.reinstated_at is not null or event.purged_at is not null then
    return false;
  end if;

  if event.storage_op is distinct from p_op
     or event.storage_lease_token is distinct from p_lease_token
     or event.storage_lease_until is null
     or event.storage_lease_until <= clock_timestamp() then
    return false;
  end if;

  if p_op = 'quarantine' then
    return event.reinstate_status = 'idle'
      and event.quarantine_status = 'pending';
  elsif p_op = 'restore' then
    return event.reinstate_status = 'restoring'
      and event.quarantine_status = 'done';
  elsif p_op = 'purge' then
    return event.reinstate_status = 'idle'
      and event.reinstate_deadline_at <= clock_timestamp();
  end if;

  return false;
end;
$$;

revoke all on function public.validate_media_storage_lease(uuid, public.media_storage_op, uuid) from public;
revoke all on function public.validate_media_storage_lease(uuid, public.media_storage_op, uuid) from anon, authenticated;
grant execute on function public.validate_media_storage_lease(uuid, public.media_storage_op, uuid) to service_role;

comment on function public.validate_media_storage_lease(uuid, public.media_storage_op, uuid) is
  'Service-role only. Cheap pre-Storage check that the claim token is still unexpired and state still matches the op.';

create or replace function public.abandon_stale_media_reinstatement(
  p_event_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  event public.media_takedown_events%rowtype;
  stale_hours integer := public.media_reinstatement_stale_hours();
  updated integer := 0;
begin
  if not public.is_service_or_postgres() then
    raise exception 'abandon_stale_media_reinstatement requires service role';
  end if;

  select * into event
  from public.media_takedown_events
  where id = p_event_id
  for update;

  if not found then
    return false;
  end if;

  if event.reinstate_status is distinct from 'restoring'
     or event.reinstated_at is not null
     or event.purged_at is not null then
    return false;
  end if;

  -- Refuse while a restore lease is still held.
  if event.storage_lease_until is not null
     and event.storage_lease_until > clock_timestamp() then
    return false;
  end if;

  -- Only abandon restores stuck longer than stale_hours. The deadline is
  -- checked when reinstatement begins; an authorized restore isn't cancelled
  -- just because the clock passed it.
  if event.reinstate_started_at is not null
     and event.reinstate_started_at > clock_timestamp() - make_interval(hours => stale_hours) then
    return false;
  end if;

  -- The restore may have moved bytes back to the original key before failing,
  -- so the location is no longer known: mark quarantine pending so the normal
  -- both-location quarantine reconcile (or a pending purge, which deletes both
  -- keys) handles them.
  update public.media_takedown_events
  set
    quarantine_status = 'pending',
    reinstate_status = 'idle',
    reinstate_started_by = null,
    reinstate_started_at = null,
    reinstate_notes = null,
    storage_op = null,
    storage_lease_token = null,
    storage_lease_until = null
  where id = p_event_id
    and reinstate_status = 'restoring'
    and reinstated_at is null
    and purged_at is null;

  get diagnostics updated = row_count;
  return updated > 0;
end;
$$;

revoke all on function public.abandon_stale_media_reinstatement(uuid) from public;
revoke all on function public.abandon_stale_media_reinstatement(uuid) from anon, authenticated;
grant execute on function public.abandon_stale_media_reinstatement(uuid) to service_role;

comment on function public.abandon_stale_media_reinstatement(uuid) is
  'Service-role only. Returns a stuck reinstate_status=restoring event to idle when its Storage lease is expired and it has been restoring longer than media_reinstatement_stale_hours() or is past the reinstate deadline. Enables purge after the window.';

-- ---------------------------------------------------------------------------
-- record_media_quarantine (service_role only)
-- ---------------------------------------------------------------------------

drop function if exists public.record_media_quarantine(uuid, text, text);

create or replace function public.record_media_quarantine(
  p_event_id uuid,
  p_bucket text,
  p_path text,
  p_lease_token uuid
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
     or p_lease_token is null
     or nullif(btrim(coalesce(p_bucket, '')), '') is null
     or nullif(btrim(coalesce(p_path, '')), '') is null then
    raise exception 'event id, lease token, bucket, and path are required';
  end if;

  update public.media_takedown_events e
  set
    quarantine_status = 'done',
    quarantine_storage_bucket = btrim(p_bucket),
    quarantine_storage_path = btrim(p_path),
    revoked_storage_bucket = btrim(p_bucket),
    revoked_storage_path = btrim(p_path),
    storage_op = null,
    storage_lease_token = null,
    storage_lease_until = null
  where e.id = p_event_id
    and e.reinstated_at is null
    and e.purged_at is null
    and e.quarantine_status = 'pending'
    and e.reinstate_status = 'idle'
    and e.storage_op = 'quarantine'
    and e.storage_lease_token = p_lease_token
    and e.storage_lease_until is not null
    and e.storage_lease_until > clock_timestamp()
    and e.quarantine_storage_bucket is not distinct from btrim(p_bucket)
    and e.quarantine_storage_path is not distinct from btrim(p_path);

  get diagnostics updated = row_count;
  return updated > 0;
end;
$$;

revoke all on function public.record_media_quarantine(uuid, text, text, uuid) from public;
revoke all on function public.record_media_quarantine(uuid, text, text, uuid) from anon, authenticated;
grant execute on function public.record_media_quarantine(uuid, text, text, uuid) to service_role;

comment on function public.record_media_quarantine(uuid, text, text, uuid) is
  'Service-role only. Marks quarantine_status=done for a pending event only when the deterministic quarantine bucket/path already recorded at takedown match and the quarantine lease token is valid. Releases the lease. media_assets.storage_path stays on the original key.';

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
  quarantine_bucket text,
  quarantine_path text,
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
    e.quarantine_storage_bucket as quarantine_bucket,
    e.quarantine_storage_path as quarantine_path,
    e.taken_down_at
  from public.media_takedown_events e
  where e.quarantine_status = 'pending'
    and e.reinstated_at is null
    and e.purged_at is null
    and e.reinstate_status = 'idle'
    and e.event_type is distinct from 'legacy_takedown'
    and (e.storage_lease_until is null or e.storage_lease_until <= clock_timestamp())
    and e.previous_storage_path is not null
    and e.previous_storage_bucket is not null
    and e.quarantine_storage_path is not null
    and e.quarantine_storage_bucket is not null
  order by e.taken_down_at asc
  limit lim;
end;
$$;

revoke all on function public.list_pending_media_quarantine(integer) from public;
revoke all on function public.list_pending_media_quarantine(integer) from anon, authenticated;
grant execute on function public.list_pending_media_quarantine(integer) to service_role;

comment on function public.list_pending_media_quarantine(integer) is
  'Service-role only. Lists retention events awaiting Storage API quarantine (excludes legacy_takedown; skips unexpired Storage leases), including the deterministic quarantine destination recorded at takedown.';

-- ---------------------------------------------------------------------------
-- begin_media_reinstatement / complete_media_reinstatement
-- ---------------------------------------------------------------------------

create or replace function public.begin_media_reinstatement(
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

  if clock_timestamp() >= event.reinstate_deadline_at then
    raise exception 'reinstatement window has expired';
  end if;

  if media.moderation_status is distinct from 'removed' then
    raise exception 'media is not in taken-down state';
  end if;

  if event.storage_lease_until is not null
     and event.storage_lease_until > clock_timestamp() then
    raise exception 'storage operation in progress';
  end if;

  -- Idempotent resume: already restoring by this moderator (or any) stays restoring.
  if event.reinstate_status = 'restoring' then
    if event.quarantine_status is distinct from 'done' then
      raise exception 'quarantine must complete before reinstatement';
    end if;
    return row(
      event.id, event.media_asset_id, event.taken_down_at,
      event.reinstate_deadline_at, event.reinstated_at, event.purged_at
    )::public.media_takedown_receipt;
  end if;

  if event.quarantine_status is distinct from 'done' then
    raise exception 'quarantine must complete before reinstatement';
  end if;

  update public.media_takedown_events
  set
    reinstate_status = 'restoring',
    reinstate_started_by = actor,
    reinstate_started_at = now(),
    reinstate_notes = notes_clean
  where id = event.id
  returning * into event;

  return row(
    event.id, event.media_asset_id, event.taken_down_at,
    event.reinstate_deadline_at, event.reinstated_at, event.purged_at
  )::public.media_takedown_receipt;
end;
$$;

revoke all on function public.begin_media_reinstatement(uuid, text) from public;
revoke all on function public.begin_media_reinstatement(uuid, text) from anon, authenticated;
grant execute on function public.begin_media_reinstatement(uuid, text) to authenticated;

comment on function public.begin_media_reinstatement(uuid, text) is
  'Moderator-only. Authorizes reinstatement (no self-review, moderator_takedown only, deadline via clock_timestamp(), not purged, quarantine_status=done, no unexpired Storage lease) and sets reinstate_status=restoring before any Storage restore. Idempotent when already restoring. No Storage side effects.';

drop function if exists public.complete_media_reinstatement(uuid);

create or replace function public.complete_media_reinstatement(
  p_event_id uuid,
  p_lease_token uuid
)
returns public.media_takedown_receipt
language plpgsql
security definer
set search_path = public
as $$
declare
  event public.media_takedown_events%rowtype;
  media public.media_assets%rowtype;
  actor uuid;
begin
  if not public.is_service_or_postgres() then
    raise exception 'complete_media_reinstatement requires service role';
  end if;

  if p_lease_token is null then
    raise exception 'restore lease token is required';
  end if;

  select * into event
  from public.media_takedown_events
  where id = p_event_id
  for update;

  if not found then
    raise exception 'takedown event not found';
  end if;

  if event.reinstate_status is distinct from 'restoring' then
    raise exception 'event is not restoring';
  end if;

  if event.reinstated_at is not null then
    raise exception 'event already reinstated';
  end if;

  if event.purged_at is not null then
    raise exception 'cannot reinstate after purge';
  end if;

  if event.storage_op is distinct from 'restore'
     or event.storage_lease_token is distinct from p_lease_token
     or event.storage_lease_until is null
     or event.storage_lease_until <= clock_timestamp() then
    raise exception 'valid restore lease token required';
  end if;

  select * into media
  from public.media_assets
  where id = event.media_asset_id
  for update;

  if not found then
    raise exception 'media not found';
  end if;

  actor := event.reinstate_started_by;

  perform set_config('beachhero.reinstating_media', '1', true);

  update public.media_assets
  set
    moderation_status = event.previous_moderation_status,
    visibility = event.previous_visibility,
    status = event.previous_status
  where id = event.media_asset_id;

  perform set_config('beachhero.reinstating_media', '', true);

  update public.media_takedown_events
  set
    reinstated_at = now(),
    reinstated_by = actor,
    reinstate_status = 'idle',
    revoked_storage_bucket = null,
    revoked_storage_path = null,
    quarantine_storage_bucket = null,
    quarantine_storage_path = null,
    quarantine_status = 'done',
    storage_op = null,
    storage_lease_token = null,
    storage_lease_until = null
  where id = event.id
  returning * into event;

  if actor is not null then
    insert into public.moderation_actions (
      moderator_id, action_type, target_table, target_id, notes
    ) values (
      actor,
      'media_reinstate',
      'media_assets',
      event.media_asset_id,
      coalesce(
        event.reinstate_notes,
        format('reinstate event %s within provisional appeal window', event.id::text)
      )
    );
  end if;

  return row(
    event.id, event.media_asset_id, event.taken_down_at,
    event.reinstate_deadline_at, event.reinstated_at, event.purged_at
  )::public.media_takedown_receipt;
end;
$$;

revoke all on function public.complete_media_reinstatement(uuid, uuid) from public;
revoke all on function public.complete_media_reinstatement(uuid, uuid) from anon, authenticated;
grant execute on function public.complete_media_reinstatement(uuid, uuid) to service_role;

comment on function public.complete_media_reinstatement(uuid, uuid) is
  'Service-role only. Completes a restoring reinstatement with a valid restore lease token: restores prior visibility/moderation/status under the transition guard, sets reinstated_at, releases the lease. Succeeds only when reinstate_status=restoring. Call after idempotent Storage restore.';

create or replace function public.list_pending_media_reinstatements(
  p_limit integer default 100
)
returns table (
  event_id uuid,
  media_asset_id uuid,
  quarantine_status public.media_quarantine_status,
  previous_storage_bucket text,
  previous_storage_path text,
  quarantine_storage_bucket text,
  quarantine_storage_path text,
  reinstate_started_at timestamptz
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
    raise exception 'pending reinstatement listing requires service role';
  end if;

  return query
  select
    e.id as event_id,
    e.media_asset_id,
    e.quarantine_status,
    e.previous_storage_bucket,
    e.previous_storage_path,
    e.quarantine_storage_bucket,
    e.quarantine_storage_path,
    e.reinstate_started_at
  from public.media_takedown_events e
  where e.reinstate_status = 'restoring'
    and e.reinstated_at is null
    and e.purged_at is null
  order by e.reinstate_started_at asc nulls first
  limit lim;
end;
$$;

revoke all on function public.list_pending_media_reinstatements(integer) from public;
revoke all on function public.list_pending_media_reinstatements(integer) from anon, authenticated;
grant execute on function public.list_pending_media_reinstatements(integer) to service_role;

comment on function public.list_pending_media_reinstatements(integer) is
  'Service-role only. Lists reinstate_status=restoring events for ops reconcile resume after Storage restore or complete_media_reinstatement failure.';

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
  secondary_storage_bucket text,
  secondary_storage_path text,
  quarantine_status public.media_quarantine_status,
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
    due.secondary_storage_bucket,
    due.secondary_storage_path,
    due.quarantine_status,
    due.taken_down_at,
    due.reinstate_deadline_at,
    due.source
  from (
    select
      e.id as event_id,
      e.media_asset_id,
      case
        when e.quarantine_status = 'done'
          then coalesce(e.quarantine_storage_bucket, e.revoked_storage_bucket)
        else coalesce(e.previous_storage_bucket, e.revoked_storage_bucket)
      end as storage_bucket,
      case
        when e.quarantine_status = 'done'
          then coalesce(e.quarantine_storage_path, e.revoked_storage_path)
        else coalesce(e.previous_storage_path, e.revoked_storage_path)
      end as storage_path,
      case
        when e.quarantine_status = 'done' then null::text
        else e.quarantine_storage_bucket
      end as secondary_storage_bucket,
      case
        when e.quarantine_status = 'done' then null::text
        else e.quarantine_storage_path
      end as secondary_storage_path,
      e.quarantine_status,
      e.taken_down_at,
      e.reinstate_deadline_at,
      case
        when e.event_type = 'owner_withdrawal' then 'owner_withdrawal'
        when e.event_type = 'legacy_takedown' then 'legacy_takedown'
        when e.quarantine_status = 'done' then 'quarantined_takedown_event'
        else 'takedown_event'
      end::text as source
    from public.media_takedown_events e
    where e.reinstated_at is null
      and e.purged_at is null
      and e.reinstate_status is distinct from 'restoring'
      and (e.storage_lease_until is null or e.storage_lease_until <= clock_timestamp())
      and e.reinstate_deadline_at <= now()
      and case
            when e.quarantine_status = 'done'
              then coalesce(e.quarantine_storage_path, e.revoked_storage_path)
            else coalesce(e.previous_storage_path, e.revoked_storage_path)
          end is not null
      and case
            when e.quarantine_status = 'done'
              then coalesce(e.quarantine_storage_bucket, e.revoked_storage_bucket)
            else coalesce(e.previous_storage_bucket, e.revoked_storage_bucket)
          end is not null
      and not public.media_storage_path_is_live(
        e.previous_storage_bucket,
        e.previous_storage_path
      )
      and not exists (
        select 1
        from public.media_assets m
        where m.storage_bucket = e.previous_storage_bucket
          and m.storage_path = e.previous_storage_path
          and m.moderation_status = 'approved'
          and m.status = 'ready'
      )

    union all

    select
      e.id as event_id,
      e.media_asset_id,
      coalesce(e.previous_storage_bucket, '') as storage_bucket,
      ''::text as storage_path,
      null::text as secondary_storage_bucket,
      null::text as secondary_storage_path,
      e.quarantine_status,
      e.taken_down_at,
      e.reinstate_deadline_at,
      'pathless_takedown_event'::text as source
    from public.media_takedown_events e
    where e.reinstated_at is null
      and e.purged_at is null
      and e.reinstate_status is distinct from 'restoring'
      and (e.storage_lease_until is null or e.storage_lease_until <= clock_timestamp())
      and e.reinstate_deadline_at <= now()
      and e.previous_storage_path is null
      and e.quarantine_storage_path is null
  ) due
  order by due.reinstate_deadline_at asc
  limit lim;
end;
$$;

revoke all on function public.list_revoked_media_due_for_purge(integer) from public;
revoke all on function public.list_revoked_media_due_for_purge(integer) from anon, authenticated;
grant execute on function public.list_revoked_media_due_for_purge(integer) to service_role;

comment on function public.list_revoked_media_due_for_purge(integer) is
  'Service-role only. Lists expired retention events for Storage API purge. Skips reinstate_status=restoring and unexpired Storage leases. When quarantine is not done, secondary_* carries the predetermined quarantine key so both locations are deleted. Excludes live paths. Never returns media content.';

drop function if exists public.complete_revoked_media_purge(uuid[]);

create or replace function public.complete_revoked_media_purge(
  p_event_id uuid,
  p_lease_token uuid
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
    raise exception 'revoked media purge completion requires service role';
  end if;

  if p_event_id is null or p_lease_token is null then
    raise exception 'event id and purge lease token are required';
  end if;

  update public.media_takedown_events e
  set
    purged_at = coalesce(e.purged_at, now()),
    previous_storage_path = null,
    revoked_storage_bucket = null,
    revoked_storage_path = null,
    quarantine_storage_bucket = null,
    quarantine_storage_path = null,
    storage_op = null,
    storage_lease_token = null,
    storage_lease_until = null
  where e.id = p_event_id
    and e.reinstated_at is null
    and e.reinstate_status is distinct from 'restoring'
    and e.reinstate_deadline_at <= now()
    and e.storage_op = 'purge'
    and e.storage_lease_token = p_lease_token
    and e.storage_lease_until is not null
    and e.storage_lease_until > clock_timestamp();

  get diagnostics updated = row_count;
  return updated > 0;
end;
$$;

revoke all on function public.complete_revoked_media_purge(uuid, uuid) from public;
revoke all on function public.complete_revoked_media_purge(uuid, uuid) from anon, authenticated;
grant execute on function public.complete_revoked_media_purge(uuid, uuid) to service_role;

comment on function public.complete_revoked_media_purge(uuid, uuid) is
  'Service-role only. Marks one retention event purged with a valid purge lease token and clears retained Storage path fields after Storage API delete succeeded. Refuses restoring events. Releases the lease.';

-- ---------------------------------------------------------------------------
-- Legacy HERO-15 `.revoked-*` durable cleanup
-- ---------------------------------------------------------------------------

create or replace function public.discover_legacy_revoked_object_cleanups(
  p_limit integer default 100
)
returns table (
  cleanup_id uuid,
  bucket_id text,
  revoked_name text,
  original_name text,
  media_asset_id uuid,
  takedown_event_id uuid,
  skip_reason text,
  inserted boolean
)
language plpgsql
security definer
set search_path = public, storage
as $$
#variable_conflict use_column
declare
  lim integer := greatest(1, least(coalesce(p_limit, 100), 500));
  appeal_days integer := public.media_takedown_appeal_days();
  rec record;
  live boolean;
  removed_asset_id uuid;
  removed_visibility public.media_visibility;
  removed_moderation public.moderation_status;
  removed_status public.media_asset_status;
  cleanup public.legacy_revoked_object_cleanups%rowtype;
  linked_event_id uuid;
  linked_deadline timestamptz;
  taken_at timestamptz;
  q_path text;
  new_event_id uuid;
  did_insert boolean;
  cleanup_exists boolean;
begin
  if not public.is_service_or_postgres() then
    raise exception 'legacy revoked discovery requires service role';
  end if;

  for rec in
    select
      o.bucket_id::text as bucket_id,
      o.name::text as revoked_name,
      regexp_replace(o.name, '\.revoked-[0-9a-f-]+$', '')::text as original_name,
      coalesce(o.updated_at, o.created_at, now()) as object_updated_at,
      o.created_at as object_created_at
    from storage.objects o
    where o.name ~ '\.revoked-[0-9a-f-]+$'
    order by o.created_at asc
    limit lim
  loop
    live := public.media_storage_path_is_live(rec.bucket_id, rec.original_name);

    if live then
      cleanup_id := null;
      bucket_id := rec.bucket_id;
      revoked_name := rec.revoked_name;
      original_name := rec.original_name;
      media_asset_id := null;
      takedown_event_id := null;
      skip_reason := 'live_media_assets_references_original';
      inserted := false;
      return next;
      continue;
    end if;

    if exists (
      select 1
      from storage.objects o2
      where o2.bucket_id = rec.bucket_id
        and o2.name = rec.original_name
    ) then
      cleanup_id := null;
      bucket_id := rec.bucket_id;
      revoked_name := rec.revoked_name;
      original_name := rec.original_name;
      media_asset_id := null;
      takedown_event_id := null;
      skip_reason := 'original_metadata_row_exists';
      inserted := false;
      return next;
      continue;
    end if;

    removed_asset_id := null;
    removed_visibility := null;
    removed_moderation := null;
    removed_status := null;
    select m.id, m.visibility, m.moderation_status, m.status
    into removed_asset_id, removed_visibility, removed_moderation, removed_status
    from public.media_assets m
    where m.storage_bucket = rec.bucket_id
      and m.storage_path = rec.original_name
      and (
        m.moderation_status = 'removed'
        or m.status = 'removed'
      )
    order by m.created_at asc
    limit 1;

    select * into cleanup
    from public.legacy_revoked_object_cleanups c
    where c.bucket = rec.bucket_id
      and c.revoked_name = rec.revoked_name;
    cleanup_exists := found;
    did_insert := false;

    if not cleanup_exists then
      taken_at := rec.object_updated_at;
      linked_event_id := null;
      linked_deadline := null;

      if removed_asset_id is not null then
        select e.id, e.reinstate_deadline_at
        into linked_event_id, linked_deadline
        from public.media_takedown_events e
        where e.media_asset_id = removed_asset_id
          and e.reinstated_at is null
          and e.purged_at is null
        order by e.taken_down_at desc
        limit 1;

        if linked_event_id is null then
          new_event_id := gen_random_uuid();
          q_path := public.media_quarantine_object_path(
            new_event_id,
            rec.original_name
          );
          insert into public.media_takedown_events (
            id,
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
            quarantine_storage_bucket,
            quarantine_storage_path,
            taken_down_at,
            reinstate_deadline_at
          ) values (
            new_event_id,
            removed_asset_id,
            'legacy_takedown',
            null,
            'legacy HERO-15 revoked metadata cleanup',
            removed_visibility,
            removed_moderation,
            removed_status,
            rec.bucket_id,
            rec.original_name,
            rec.bucket_id,
            rec.original_name,
            'pending',
            'media-private',
            q_path,
            taken_at,
            taken_at + make_interval(days => appeal_days)
          )
          returning id, reinstate_deadline_at
          into linked_event_id, linked_deadline;
        end if;
      end if;

      insert into public.legacy_revoked_object_cleanups (
        bucket,
        revoked_name,
        original_name,
        media_asset_id,
        takedown_event_id,
        status,
        eligible_at
      ) values (
        rec.bucket_id,
        rec.revoked_name,
        rec.original_name,
        removed_asset_id,
        linked_event_id,
        'pending',
        coalesce(
          linked_deadline,
          rec.object_created_at + make_interval(days => appeal_days)
        )
      )
      returning * into cleanup;
      did_insert := true;
    end if;

    cleanup_id := cleanup.id;
    bucket_id := cleanup.bucket;
    revoked_name := cleanup.revoked_name;
    original_name := cleanup.original_name;
    media_asset_id := cleanup.media_asset_id;
    takedown_event_id := cleanup.takedown_event_id;
    skip_reason := null;
    inserted := did_insert;
    return next;
  end loop;
end;
$$;

revoke all on function public.discover_legacy_revoked_object_cleanups(integer) from public;
revoke all on function public.discover_legacy_revoked_object_cleanups(integer) from anon, authenticated;
grant execute on function public.discover_legacy_revoked_object_cleanups(integer) to service_role;

comment on function public.discover_legacy_revoked_object_cleanups(integer) is
  'Service-role only. Discovers HERO-15 `.revoked-*` metadata and inserts durable cleanup rows BEFORE any metadata edit. Skips live (non-removed) originals. Terminal removed assets get a legacy_takedown event; purge waits for eligible_at.';

-- Compat listing used by ops / tests: pending cleanups that are eligible now.
create or replace function public.list_legacy_revoked_metadata_for_reconcile(
  p_limit integer default 100
)
returns table (
  cleanup_id uuid,
  bucket_id text,
  revoked_name text,
  original_name text,
  media_asset_id uuid,
  takedown_event_id uuid,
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
begin
  if not public.is_service_or_postgres() then
    raise exception 'legacy revoked reconcile listing requires service role';
  end if;

  -- Ensure discovery has run so retries have durable rows. Discovery never
  -- records live originals (or ones whose original metadata row still exists),
  -- so report those skips here too, so callers can see they were left alone.
  return query
  select
    d.cleanup_id,
    d.bucket_id,
    d.revoked_name,
    d.original_name,
    d.media_asset_id,
    d.takedown_event_id,
    null::timestamptz as object_created_at,
    d.skip_reason
  from public.discover_legacy_revoked_object_cleanups(lim) d
  where d.cleanup_id is null
    and d.skip_reason is not null;

  return query
  select
    c.id as cleanup_id,
    c.bucket as bucket_id,
    c.revoked_name,
    c.original_name,
    c.media_asset_id,
    c.takedown_event_id,
    c.created_at as object_created_at,
    case
      when public.media_storage_path_is_live(c.bucket, c.original_name)
        then 'live_media_assets_references_original'
      when c.eligible_at > now()
        then 'retention_window_not_elapsed'
      else null
    end::text as skip_reason
  from public.legacy_revoked_object_cleanups c
  where c.status = 'pending'
  order by c.eligible_at asc
  limit lim;
end;
$$;

revoke all on function public.list_legacy_revoked_metadata_for_reconcile(integer) from public;
revoke all on function public.list_legacy_revoked_metadata_for_reconcile(integer) from anon, authenticated;
grant execute on function public.list_legacy_revoked_metadata_for_reconcile(integer) to service_role;

comment on function public.list_legacy_revoked_metadata_for_reconcile(integer) is
  'Service-role only. Lists pending legacy_revoked_object_cleanups (after discovery insert). skip_reason set for live originals or unexpired retention. Processing works from cleanup rows even after `.revoked-*` rename is gone.';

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

  -- Refuse if a live (non-removed) asset still references the original key.
  if public.media_storage_path_is_live(p_bucket, p_original_name) then
    raise exception 'refusing to realign: live media_assets references original path';
  end if;

  -- Already realigned: treat as success (retry after partial progress).
  if exists (
    select 1
    from storage.objects o
    where o.bucket_id = p_bucket
      and o.name = p_original_name
  ) and not exists (
    select 1
    from storage.objects o
    where o.bucket_id = p_bucket
      and o.name = p_revoked_name
  ) then
    return true;
  end if;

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
revoke all on function public.realign_legacy_revoked_storage_metadata(text, text, text) from anon, authenticated;
grant execute on function public.realign_legacy_revoked_storage_metadata(text, text, text) to service_role;

comment on function public.realign_legacy_revoked_storage_metadata(text, text, text) is
  'Service-role only. Permitted SQL metadata edit: renames `.revoked-*` storage.objects.name back to the original key so Storage API remove deletes backend bytes. Refuses live (non-removed) assets. Idempotent when already realigned.';

create or replace function public.complete_legacy_revoked_object_cleanup(
  p_cleanup_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  updated integer := 0;
  cleanup public.legacy_revoked_object_cleanups%rowtype;
  purge_token uuid;
begin
  if not public.is_service_or_postgres() then
    raise exception 'legacy cleanup completion requires service role';
  end if;

  update public.legacy_revoked_object_cleanups c
  set
    status = 'done',
    completed_at = coalesce(c.completed_at, now()),
    last_error = null
  where c.id = p_cleanup_id
    and c.status = 'pending'
  returning * into cleanup;

  get diagnostics updated = row_count;
  if updated = 0 then
    return false;
  end if;

  if cleanup.takedown_event_id is not null
     and exists (
       select 1
       from public.media_takedown_events e
       where e.id = cleanup.takedown_event_id
         and e.reinstated_at is null
         and e.purged_at is null
     ) then
    purge_token := public.claim_media_storage_op(
      cleanup.takedown_event_id,
      'purge',
      120
    );
    if not public.complete_revoked_media_purge(
      cleanup.takedown_event_id,
      purge_token
    ) then
      raise exception 'failed to complete linked legacy_takedown purge';
    end if;
  end if;

  return true;
end;
$$;

revoke all on function public.complete_legacy_revoked_object_cleanup(uuid) from public;
revoke all on function public.complete_legacy_revoked_object_cleanup(uuid) from anon, authenticated;
grant execute on function public.complete_legacy_revoked_object_cleanup(uuid) to service_role;

create or replace function public.mark_legacy_revoked_object_cleanup_failure(
  p_cleanup_id uuid,
  p_error text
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
    raise exception 'legacy cleanup failure mark requires service role';
  end if;

  update public.legacy_revoked_object_cleanups c
  set
    attempts = c.attempts + 1,
    last_error = left(btrim(coalesce(p_error, 'unknown')), 2000)
  where c.id = p_cleanup_id
    and c.status = 'pending';

  get diagnostics updated = row_count;
  return updated > 0;
end;
$$;

revoke all on function public.mark_legacy_revoked_object_cleanup_failure(uuid, text) from public;
revoke all on function public.mark_legacy_revoked_object_cleanup_failure(uuid, text) from anon, authenticated;
grant execute on function public.mark_legacy_revoked_object_cleanup_failure(uuid, text) to service_role;

-- TEST FIXTURE ONLY — not a product path. Refuses live media_assets keys and
-- objects older than one hour so a leaked call cannot rename production bytes.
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
  age_days integer := greatest(coalesce(p_age_days, 40), 0);
  obj_created timestamptz;
begin
  if not public.is_service_or_postgres() then
    raise exception 'legacy revoked fixture seed requires service role';
  end if;

  -- Test fixture: refuse to SQL-rename any path still referenced by live media.
  if public.media_storage_path_is_live(p_bucket, p_original_name) then
    raise exception 'refusing fixture seed: live media_assets references path';
  end if;

  select o.created_at into obj_created
  from storage.objects o
  where o.bucket_id = p_bucket
    and o.name = p_original_name;

  if not found then
    raise exception 'storage object not found for legacy fixture seed';
  end if;

  -- Fixtures are always fresh uploads; refuse aging/renaming older objects.
  if obj_created < now() - interval '1 hour' then
    raise exception 'refusing fixture seed: original object is older than one hour';
  end if;

  new_name := p_original_name || '.revoked-' || gen_random_uuid()::text;

  update storage.objects o
  set
    name = new_name,
    created_at = now() - make_interval(days => age_days),
    updated_at = now() - make_interval(days => age_days)
  where o.bucket_id = p_bucket
    and o.name = p_original_name;

  if not found then
    raise exception 'storage object not found for legacy fixture seed';
  end if;

  return new_name;
end;
$$;

revoke all on function public.seed_legacy_revoked_metadata_fixture(text, text, integer) from public;
revoke all on function public.seed_legacy_revoked_metadata_fixture(text, text, integer) from anon, authenticated;
grant execute on function public.seed_legacy_revoked_metadata_fixture(text, text, integer) to service_role;

comment on function public.seed_legacy_revoked_metadata_fixture(text, text, integer) is
  'TEST FIXTURE ONLY (service_role). Applies the old HERO-15 SQL metadata rename (bytes stay under original) and ages created_at/updated_at for reconcile testing. Refuses live media_assets paths and objects older than one hour. Not used by product paths.';

-- ---------------------------------------------------------------------------
-- Storage INSERT/UPDATE: owners cannot plant bytes at removed asset keys
-- ---------------------------------------------------------------------------

drop policy if exists media_private_photographer_write on storage.objects;
create policy media_private_photographer_write
  on storage.objects for insert
  with check (
    bucket_id = 'media-private'
    and auth.uid()::text = (storage.foldername(name))[1]
    and public.has_role('photographer')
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
  );

drop policy if exists media_private_photographer_update on storage.objects;
create policy media_private_photographer_update
  on storage.objects for update
  using (
    bucket_id = 'media-private'
    and auth.uid()::text = (storage.foldername(name))[1]
    and not exists (
      select 1
      from public.media_assets m
      where m.storage_bucket = 'media-private'
        and m.storage_path = name
        and m.status = 'ready'
    )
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
  )
  with check (
    bucket_id = 'media-private'
    and auth.uid()::text = (storage.foldername(name))[1]
    and not exists (
      select 1
      from public.media_assets m
      where m.storage_bucket = 'media-private'
        and m.storage_path = name
        and m.status = 'ready'
    )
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
  );

drop policy if exists media_public_trusted_write on storage.objects;
create policy media_public_trusted_write
  on storage.objects for insert
  with check (
    bucket_id = 'media-public'
    and public.is_moderator()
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
  );

drop policy if exists media_public_trusted_update on storage.objects;
create policy media_public_trusted_update
  on storage.objects for update
  using (
    bucket_id = 'media-public'
    and public.is_moderator()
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
  )
  with check (
    bucket_id = 'media-public'
    and public.is_moderator()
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
  );

comment on policy media_private_photographer_write on storage.objects is
  'HERO-19: photographer insert into own media-private folder; denied when media_assets at that key is removed.';

comment on policy media_private_photographer_update on storage.objects is
  'HERO-19: photographer update of own media-private objects before ready; denied when media_assets at that key is removed.';

comment on policy media_public_trusted_write on storage.objects is
  'HERO-19: moderator insert into media-public; denied when media_assets at that key is removed.';

comment on policy media_public_trusted_update on storage.objects is
  'HERO-19: moderator update of media-public; denied when media_assets at that key is removed.';
