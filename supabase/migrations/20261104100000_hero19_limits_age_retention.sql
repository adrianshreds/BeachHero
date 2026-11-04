-- HERO-19 Part B1: abuse rate limits, pilot 18+ gate, search retention.
-- Provisional policy defaults — see docs/ABUSE_LIMITS_AND_RETENTION.md.
-- Forward-only: do not edit earlier migrations.

-- ---------------------------------------------------------------------------
-- Configurable limit helpers (immutable; one place to change defaults)
-- ---------------------------------------------------------------------------

create or replace function public.media_upload_reservation_limit_per_hour()
returns integer
language sql
immutable
as $$
  select 200;
$$;

create or replace function public.moderation_report_limit_per_day()
returns integer
language sql
immutable
as $$
  select 10;
$$;

create or replace function public.footage_search_request_limit_per_day()
returns integer
language sql
immutable
as $$
  select 20;
$$;

create or replace function public.footage_search_retention_days()
returns integer
language sql
immutable
as $$
  select 90;
$$;

comment on function public.media_upload_reservation_limit_per_hour() is
  'PROVISIONAL: max media_assets insert reservations per photographer per rolling hour.';
comment on function public.moderation_report_limit_per_day() is
  'PROVISIONAL: max moderation_reports per user per rolling 24 hours.';
comment on function public.footage_search_request_limit_per_day() is
  'PROVISIONAL: max footage_search_requests per surfer per rolling 24 hours.';
comment on function public.footage_search_retention_days() is
  'PROVISIONAL: age after which search detail must be tombstoned.';

-- Claim rate limits (20/day) belong to HERO-17 and are intentionally not implemented here.

-- ---------------------------------------------------------------------------
-- Pilot 18+ confirmation on profiles
-- ---------------------------------------------------------------------------

alter table public.profiles
  add column if not exists adult_confirmed_at timestamptz;

comment on column public.profiles.adult_confirmed_at is
  'PROVISIONAL pilot gate: set only via service-role confirm_pilot_adult from the onboarding server path. Null means not confirmed.';

create or replace function public.profiles_adult_confirmed_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  confirming boolean :=
    coalesce(nullif(current_setting('beachhero.confirming_adult', true), ''), '') = '1';
begin
  if tg_op = 'UPDATE'
     and new.adult_confirmed_at is distinct from old.adult_confirmed_at then
    if public.is_service_or_postgres() or confirming then
      -- Trusted / onboarding RPC path only. Reject future timestamps from clients.
      if confirming
         and new.adult_confirmed_at is not null
         and new.adult_confirmed_at > now() + interval '1 minute' then
        raise exception 'BH_ADULT_REQUIRED:invalid_adult_confirmed_at'
          using errcode = 'P0001';
      end if;
      return new;
    end if;
    raise exception 'BH_ADULT_REQUIRED:adult_confirmed_at is not client-editable'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_adult_confirmed_guard on public.profiles;
create trigger profiles_adult_confirmed_guard
  before update of adult_confirmed_at on public.profiles
  for each row execute function public.profiles_adult_confirmed_guard();

-- Server-only onboarding RPC: user id is verified by the app server, not the client.
drop function if exists public.confirm_pilot_adult();
drop function if exists public.confirm_pilot_adult(boolean);

create or replace function public.confirm_pilot_adult(p_user_id uuid, p_confirm boolean)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  confirmed timestamptz;
begin
  if p_user_id is null then
    raise exception 'BH_ADULT_REQUIRED:authentication required'
      using errcode = 'P0001';
  end if;

  if p_confirm is not true then
    raise exception 'BH_ADULT_REQUIRED:explicit_confirmation_required'
      using errcode = 'P0001';
  end if;

  perform set_config('beachhero.confirming_adult', '1', true);

  update public.profiles
  set adult_confirmed_at = coalesce(adult_confirmed_at, now()),
      updated_at = now()
  where id = p_user_id
  returning adult_confirmed_at into confirmed;

  if confirmed is null then
    raise exception 'BH_ADULT_REQUIRED:profile not found'
      using errcode = 'P0001';
  end if;

  return confirmed;
end;
$$;

revoke all on function public.confirm_pilot_adult(uuid, boolean) from public;
revoke execute on function public.confirm_pilot_adult(uuid, boolean) from public, anon, authenticated;
grant execute on function public.confirm_pilot_adult(uuid, boolean) to service_role;

comment on function public.confirm_pilot_adult(uuid, boolean) is
  'Server-only onboarding path: requires p_confirm=true, then sets profiles.adult_confirmed_at = now() (idempotent) for p_user_id. Callable by service_role only; not client-updatable otherwise.';

