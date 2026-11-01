-- BeachHero HERO-5: core schema
-- Auth: use Supabase Auth email OTP (no custom password columns).
-- Sessions: source/purpose separated; media discovery cannot auto-award SurfHero hours.

create extension if not exists btree_gist;

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------

create type public.app_role as enum ('surfer', 'photographer', 'moderator');

create type public.beach_status as enum ('active', 'coming_soon', 'retired');

create type public.evidence_source as enum ('self_reported', 'native_geofence');

create type public.session_purpose as enum ('surf_hours', 'media_discovery');

create type public.surf_session_status as enum (
  'draft',
  'submitted',
  'eligible',
  'needs_review',
  'rejected',
  'corrected'
);

create type public.footage_search_status as enum (
  'submitted',
  'searching',
  'completed',
  'cancelled'
);

create type public.media_visibility as enum ('private', 'public');

create type public.media_type as enum ('photo', 'video');

create type public.media_asset_status as enum (
  'uploading',
  'processing',
  'ready',
  'removed'
);

create type public.moderation_status as enum (
  'pending',
  'approved',
  'rejected',
  'removed'
);

create type public.candidate_authorization as enum (
  'pending_auth',
  'visible_to_surfer',
  'withdrawn'
);

create type public.claim_status as enum (
  'requested',
  'approved',
  'rejected',
  'disputed',
  'resolved'
);

create type public.referral_token_status as enum ('active', 'expired', 'revoked');

create type public.ledger_entry_status as enum ('active', 'reversed');

create type public.report_status as enum (
  'open',
  'in_review',
  'resolved',
  'dismissed'
);

-- ---------------------------------------------------------------------------
-- Profiles & roles (auth.users is source of identity; no password column here)
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  avatar_path text,
  primary_role public.app_role,
  matching_opt_in boolean not null default false,
  password_prompt_dismissed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.user_roles (
  user_id uuid not null references public.profiles (id) on delete cascade,
  role public.app_role not null,
  granted_at timestamptz not null default now(),
  granted_by uuid references public.profiles (id),
  primary key (user_id, role)
);

create index user_roles_role_idx on public.user_roles (role);

-- ---------------------------------------------------------------------------
-- Beaches (public catalog)
-- ---------------------------------------------------------------------------

create table public.beaches (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  region text not null,
  country text not null default 'USA',
  timezone text not null default 'America/Los_Angeles',
  status public.beach_status not null default 'active',
  summary text not null default '',
  highlights text[] not null default '{}',
  is_public boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint beaches_slug_format check (slug ~ '^[a-z0-9-]+$')
);

create index beaches_status_public_idx
  on public.beaches (status)
  where is_public;

-- ---------------------------------------------------------------------------
-- Surf sessions (SurfHero path) — purpose is always surf_hours conceptually
-- ---------------------------------------------------------------------------

create table public.surf_sessions (
  id uuid primary key default gen_random_uuid(),
  surfer_id uuid not null references public.profiles (id) on delete cascade,
  beach_id uuid not null references public.beaches (id),
  source public.evidence_source not null default 'self_reported',
  purpose public.session_purpose not null default 'surf_hours',
  local_surf_date date not null,
  start_at timestamptz not null,
  end_at timestamptz not null,
  duration_minutes integer generated always as (
    greatest(0, (extract(epoch from (end_at - start_at)) / 60)::integer)
  ) stored,
  status public.surf_session_status not null default 'draft',
  surfer_notes text,
  review_notes text,
  reviewed_by uuid references public.profiles (id),
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint surf_sessions_purpose_hours check (purpose = 'surf_hours'),
  constraint surf_sessions_time_order check (end_at > start_at),
  constraint surf_sessions_duration_cap check (
    (extract(epoch from (end_at - start_at)) / 3600.0) <= 18
  )
);

create index surf_sessions_surfer_idx on public.surf_sessions (surfer_id, local_surf_date desc);
create index surf_sessions_beach_month_idx on public.surf_sessions (beach_id, local_surf_date);
create index surf_sessions_status_idx on public.surf_sessions (status);

-- Prevent overlapping active ranking sessions for the same surfer.
alter table public.surf_sessions
  add constraint surf_sessions_no_overlap
  exclude using gist (
    surfer_id with =,
    tstzrange(start_at, end_at, '[)') with &&
  )
  where (status in ('submitted', 'eligible', 'needs_review', 'corrected'));

