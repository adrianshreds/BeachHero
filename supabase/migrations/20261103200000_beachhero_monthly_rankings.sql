-- HERO-18: monthly BeachHero photographer connection rankings + winner archives.
--
-- Policy (documented):
-- * Scoring unit: one active ledger point per unique
--   (surfer × photographer × beach × capture_local_date). Duplicate same-day media
--   for that connection awards nothing extra (partial unique index + HERO-17 reconcile).
-- * Month boundary: the calendar month of capture_local_date
--   (date_trunc('month', capture_local_date)::date). This matches the unique key's
--   date dimension. Capture dates are already beach-local calendar dates; the global
--   leaderboard does not re-zone them.
-- * Live public standings always reflect currently active ledger rows.
-- * Month archives are immutable snapshots from close_beachhero_month after the
--   calendar month has ended (UTC date gate). Late reversals/corrections update
--   live totals only; archived winners stay frozen.
-- * Rank: competition rank on connection_points only (ties share a place).
-- * Display order / archive freeze within a tied place:
--   earliest_awarded_at ASC (min active ledger created_at), photographer_id ASC.
-- * Public views never expose photographer_id, surfer_id, beach/date per surfer,
--   claim ids, media paths, closed_by, or notes.
-- * HERO-17 ledger reconciliation is unchanged.

-- ---------------------------------------------------------------------------
-- Archive tables (immutable once closed)
-- ---------------------------------------------------------------------------

create table if not exists public.beachhero_month_closures (
  month_start date not null primary key,
  closed_at timestamptz not null default now(),
  closed_by uuid references public.profiles (id),
  notes text,
  constraint beachhero_closure_month_start_is_first check (
    extract(day from month_start) = 1
  )
);

comment on table public.beachhero_month_closures is
  'Marks a global BeachHero month ranking archive as frozen. Late ledger corrections no longer change the archive.';

create table if not exists public.beachhero_month_archive_entries (
  month_start date not null,
  rank integer not null check (rank >= 1),
  photographer_id uuid not null references public.profiles (id),
  display_name text not null,
  connection_points integer not null check (connection_points >= 0),
  earliest_awarded_at timestamptz,
  tied_with_previous boolean not null default false,
  primary key (month_start, photographer_id),
  constraint beachhero_archive_fk_closure foreign key (month_start)
    references public.beachhero_month_closures (month_start)
    on delete cascade
);

create index if not exists beachhero_archive_rank_idx
  on public.beachhero_month_archive_entries (month_start, rank);

comment on table public.beachhero_month_archive_entries is
  'Frozen BeachHero monthly standings snapshot. Immutable after close_beachhero_month.';

alter table public.beachhero_month_closures enable row level security;
alter table public.beachhero_month_archive_entries enable row level security;
alter table public.beachhero_month_closures force row level security;
alter table public.beachhero_month_archive_entries force row level security;

revoke all on public.beachhero_month_closures from anon, authenticated;
revoke all on public.beachhero_month_archive_entries from anon, authenticated;

-- Closures: public metadata columns only (no closed_by / notes).
grant select (month_start, closed_at)
  on public.beachhero_month_closures to anon, authenticated;

create policy beachhero_closures_public_metadata_read
  on public.beachhero_month_closures for select
  using (true);

-- Raw archive rows hold photographer_id; public clients use safe views.
grant select on public.beachhero_month_archive_entries to authenticated;

create policy beachhero_archive_moderator_read
  on public.beachhero_month_archive_entries for select
  using (public.is_moderator());

-- ---------------------------------------------------------------------------
-- Ranked standings helper (live) with deterministic ties
-- ---------------------------------------------------------------------------