create or replace function public.require_pilot_adult(p_user_id uuid default auth.uid())
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  confirmed timestamptz;
begin
  if public.is_service_or_postgres() then
    return;
  end if;
  if p_user_id is null then
    raise exception 'BH_ADULT_REQUIRED:authentication required'
      using errcode = 'P0001';
  end if;
  select adult_confirmed_at into confirmed
  from public.profiles
  where id = p_user_id;
  if confirmed is null then
    raise exception 'BH_ADULT_REQUIRED:pilot_18_plus'
      using errcode = 'P0001';
  end if;
end;
$$;

revoke all on function public.require_pilot_adult(uuid) from public;
-- Internal / trigger use; authenticated may call for self-checks but content paths enforce via triggers.
revoke execute on function public.require_pilot_adult(uuid) from anon, authenticated;
-- Internal helper: called only from SECURITY DEFINER guards/RPCs. Clients must
-- not probe another user's adult-confirmation status.
grant execute on function public.require_pilot_adult(uuid) to service_role;

comment on function public.require_pilot_adult(uuid) is
  'Raises BH_ADULT_REQUIRED:pilot_18_plus unless the user has adult_confirmed_at (service_role exempt).';

-- ---------------------------------------------------------------------------
-- Append-only rate-limit accounting (independent of deletable resource rows)
-- ---------------------------------------------------------------------------

create table if not exists public.rate_limit_events (
  id bigint generated always as identity primary key,
  actor_id uuid not null references public.profiles (id) on delete cascade,
  category text not null,
  created_at timestamptz not null default now(),
  constraint rate_limit_events_category_check check (
    category in (
      'media_upload_reservations',
      'moderation_reports',
      'footage_search_requests'
    )
  )
);

create index if not exists rate_limit_events_actor_category_created_idx
  on public.rate_limit_events (actor_id, category, created_at desc);

comment on table public.rate_limit_events is
  'Append-only abuse-limit accounting. Written only by security-definer triggers; not client-writable. Service may prune old rows.';

alter table public.rate_limit_events enable row level security;
alter table public.rate_limit_events force row level security;

revoke all on table public.rate_limit_events from public, anon, authenticated;
grant select, insert, delete on table public.rate_limit_events to service_role;

do $$
declare
  seq regclass := pg_get_serial_sequence('public.rate_limit_events', 'id');
begin
  if seq is not null then
    execute format('grant usage, select on sequence %s to service_role', seq);
  end if;
end;
$$;

create or replace function public.raise_rate_limit(p_code text)
returns void
language plpgsql
immutable
as $$
begin
  raise exception 'BH_RATE_LIMIT:%', p_code
    using errcode = 'P0001';
end;
$$;