-- ---------------------------------------------------------------------------
-- Footage discovery requests (NOT SurfHero eligibility)
-- ---------------------------------------------------------------------------

create table public.footage_search_requests (
  id uuid primary key default gen_random_uuid(),
  surfer_id uuid not null references public.profiles (id) on delete cascade,
  beach_id uuid not null references public.beaches (id),
  source public.evidence_source not null default 'self_reported',
  purpose public.session_purpose not null default 'media_discovery',
  local_surf_date date not null,
  approx_start_at timestamptz not null,
  approx_end_at timestamptz not null,
  referral_token_id uuid,
  surf_drop_id uuid,
  consent_at timestamptz not null,
  status public.footage_search_status not null default 'submitted',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint footage_search_purpose check (purpose = 'media_discovery'),
  constraint footage_search_time_order check (approx_end_at > approx_start_at)
);

create index footage_search_surfer_idx
  on public.footage_search_requests (surfer_id, created_at desc);
create index footage_search_beach_date_idx
  on public.footage_search_requests (beach_id, local_surf_date);

-- ---------------------------------------------------------------------------
-- Photographer Surf Drops & media
-- ---------------------------------------------------------------------------

create table public.surf_drops (
  id uuid primary key default gen_random_uuid(),
  photographer_id uuid not null references public.profiles (id) on delete cascade,
  beach_id uuid not null references public.beaches (id),
  title text not null,
  capture_start_at timestamptz not null,
  capture_end_at timestamptz not null,
  capture_local_date date not null,
  default_visibility public.media_visibility not null default 'private',
  status public.media_asset_status not null default 'ready',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint surf_drops_capture_order check (capture_end_at >= capture_start_at)
);

create index surf_drops_photographer_idx on public.surf_drops (photographer_id, created_at desc);
create index surf_drops_beach_capture_idx on public.surf_drops (beach_id, capture_local_date);

alter table public.footage_search_requests
  add constraint footage_search_drop_fk
  foreign key (surf_drop_id) references public.surf_drops (id) on delete set null;

create table public.media_assets (
  id uuid primary key default gen_random_uuid(),
  photographer_id uuid not null references public.profiles (id) on delete cascade,
  beach_id uuid not null references public.beaches (id),
  surf_drop_id uuid references public.surf_drops (id) on delete set null,
  media_type public.media_type not null,
  storage_bucket text not null,
  storage_path text not null,
  visibility public.media_visibility not null default 'private',
  moderation_status public.moderation_status not null default 'pending',
  status public.media_asset_status not null default 'uploading',
  capture_taken_at timestamptz,
  capture_local_date date not null,
  uploaded_at timestamptz not null default now(),
  width_px integer,
  height_px integer,
  duration_seconds numeric,
  checksum_sha256 text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint media_assets_path_unique unique (storage_bucket, storage_path),
  constraint media_assets_bucket_check check (
    storage_bucket in ('media-public', 'media-private')
  )
);

create index media_assets_photographer_idx on public.media_assets (photographer_id);
create index media_assets_public_gallery_idx
  on public.media_assets (beach_id, capture_local_date desc)
  where visibility = 'public'
    and moderation_status = 'approved'
    and status = 'ready';

-- ---------------------------------------------------------------------------
-- Referral tokens (store hash only; raw token never persisted)
-- ---------------------------------------------------------------------------

create table public.referral_tokens (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  photographer_id uuid not null references public.profiles (id) on delete cascade,
  beach_id uuid not null references public.beaches (id),
  surf_drop_id uuid references public.surf_drops (id) on delete set null,
  prefill_local_date date,
  status public.referral_token_status not null default 'active',
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  constraint referral_expires_future check (expires_at > created_at)
);

create index referral_tokens_photographer_idx on public.referral_tokens (photographer_id);

alter table public.footage_search_requests
  add constraint footage_search_referral_fk
  foreign key (referral_token_id) references public.referral_tokens (id) on delete set null;

-- ---------------------------------------------------------------------------
-- Footage candidates (authorized private previews ≠ public hits tracked separately)
-- ---------------------------------------------------------------------------