create or replace function public.beachhero_ranked_standings(
  p_month_start date
)
returns table (
  rank integer,
  photographer_id uuid,
  display_name text,
  connection_points integer,
  earliest_awarded_at timestamptz,
  tied_with_previous boolean
)
language sql
stable
security definer
set search_path = public
as $$
  with monthly as (
    select
      l.photographer_id,
      count(*)::integer as connection_points,
      min(l.created_at) as earliest_awarded_at
    from public.beachhero_connection_ledger l
    where l.status = 'active'
      and date_trunc('month', l.capture_local_date)::date = p_month_start
    group by l.photographer_id
    having count(*) > 0
  ),
  ordered as (
    select
      m.photographer_id,
      coalesce(nullif(btrim(p.display_name), ''), 'BeachHero member') as display_name,
      m.connection_points,
      m.earliest_awarded_at,
      rank() over (order by m.connection_points desc) as rank,
      row_number() over (
        order by
          m.connection_points desc,
          m.earliest_awarded_at asc nulls last,
          m.photographer_id asc
      ) as sort_key,
      lag(m.connection_points) over (
        order by
          m.connection_points desc,
          m.earliest_awarded_at asc nulls last,
          m.photographer_id asc
      ) as prev_points
    from monthly m
    join public.profiles p on p.id = m.photographer_id
  )
  select
    o.rank::integer,
    o.photographer_id,
    o.display_name,
    o.connection_points,
    o.earliest_awarded_at,
    (o.prev_points is not null and o.prev_points = o.connection_points) as tied_with_previous
  from ordered o
  order by o.sort_key;
$$;

-- Internal helper (returns photographer_id for archive freeze). Not a public API.
revoke all on function public.beachhero_ranked_standings(date)
  from public, anon, authenticated;

comment on function public.beachhero_ranked_standings(date) is
  'Internal BeachHero ranked standings for a capture-local calendar month. Not client-callable.';

-- ---------------------------------------------------------------------------
-- Close month → immutable archive snapshot
-- ---------------------------------------------------------------------------

create or replace function public.close_beachhero_month(
  p_month_start date,
  p_notes text default null
)
returns public.beachhero_month_closures
language plpgsql
security definer
set search_path = public
as $$
declare
  closure public.beachhero_month_closures%rowtype;
  month_end_utc timestamptz;
begin
  if not (
    public.is_service_or_postgres()
    or (auth.uid() is not null and public.is_moderator())
  ) then
    raise exception 'only moderators can close BeachHero months';
  end if;
  if extract(day from p_month_start) <> 1 then
    raise exception 'month_start must be the first day of a month';
  end if;

  -- Global leaderboard month-end gate uses UTC midnight after the calendar month.
  month_end_utc := ((p_month_start + interval '1 month')::timestamp at time zone 'UTC');
  if now() < month_end_utc then
    raise exception 'cannot archive a BeachHero month before it has ended (UTC)';
  end if;

  if exists (
    select 1 from public.beachhero_month_closures
    where month_start = p_month_start
  ) then
    select * into closure
    from public.beachhero_month_closures
    where month_start = p_month_start;
    return closure;
  end if;

  insert into public.beachhero_month_closures (
    month_start, closed_at, closed_by, notes
  ) values (
    p_month_start, now(), auth.uid(), p_notes
  )
  returning * into closure;

  insert into public.beachhero_month_archive_entries (
    month_start,
    rank,
    photographer_id,
    display_name,
    connection_points,
    earliest_awarded_at,
    tied_with_previous
  )
  select
    p_month_start,
    ranked.rank,
    ranked.photographer_id,
    ranked.display_name,
    ranked.connection_points,
    ranked.earliest_awarded_at,
    ranked.tied_with_previous
  from public.beachhero_ranked_standings(p_month_start) ranked;

  return closure;
end;
$$;

revoke all on function public.close_beachhero_month(date, text) from public;
grant execute on function public.close_beachhero_month(date, text) to authenticated;

comment on function public.close_beachhero_month(date, text) is
  'Manual moderator month-close (MVP). Freezes BeachHero archive after the capture-local calendar month ends (UTC gate); live standings may still change.';

-- ---------------------------------------------------------------------------
-- Public views: live rankings + archived winners (safe fields only)
-- ---------------------------------------------------------------------------

drop view if exists public.beachhero_public_winners;
drop view if exists public.beachhero_public_archives;
drop view if exists public.beachhero_public_month_closures;
drop view if exists public.beachhero_public_rankings;