create or replace function public.enforce_and_record_rate_limit(
  p_actor_id uuid,
  p_category text,
  p_limit integer,
  p_window interval
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  cnt integer;
begin
  if p_actor_id is null then
    raise exception 'BH_RATE_LIMIT:actor required'
      using errcode = 'P0001';
  end if;

  -- Serialize count-then-insert per (actor, category) within the transaction.
  perform pg_advisory_xact_lock(
    hashtextextended(p_category || p_actor_id::text, 0)
  );

  select count(*)::integer into cnt
  from public.rate_limit_events e
  where e.actor_id = p_actor_id
    and e.category = p_category
    and e.created_at > now() - p_window;

  if cnt >= p_limit then
    perform public.raise_rate_limit(p_category);
  end if;

  insert into public.rate_limit_events (actor_id, category, created_at)
  values (p_actor_id, p_category, now());
end;
$$;

revoke all on function public.enforce_and_record_rate_limit(uuid, text, integer, interval)
  from public, anon, authenticated;
grant execute on function public.enforce_and_record_rate_limit(uuid, text, integer, interval)
  to service_role;

comment on function public.enforce_and_record_rate_limit(uuid, text, integer, interval) is
  'Transaction-scoped advisory lock, count rate_limit_events, reject at limit, append event. Trigger-only for clients.';

-- Force server-assigned created_at on untrusted inserts; block client updates.
create or replace function public.force_server_created_at()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.is_service_or_postgres() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.created_at := now();
    return new;
  end if;

  if tg_op = 'UPDATE'
     and new.created_at is distinct from old.created_at then
    raise exception 'BH_RATE_LIMIT:created_at is not client-editable'
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

drop trigger if exists media_assets_force_created_at on public.media_assets;
create trigger media_assets_force_created_at
  before insert or update of created_at on public.media_assets
  for each row execute function public.force_server_created_at();

drop trigger if exists moderation_reports_force_created_at on public.moderation_reports;
create trigger moderation_reports_force_created_at
  before insert or update of created_at on public.moderation_reports
  for each row execute function public.force_server_created_at();

drop trigger if exists footage_search_requests_force_created_at on public.footage_search_requests;
create trigger footage_search_requests_force_created_at
  before insert or update of created_at on public.footage_search_requests
  for each row execute function public.force_server_created_at();

create or replace function public.media_assets_abuse_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op <> 'INSERT' then
    return new;
  end if;
  if public.is_service_or_postgres() then
    return new;
  end if;

  perform public.require_pilot_adult(auth.uid());

  if new.photographer_id is distinct from auth.uid()
     and not public.is_moderator() then
    raise exception 'photographer_id must match authenticated user';
  end if;

  perform public.enforce_and_record_rate_limit(
    new.photographer_id,
    'media_upload_reservations',
    public.media_upload_reservation_limit_per_hour(),
    interval '1 hour'
  );

  return new;
end;
$$;

drop trigger if exists media_assets_abuse_guard on public.media_assets;
create trigger media_assets_abuse_guard
  before insert on public.media_assets
  for each row execute function public.media_assets_abuse_guard();

create or replace function public.moderation_reports_abuse_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op <> 'INSERT' then
    return new;
  end if;
  if public.is_service_or_postgres() then
    return new;
  end if;

  perform public.require_pilot_adult(auth.uid());

  perform public.enforce_and_record_rate_limit(
    new.reporter_id,
    'moderation_reports',
    public.moderation_report_limit_per_day(),
    interval '24 hours'
  );

  return new;
end;
$$;

drop trigger if exists moderation_reports_abuse_guard on public.moderation_reports;
create trigger moderation_reports_abuse_guard
  before insert on public.moderation_reports
  for each row execute function public.moderation_reports_abuse_guard();

create or replace function public.footage_search_requests_abuse_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op <> 'INSERT' then
    return new;
  end if;
  if public.is_service_or_postgres() then
    return new;
  end if;

  perform public.require_pilot_adult(auth.uid());

  perform public.enforce_and_record_rate_limit(
    new.surfer_id,
    'footage_search_requests',
    public.footage_search_request_limit_per_day(),
    interval '24 hours'
  );

  return new;
end;
$$;

drop trigger if exists footage_search_requests_abuse_guard on public.footage_search_requests;
create trigger footage_search_requests_abuse_guard
  before insert on public.footage_search_requests
  for each row execute function public.footage_search_requests_abuse_guard();

-- Keep submit_media_report adult/limit enforcement via the insert trigger above.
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
  perform public.require_pilot_adult(auth.uid());
  if reason_clean = '' then
    raise exception 'report reason is required';
  end if;

  select exists (
    select 1 from public.media_assets m where m.id = p_media_id
  ) into media_exists;
  if not media_exists then
    raise exception 'media not found';
  end if;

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

-- ---------------------------------------------------------------------------
-- Search retention / tombstones (no resurrection)
-- ---------------------------------------------------------------------------

alter table public.footage_search_requests
  add column if not exists tombstoned_at timestamptz;

comment on column public.footage_search_requests.tombstoned_at is
  'When set, beach/date/time/consent detail is stripped; row is an id-only tombstone (no rematch).';

-- Allow null detail columns for tombstones while keeping live-row integrity.
alter table public.footage_search_requests
  alter column beach_id drop not null;
alter table public.footage_search_requests
  alter column local_surf_date drop not null;
alter table public.footage_search_requests
  alter column approx_start_at drop not null;
alter table public.footage_search_requests
  alter column approx_end_at drop not null;
alter table public.footage_search_requests
  alter column consent_at drop not null;

-- Drop pre-HERO-19 detail constraints before backfill can null cancelled rows.
-- Re-add the tombstone-aware versions only after existing cancelled searches are
-- redacted; otherwise hosted DBs with legacy cancelled rows fail validation.
alter table public.footage_search_requests
  drop constraint if exists footage_search_time_order;
alter table public.footage_search_requests
  drop constraint if exists footage_search_live_consent;
alter table public.footage_search_requests
  drop constraint if exists footage_search_cancelled_tombstoned;

-- Withdrawn candidates may drop session linkage; keep ids/status/timestamps only.
alter table public.footage_candidates
  drop constraint if exists footage_candidates_context;

alter table public.footage_candidates
  add constraint footage_candidates_context check (
    search_request_id is not null
    or surf_session_id is not null
    or authorization_status = 'withdrawn'
  );

create or replace function public.tombstone_footage_search_request(p_search_request_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  updated boolean := false;
begin
  if p_search_request_id is null then
    return false;
  end if;

  perform set_config('beachhero.tombstoning_search', '1', true);
  perform set_config('beachhero.clearing_discovery_link', '1', true);
  perform set_config('beachhero.withdrawing_candidate', '1', true);

  -- Withdraw any remaining non-terminal candidates first.
  perform public.withdraw_footage_candidates_for_search(p_search_request_id);

  update public.footage_search_requests
  set beach_id = null,
      local_surf_date = null,
      approx_start_at = null,
      approx_end_at = null,
      consent_at = null,
      referral_token_id = null,
      surf_drop_id = null,
      surf_session_id = null,
      status = case
        when status = 'cancelled' then status
        else 'cancelled'
      end,
      tombstoned_at = coalesce(tombstoned_at, now()),
      updated_at = now()
  where id = p_search_request_id
    and (
      tombstoned_at is null
      or beach_id is not null
      or local_surf_date is not null
      or approx_start_at is not null
      or approx_end_at is not null
      or consent_at is not null
      or referral_token_id is not null
      or surf_drop_id is not null
      or surf_session_id is not null
    );

  updated := found;

  -- Terminal withdrawn candidates: keep ids/status/timestamps only.
  update public.footage_candidates
  set match_basis = 'redacted',
      surf_session_id = null,
      updated_at = now()
  where search_request_id = p_search_request_id
    and authorization_status = 'withdrawn'
    and (
      match_basis is distinct from 'redacted'
      or surf_session_id is not null
    );

  return updated;
end;
$$;

revoke all on function public.tombstone_footage_search_request(uuid) from public;
grant execute on function public.tombstone_footage_search_request(uuid) to service_role;

comment on function public.tombstone_footage_search_request(uuid) is
  'Idempotent: strip beach/date/time/consent from a search and redact withdrawn candidate extras. No resurrection.';

create or replace function public.redact_withdrawn_footage_candidate(p_candidate_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_candidate_id is null then
    return false;
  end if;

  perform set_config('beachhero.withdrawing_candidate', '1', true);

  update public.footage_candidates
  set match_basis = 'redacted',
      surf_session_id = null,
      updated_at = now()
  where id = p_candidate_id
    and authorization_status = 'withdrawn'
    and (
      match_basis is distinct from 'redacted'
      or surf_session_id is not null
    );

  return found;
end;
$$;

revoke all on function public.redact_withdrawn_footage_candidate(uuid) from public;
grant execute on function public.redact_withdrawn_footage_candidate(uuid) to service_role;

-- Upgrade helper: tombstone every legacy cancelled search the same way the
-- cancel path does (withdraw + redact candidates). Safe to re-run.
create or replace function public.backfill_cancelled_footage_search_tombstones()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  sid uuid;
  n integer := 0;
begin
  for sid in
    select r.id
    from public.footage_search_requests r
    where r.status = 'cancelled'
      and (
        r.tombstoned_at is null
        or r.beach_id is not null
        or r.local_surf_date is not null
        or r.approx_start_at is not null
        or r.approx_end_at is not null
        or r.consent_at is not null
        or r.referral_token_id is not null
        or r.surf_drop_id is not null
        or r.surf_session_id is not null
      )
  loop
    if public.tombstone_footage_search_request(sid) then
      n := n + 1;
    end if;
  end loop;
  return n;
end;
$$;

revoke all on function public.backfill_cancelled_footage_search_tombstones() from public;
grant execute on function public.backfill_cancelled_footage_search_tombstones() to service_role;

comment on function public.backfill_cancelled_footage_search_tombstones() is
  'Idempotent upgrade helper: tombstone/redact existing cancelled footage_search_requests before enforcing cancelled⇒tombstoned.';

-- Backfill before constraints/triggers so populated hosted DBs can upgrade.
select public.backfill_cancelled_footage_search_tombstones();

alter table public.footage_search_requests
  add constraint footage_search_time_order check (
    (
      approx_start_at is null
      and approx_end_at is null
      and beach_id is null
      and local_surf_date is null
      and tombstoned_at is not null
    )
    or (
      approx_start_at is not null
      and approx_end_at is not null
      and beach_id is not null
      and local_surf_date is not null
      and approx_end_at > approx_start_at
      and tombstoned_at is null
    )
  );

alter table public.footage_search_requests
  add constraint footage_search_live_consent check (
    tombstoned_at is not null or consent_at is not null
  );

alter table public.footage_search_requests
  add constraint footage_search_cancelled_tombstoned check (
    status is distinct from 'cancelled'
    or (
      tombstoned_at is not null
      and beach_id is null
      and local_surf_date is null
      and approx_start_at is null
      and approx_end_at is null
      and consent_at is null
      and referral_token_id is null
      and surf_drop_id is null
      and surf_session_id is null
    )
  );

drop index if exists public.footage_search_matchable_idx;
create index footage_search_matchable_idx
  on public.footage_search_requests (beach_id, status, consent_at)
  where purpose = 'media_discovery'
    and source = 'self_reported'
    and tombstoned_at is null
    and beach_id is not null;

-- Enforce cancelled ⇒ tombstoned+redacted on every insert/update, and reject
-- non-service resurrection of an existing tombstone.
create or replace function public.footage_search_tombstone_invariant()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Non-service clients may never restore a tombstone. Do not exempt the
  -- tombstoning GUC: it is transaction-local and would otherwise linger after
  -- a cancel in the same session, allowing a later "restore" UPDATE.
  if tg_op = 'UPDATE'
     and old.tombstoned_at is not null
     and not public.is_service_or_postgres() then
    if new.tombstoned_at is null
       or new.beach_id is not null
       or new.local_surf_date is not null
       or new.approx_start_at is not null
       or new.approx_end_at is not null
       or new.consent_at is not null
       or new.referral_token_id is not null
       or new.surf_drop_id is not null
       or new.surf_session_id is not null
       or new.status is distinct from 'cancelled' then
      raise exception 'BH_RETENTION:tombstone is irreversible'
        using errcode = 'P0001';
    end if;
  end if;

  if new.status = 'cancelled' then
    new.beach_id := null;
    new.local_surf_date := null;
    new.approx_start_at := null;
    new.approx_end_at := null;
    new.consent_at := null;
    new.referral_token_id := null;
    new.surf_drop_id := null;
    new.surf_session_id := null;
    new.tombstoned_at := coalesce(new.tombstoned_at, now());
  end if;

  return new;
end;
$$;

drop trigger if exists footage_search_tombstone_invariant on public.footage_search_requests;
create trigger footage_search_tombstone_invariant
  before insert or update on public.footage_search_requests
  for each row execute function public.footage_search_tombstone_invariant();

create or replace function public.footage_search_immediate_tombstone()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Cancel immediately strips beach/date/time so candidates cannot be re-authorized
  -- from stale detail. Existing matching reconcile also withdraws candidates.
  -- Fires on INSERT and UPDATE so cancelled inserts cannot skip redaction.
  if new.status = 'cancelled' then
    perform public.tombstone_footage_search_request(new.id);
  end if;
  return null;
end;
$$;

drop trigger if exists footage_search_cancel_tombstone on public.footage_search_requests;
create trigger footage_search_cancel_tombstone
  after insert or update of status on public.footage_search_requests
  for each row
  when (new.status = 'cancelled')
  execute function public.footage_search_immediate_tombstone();

-- Owner insert may create a cancelled tombstone (after BEFORE redaction) or a live search.
drop policy if exists footage_search_owner_insert on public.footage_search_requests;
create policy footage_search_owner_insert
  on public.footage_search_requests for insert
  with check (
    surfer_id = auth.uid()
    and public.has_role('surfer')
    and purpose = 'media_discovery'
    and (
      (
        status is distinct from 'cancelled'
        and consent_at is not null
        and tombstoned_at is null
      )
      or (
        status = 'cancelled'
        and tombstoned_at is not null
        and beach_id is null
        and local_surf_date is null
        and approx_start_at is null
        and approx_end_at is null
        and consent_at is null
      )
    )
  );

create or replace function public.footage_candidates_withdraw_redact()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.authorization_status = 'withdrawn'
     and old.authorization_status is distinct from 'withdrawn' then
    new.match_basis := 'redacted';
    new.surf_session_id := null;
  end if;
  return new;
end;
$$;

drop trigger if exists footage_candidates_withdraw_redact on public.footage_candidates;
create trigger footage_candidates_withdraw_redact
  before update of authorization_status on public.footage_candidates
  for each row execute function public.footage_candidates_withdraw_redact();

-- Allow trusted withdraw/tombstone paths to clear surf_session_id under end-user JWTs.
create or replace function public.footage_candidates_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  media_photographer uuid;
  search_owner uuid;
  authorizing boolean :=
    coalesce(nullif(current_setting('beachhero.authorizing_candidate', true), ''), '') = '1';
  withdrawing boolean :=
    coalesce(nullif(current_setting('beachhero.withdrawing_candidate', true), ''), '') = '1';
  tombstoning boolean :=
    coalesce(nullif(current_setting('beachhero.tombstoning_search', true), ''), '') = '1';
begin
  select photographer_id into media_photographer
  from public.media_assets where id = new.media_asset_id;

  if media_photographer is null then
    raise exception 'footage candidate media_asset_id is invalid';
  end if;

  if new.search_request_id is not null then
    select surfer_id into search_owner
    from public.footage_search_requests where id = new.search_request_id;
    if search_owner is null or search_owner is distinct from new.surfer_id then
      raise exception 'footage candidate search_request must belong to the same surfer';
    end if;
  end if;

  if tg_op = 'INSERT' then
    if not public.is_trusted_reviewer() then
      raise exception 'only trusted matching jobs or moderators may create footage candidates';
    end if;
    return new;
  end if;

  if new.surfer_id is distinct from old.surfer_id
     or new.media_asset_id is distinct from old.media_asset_id
     or new.search_request_id is distinct from old.search_request_id
     or (
       new.surf_session_id is distinct from old.surf_session_id
       and not (
         (withdrawing or tombstoning)
         and new.surf_session_id is null
       )
     ) then
    if not public.is_trusted_reviewer() then
      raise exception 'cannot rebind footage candidate ownership or media';
    end if;
  end if;

  if new.authorization_status is distinct from old.authorization_status then
    if old.authorization_status = 'withdrawn'
       and not public.is_trusted_reviewer() then
      raise exception 'withdrawn candidates cannot be reauthorized';
    end if;

    if not (
      public.is_trusted_reviewer()
      or authorizing
      or withdrawing
      or media_photographer = auth.uid()
    ) then
      raise exception 'only the media photographer or a trusted reviewer may change candidate authorization';
    end if;

    if withdrawing
       and new.authorization_status is distinct from 'withdrawn'
       and not public.is_trusted_reviewer()
       and not authorizing
       and media_photographer is distinct from auth.uid() then
      raise exception 'trusted withdrawal may only set authorization_status to withdrawn';
    end if;

    if new.authorization_status = 'visible_to_surfer'
       and old.authorization_status = 'pending_auth'
       and not public.is_trusted_reviewer() then
      if not public.footage_candidate_share_allowed(
        new.surfer_id,
        new.search_request_id
      ) then
        raise exception 'cannot authorize candidate without live matching consent';
      end if;
      if new.authorized_at is null then
        new.authorized_at := now();
      end if;
    end if;
  end if;

  return new;
end;
$$;

comment on function public.footage_candidates_guard() is
  'Trusted insert; blocks photographer reauth of withdrawn candidates; consent-gates pending→visible; allows flagged reconcile withdrawals and tombstone session clears.';

-- Allow tombstone clears past the discovery link guard.
create or replace function public.footage_search_surf_session_link_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  sess public.surf_sessions%rowtype;
  linking boolean := coalesce(
    nullif(current_setting('beachhero.linking_discovery', true), ''),
    ''
  ) = '1';
  clearing boolean := coalesce(
    nullif(current_setting('beachhero.clearing_discovery_link', true), ''),
    ''
  ) = '1';
  correcting boolean := coalesce(
    nullif(current_setting('beachhero.correcting_linked_pair', true), ''),
    ''
  ) = '1';
  tombstoning boolean := coalesce(
    nullif(current_setting('beachhero.tombstoning_search', true), ''),
    ''
  ) = '1';
begin
  if tombstoning or public.is_service_or_postgres() then
    return new;
  end if;

  if tg_op = 'UPDATE'
     and new.surf_session_id is not distinct from old.surf_session_id then
    if new.surf_session_id is not null and not correcting then
      select * into sess
      from public.surf_sessions
      where id = new.surf_session_id;

      if not found then
        raise exception 'linked surf session does not exist';
      end if;
      if sess.surfer_id is distinct from new.surfer_id then
        raise exception 'discovery request and surf session must belong to the same surfer';
      end if;
      if sess.beach_id is distinct from new.beach_id
         or sess.local_surf_date is distinct from new.local_surf_date then
        raise exception
          'cannot change discovery beach/date while linked to a SurfHero session; use the linked correction path';
      end if;
    end if;
    return new;
  end if;

  if new.surf_session_id is null then
    if tg_op = 'UPDATE'
       and old.surf_session_id is not null
       and not public.is_trusted_reviewer()
       and not clearing then
      raise exception
        'cannot rebind or clear an existing discovery↔SurfHero session link';
    end if;
    return new;
  end if;

  if not public.is_trusted_reviewer() and not linking then
    raise exception
      'discovery↔SurfHero links must use the validated link RPC';
  end if;

  if tg_op = 'UPDATE'
     and old.surf_session_id is not null
     and new.surf_session_id is distinct from old.surf_session_id
     and not public.is_trusted_reviewer() then
    raise exception
      'cannot rebind or clear an existing discovery↔SurfHero session link';
  end if;

  select * into sess
  from public.surf_sessions
  where id = new.surf_session_id;

  if not found then
    raise exception 'linked surf session does not exist';
  end if;

  if sess.surfer_id is distinct from new.surfer_id then
    raise exception 'discovery request and surf session must belong to the same surfer';
  end if;

  if not correcting then
    if sess.beach_id is distinct from new.beach_id then
      raise exception 'discovery request and surf session must share the same beach';
    end if;
    if sess.local_surf_date is distinct from new.local_surf_date then
      raise exception 'discovery request and surf session must share the same local surf date';
    end if;
  end if;

  if sess.purpose is distinct from 'surf_hours' then
    raise exception 'discovery may only link to a SurfHero hours session';
  end if;

  return new;
end;
$$;

-- Matching must ignore tombstones and never rematch cancelled/stripped rows.
create or replace function public.match_footage_search_request(
  p_search_request_id uuid,
  p_limit integer default 25
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  req public.footage_search_requests%rowtype;
  opt_in boolean := false;
  lim integer := greatest(1, least(coalesce(p_limit, 25), 50));
  inserted_count integer := 0;
  existing_count integer := 0;
  considered_count integer := 0;
begin
  if p_search_request_id is null then
    raise exception 'search request id is required';
  end if;

  if not public.is_service_or_postgres() then
    raise exception 'footage matching requires a trusted service role';
  end if;

  select * into req
  from public.footage_search_requests
  where id = p_search_request_id
  for update;

  if not found then
    raise exception 'footage search request not found';
  end if;

  if req.tombstoned_at is not null
     or req.beach_id is null
     or req.approx_start_at is null
     or req.approx_end_at is null
     or req.purpose is distinct from 'media_discovery'
     or req.source is distinct from 'self_reported'
     or req.consent_at is null
     or req.status not in ('submitted', 'searching') then
    return jsonb_build_object(
      'ok', false,
      'reason', case
        when req.tombstoned_at is not null then 'request_tombstoned'
        else 'request_not_matchable'
      end,
      'search_request_id', p_search_request_id,
      'inserted', 0,
      'already_present', 0,
      'considered', 0
    );
  end if;

  select matching_opt_in into opt_in
  from public.profiles
  where id = req.surfer_id;

  if coalesce(opt_in, false) is not true then
    return jsonb_build_object(
      'ok', false,
      'reason', 'matching_opt_out',
      'search_request_id', p_search_request_id,
      'inserted', 0,
      'already_present', 0,
      'considered', 0
    );
  end if;

  if req.status = 'submitted' then
    update public.footage_search_requests
    set status = 'searching',
        updated_at = now()
    where id = req.id;
  end if;

  select count(*)::integer into considered_count
  from (
    select m.id
    from public.surf_drops d
    join public.media_assets m
      on m.surf_drop_id = d.id
     and m.photographer_id = d.photographer_id
     and m.beach_id = d.beach_id
    where d.beach_id = req.beach_id
      and m.beach_id = req.beach_id
      and d.status = 'ready'
      and d.capture_start_at < req.approx_end_at
      and req.approx_start_at < d.capture_end_at
      and m.status = 'ready'
      and m.moderation_status not in ('rejected', 'removed')
    order by m.created_at asc, m.id asc
    limit lim
  ) eligible;

  select count(*)::integer into existing_count
  from public.footage_candidates c
  where c.surfer_id = req.surfer_id
    and c.media_asset_id in (
      select m.id
      from public.surf_drops d
      join public.media_assets m
        on m.surf_drop_id = d.id
       and m.photographer_id = d.photographer_id
       and m.beach_id = d.beach_id
      where d.beach_id = req.beach_id
        and m.beach_id = req.beach_id
        and d.status = 'ready'
        and d.capture_start_at < req.approx_end_at
        and req.approx_start_at < d.capture_end_at
        and m.status = 'ready'
        and m.moderation_status not in ('rejected', 'removed')
      order by m.created_at asc, m.id asc
      limit lim
    );

  insert into public.footage_candidates (
    surfer_id,
    media_asset_id,
    search_request_id,
    authorization_status,
    match_basis
  )
  select
    req.surfer_id,
    m.id,
    req.id,
    'pending_auth',
    'beach_time_overlap'
  from public.surf_drops d
  join public.media_assets m
    on m.surf_drop_id = d.id
   and m.photographer_id = d.photographer_id
   and m.beach_id = d.beach_id
  where d.beach_id = req.beach_id
    and m.beach_id = req.beach_id
    and d.status = 'ready'
    and d.capture_start_at < req.approx_end_at
    and req.approx_start_at < d.capture_end_at
    and m.status = 'ready'
    and m.moderation_status not in ('rejected', 'removed')
  order by m.created_at asc, m.id asc
  limit lim
  on conflict (surfer_id, media_asset_id) do nothing;

  get diagnostics inserted_count = row_count;

  return jsonb_build_object(
    'ok', true,
    'reason', 'matched',
    'search_request_id', p_search_request_id,
    'inserted', inserted_count,
    'already_present', existing_count,
    'considered', considered_count,
    'limit', lim
  );
end;
$$;

revoke all on function public.match_footage_search_request(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.match_footage_search_request(uuid, integer) to service_role;

create or replace function public.purge_footage_search_retention(
  p_as_of timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  retention_days integer := public.footage_search_retention_days();
  cutoff timestamptz := p_as_of - make_interval(days => retention_days);
  search_count integer := 0;
  candidate_count integer := 0;
  pruned_events integer := 0;
  sid uuid;
begin
  if not public.is_service_or_postgres() then
    raise exception 'footage search retention purge requires service_role'
      using errcode = 'P0001';
  end if;

  for sid in
    select r.id
    from public.footage_search_requests r
    where r.tombstoned_at is null
      and (
        r.status = 'cancelled'
        or r.created_at < cutoff
      )
  loop
    if public.tombstone_footage_search_request(sid) then
      search_count := search_count + 1;
    end if;
  end loop;

  -- Also redact any withdrawn candidates that still hold extra fields.
  update public.footage_candidates c
  set match_basis = 'redacted',
      surf_session_id = null,
      updated_at = p_as_of
  where c.authorization_status = 'withdrawn'
    and (
      c.match_basis is distinct from 'redacted'
      or c.surf_session_id is not null
    );

  get diagnostics candidate_count = row_count;

  -- Prune rate-limit accounting older than the widest client window (+ buffer).
  delete from public.rate_limit_events
  where created_at < p_as_of - interval '48 hours';
  get diagnostics pruned_events = row_count;

  return jsonb_build_object(
    'ok', true,
    'searches_tombstoned', search_count,
    'candidates_redacted', candidate_count,
    'rate_limit_events_pruned', pruned_events,
    'cutoff', cutoff,
    'as_of', p_as_of
  );
end;
$$;

revoke all on function public.purge_footage_search_retention(timestamptz)
  from public, anon, authenticated;
grant execute on function public.purge_footage_search_retention(timestamptz) to service_role;

comment on function public.purge_footage_search_retention(timestamptz) is
  'Service-role idempotent retention job: tombstone aged/cancelled searches, redact withdrawn candidates, prune old rate_limit_events. Hosted schedule is HERO-22.';

-- ---------------------------------------------------------------------------
-- Least privilege for HERO-19 B1 SECURITY DEFINER helpers.
-- Supabase default privileges grant EXECUTE on new public functions to anon
-- and authenticated directly, so "revoke ... from public" alone is not
-- enough. Only submit_media_report is a client RPC; everything else is
-- internal (called from SECURITY DEFINER triggers/RPCs) or service-only.
-- ---------------------------------------------------------------------------
do $$
declare
  fn regprocedure;
begin
  for fn in
    select p.oid::regprocedure
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosecdef
      and p.proname = any (array[
        'backfill_cancelled_footage_search_tombstones',
        'confirm_pilot_adult',
        'enforce_and_record_rate_limit',
        'footage_candidates_guard',
        'footage_candidates_withdraw_redact',
        'footage_search_immediate_tombstone',
        'footage_search_requests_abuse_guard',
        'footage_search_surf_session_link_guard',
        'footage_search_tombstone_invariant',
        'force_server_created_at',
        'media_assets_abuse_guard',
        'moderation_reports_abuse_guard',
        'profiles_adult_confirmed_guard',
        'purge_footage_search_retention',
        'redact_withdrawn_footage_candidate',
        'require_pilot_adult',
        'tombstone_footage_search_request'
      ])
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', fn);
  end loop;
end;
$$;