create table public.footage_candidates (
  id uuid primary key default gen_random_uuid(),
  surfer_id uuid not null references public.profiles (id) on delete cascade,
  media_asset_id uuid not null references public.media_assets (id) on delete cascade,
  search_request_id uuid references public.footage_search_requests (id) on delete set null,
  surf_session_id uuid references public.surf_sessions (id) on delete set null,
  authorization_status public.candidate_authorization not null default 'pending_auth',
  authorized_at timestamptz,
  match_basis text not null default 'beach_time_overlap',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint footage_candidates_unique unique (surfer_id, media_asset_id),
  constraint footage_candidates_context check (
    search_request_id is not null or surf_session_id is not null
  )
);

create index footage_candidates_surfer_visible_idx
  on public.footage_candidates (surfer_id, created_at desc)
  where authorization_status = 'visible_to_surfer';

-- ---------------------------------------------------------------------------
-- Identity claims ("That's me")
-- ---------------------------------------------------------------------------

create table public.identity_claims (
  id uuid primary key default gen_random_uuid(),
  surfer_id uuid not null references public.profiles (id) on delete cascade,
  photographer_id uuid not null references public.profiles (id) on delete cascade,
  media_asset_id uuid not null references public.media_assets (id) on delete cascade,
  candidate_id uuid references public.footage_candidates (id) on delete set null,
  status public.claim_status not null default 'requested',
  surfer_message text,
  photographer_note text,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index identity_claims_one_open_per_media
  on public.identity_claims (surfer_id, media_asset_id)
  where status in ('requested', 'disputed');

create index identity_claims_photographer_idx
  on public.identity_claims (photographer_id, status);

-- ---------------------------------------------------------------------------
-- BeachHero photographer scoring ledger (idempotent unique connection)
-- ---------------------------------------------------------------------------

create table public.beachhero_connection_ledger (
  id uuid primary key default gen_random_uuid(),
  surfer_id uuid not null references public.profiles (id),
  photographer_id uuid not null references public.profiles (id),
  beach_id uuid not null references public.beaches (id),
  capture_local_date date not null,
  claim_id uuid not null references public.identity_claims (id),
  points integer not null default 1 check (points = 1),
  status public.ledger_entry_status not null default 'active',
  created_at timestamptz not null default now(),
  reversed_at timestamptz,
  reversal_reason text
);

create unique index beachhero_ledger_active_unique
  on public.beachhero_connection_ledger (
    surfer_id,
    photographer_id,
    beach_id,
    capture_local_date
  )
  where status = 'active';

-- ---------------------------------------------------------------------------
-- SurfHero monthly standings (derived; updated by trusted server jobs)
-- ---------------------------------------------------------------------------

create table public.surfhero_monthly_standings (
  beach_id uuid not null references public.beaches (id),
  month_start date not null,
  surfer_id uuid not null references public.profiles (id),
  eligible_minutes integer not null default 0 check (eligible_minutes >= 0),
  updated_at timestamptz not null default now(),
  primary key (beach_id, month_start, surfer_id),
  constraint surfhero_month_start_is_first check (
    extract(day from month_start) = 1
  )
);

-- ---------------------------------------------------------------------------
-- Moderation
-- ---------------------------------------------------------------------------

create table public.moderation_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid references public.profiles (id) on delete set null,
  target_table text not null,
  target_id uuid not null,
  reason text not null,
  details text,
  status public.report_status not null default 'open',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.moderation_actions (
  id uuid primary key default gen_random_uuid(),
  moderator_id uuid not null references public.profiles (id),
  action_type text not null,
  target_table text not null,
  target_id uuid not null,
  notes text,
  created_at timestamptz not null default now()
);

create table public.session_audit_events (
  id uuid primary key default gen_random_uuid(),
  surf_session_id uuid not null references public.surf_sessions (id) on delete cascade,
  actor_id uuid references public.profiles (id),
  event_type text not null,
  before_state jsonb,
  after_state jsonb,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

create trigger beaches_updated_at
  before update on public.beaches
  for each row execute function public.set_updated_at();

create trigger surf_sessions_updated_at
  before update on public.surf_sessions
  for each row execute function public.set_updated_at();

create trigger footage_search_updated_at
  before update on public.footage_search_requests
  for each row execute function public.set_updated_at();

create trigger surf_drops_updated_at
  before update on public.surf_drops
  for each row execute function public.set_updated_at();

create trigger media_assets_updated_at
  before update on public.media_assets
  for each row execute function public.set_updated_at();

create trigger footage_candidates_updated_at
  before update on public.footage_candidates
  for each row execute function public.set_updated_at();

create trigger identity_claims_updated_at
  before update on public.identity_claims
  for each row execute function public.set_updated_at();

create trigger moderation_reports_updated_at
  before update on public.moderation_reports
  for each row execute function public.set_updated_at();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'display_name', split_part(new.email, '@', 1))
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.has_role(check_role public.app_role)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.user_roles ur
    where ur.user_id = auth.uid()
      and ur.role = check_role
  );