create view public.beachhero_public_rankings
with (security_invoker = false)
as
with monthly as (
  select
    l.photographer_id,
    date_trunc('month', l.capture_local_date)::date as month_start,
    count(*)::integer as connection_points,
    min(l.created_at) as earliest_awarded_at
  from public.beachhero_connection_ledger l
  where l.status = 'active'
  group by l.photographer_id, date_trunc('month', l.capture_local_date)::date
  having count(*) > 0
)
select
  m.month_start,
  coalesce(nullif(btrim(p.display_name), ''), 'BeachHero member') as display_name,
  m.connection_points,
  rank() over (
    partition by m.month_start
    order by m.connection_points desc
  )::integer as rank,
  row_number() over (
    partition by m.month_start
    order by
      m.connection_points desc,
      m.earliest_awarded_at asc nulls last,
      m.photographer_id asc
  )::integer as sort_key,
  (
    lag(m.connection_points) over (
      partition by m.month_start
      order by
        m.connection_points desc,
        m.earliest_awarded_at asc nulls last,
        m.photographer_id asc
    ) = m.connection_points
  ) as tied_with_previous,
  exists (
    select 1 from public.beachhero_month_closures c
    where c.month_start = m.month_start
  ) as month_archived
from monthly m
join public.profiles p on p.id = m.photographer_id;

grant select on public.beachhero_public_rankings to anon, authenticated;

comment on view public.beachhero_public_rankings is
  'Public BeachHero live standings by capture-local calendar month. Safe aggregates only; no photographer/surfer ids, beaches, claims, or media.';

create view public.beachhero_public_month_closures
with (security_invoker = false)
as
select
  c.month_start,
  c.closed_at
from public.beachhero_month_closures c;

grant select on public.beachhero_public_month_closures to anon, authenticated;

comment on view public.beachhero_public_month_closures is
  'Public BeachHero month-close metadata. Exposes month_start/closed_at only.';

create view public.beachhero_public_archives
with (security_invoker = false)
as
select
  a.month_start,
  c.closed_at,
  a.rank,
  row_number() over (
    partition by a.month_start
    order by
      a.rank asc,
      a.earliest_awarded_at asc nulls last,
      a.photographer_id asc
  )::integer as sort_key,
  a.display_name,
  a.connection_points,
  a.tied_with_previous
from public.beachhero_month_archive_entries a
join public.beachhero_month_closures c
  on c.month_start = a.month_start;

grant select on public.beachhero_public_archives to anon, authenticated;

comment on view public.beachhero_public_archives is
  'Frozen BeachHero monthly archives. sort_key preserves freeze-time tie order without exposing photographer_id.';

create view public.beachhero_public_winners
with (security_invoker = false)
as
select
  month_start,
  closed_at,
  display_name,
  connection_points,
  tied_with_previous,
  sort_key
from public.beachhero_public_archives
where rank = 1;

grant select on public.beachhero_public_winners to anon, authenticated;

comment on view public.beachhero_public_winners is
  'Archived BeachHero monthly winners (rank 1, including co-winners on ties).';

-- Photographer own connection detail (RLS via security_invoker on ledger).
-- Omits surfer_id / claim_id; claims UI covers participant identity.
drop view if exists public.beachhero_own_connection_points;
create view public.beachhero_own_connection_points
with (security_invoker = true)
as
select
  l.id,
  l.beach_id,
  b.slug as beach_slug,
  b.name as beach_name,
  l.capture_local_date,
  date_trunc('month', l.capture_local_date)::date as month_start,
  l.points,
  l.status,
  l.created_at,
  l.reversed_at,
  l.reversal_reason
from public.beachhero_connection_ledger l
join public.beaches b on b.id = l.beach_id
where l.photographer_id = auth.uid();

grant select on public.beachhero_own_connection_points to authenticated;

comment on view public.beachhero_own_connection_points is
  'Photographer own BeachHero ledger detail (beach/date/status). No surfer or claim identifiers.';