$$;

create or replace function public.is_moderator()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.has_role('moderator');
$$;

-- Award BeachHero point only on approved claim; idempotent unique index enforces rules.
create or replace function public.award_beachhero_point_on_claim_approval()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_beach_id uuid;
  v_capture_date date;
begin
  if new.status = 'approved'
     and (tg_op = 'INSERT' or old.status is distinct from 'approved') then
    select m.beach_id, m.capture_local_date
      into v_beach_id, v_capture_date
    from public.media_assets m
    where m.id = new.media_asset_id;

    insert into public.beachhero_connection_ledger (
      surfer_id,
      photographer_id,
      beach_id,
      capture_local_date,
      claim_id,
      points,
      status
    )
    values (
      new.surfer_id,
      new.photographer_id,
      v_beach_id,
      v_capture_date,
      new.id,
      1,
      'active'
    )
    on conflict do nothing;
  end if;

  if new.status in ('rejected', 'resolved')
     and old.status = 'approved' then
    update public.beachhero_connection_ledger
    set status = 'reversed',
        reversed_at = now(),
        reversal_reason = 'claim_status_' || new.status::text
    where claim_id = new.id
      and status = 'active';
  end if;

  return new;
end;
$$;

create trigger identity_claims_award_point
  after insert or update of status on public.identity_claims
  for each row execute function public.award_beachhero_point_on_claim_approval();

-- Public gallery view: approved public media only (no private sessions/times).
create or replace view public.media_public_gallery
with (security_invoker = true)
as
select
  m.id,
  m.beach_id,
  b.slug as beach_slug,
  m.photographer_id,
  m.media_type,
  m.storage_bucket,
  m.storage_path,
  m.capture_local_date,
  m.uploaded_at,
  m.width_px,
  m.height_px,
  m.duration_seconds
from public.media_assets m
join public.beaches b on b.id = m.beach_id
where m.visibility = 'public'
  and m.moderation_status = 'approved'
  and m.status = 'ready'
  and m.storage_bucket = 'media-public';

-- Safe public SurfHero ranking view (no session timestamps).
create or replace view public.surfhero_public_rankings
with (security_invoker = true)
as
select
  s.beach_id,
  b.slug as beach_slug,
  s.month_start,
  s.surfer_id,
  p.display_name,
  s.eligible_minutes
from public.surfhero_monthly_standings s
join public.beaches b on b.id = s.beach_id
join public.profiles p on p.id = s.surfer_id
where b.is_public;

-- Safe public BeachHero totals (no private claim details).
create or replace view public.beachhero_public_rankings
with (security_invoker = true)
as
select
  l.photographer_id,
  p.display_name,
  date_trunc('month', l.capture_local_date)::date as month_start,
  count(*)::integer as connection_points
from public.beachhero_connection_ledger l
join public.profiles p on p.id = l.photographer_id
where l.status = 'active'
group by l.photographer_id, p.display_name, date_trunc('month', l.capture_local_date)::date;

comment on table public.surf_sessions is
  'Self-reported or future native surf hours. Never auto-created from footage discovery.';
comment on table public.footage_search_requests is
  'Private media-discovery searches. Not SurfHero-eligible by themselves.';
comment on table public.beachhero_connection_ledger is
  'One active point per surfer×photographer×beach×capture_local_date.';
comment on column public.profiles.password_prompt_dismissed_at is
  'UX only; passwords live in Supabase Auth, never as plaintext columns.';
