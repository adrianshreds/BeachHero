-- HERO-14: monthly per-beach SurfHero rankings from eligible sessions + archives.
--
-- Policy (documented):
-- * Live standings always reflect current eligible sessions (corrections flow through).
-- * Month archives are immutable snapshots created by close_surfhero_month after the
--   beach-local month has ended. Late corrections update live standings only;
--   archived winners remain as frozen history.
-- * Rank number: competition rank on eligible_minutes only (ties share a place).
-- * Display order / archive freeze within a tied place:
--   earliest_reviewed_at ASC, surfer_id ASC.
-- * Month attribution: split session minutes across beach-local calendar months
--   by overlapping the session interval with each month (midnight/DST-safe).

-- ---------------------------------------------------------------------------
-- Harden standings writes: only security-definer refresh may mutate rows.
-- ---------------------------------------------------------------------------

drop policy if exists surfhero_standings_moderator_write on public.surfhero_monthly_standings;
drop policy if exists surfhero_standings_public_read on public.surfhero_monthly_standings;

-- Raw standings hold surfer_id; public clients use surfhero_public_* views only.
revoke all on public.surfhero_monthly_standings from authenticated, anon;
grant select on public.surfhero_monthly_standings to authenticated;

create policy surfhero_standings_moderator_read
  on public.surfhero_monthly_standings for select
  using (public.is_moderator());

alter table public.surfhero_monthly_standings
  add column if not exists earliest_reviewed_at timestamptz;

comment on column public.surfhero_monthly_standings.earliest_reviewed_at is
  'Earliest reviewed_at among eligible sessions contributing to this beach/month (tie-break).';

-- ---------------------------------------------------------------------------
-- Archive tables (immutable once closed)
-- ---------------------------------------------------------------------------

create table if not exists public.surfhero_month_closures (
  beach_id uuid not null references public.beaches (id),
  month_start date not null,
  closed_at timestamptz not null default now(),
  closed_by uuid references public.profiles (id),
  notes text,
  primary key (beach_id, month_start),
  constraint surfhero_closure_month_start_is_first check (
    extract(day from month_start) = 1
  )
);

comment on table public.surfhero_month_closures is
  'Marks a beach/month ranking archive as frozen. Late corrections no longer change the archive.';

create table if not exists public.surfhero_month_archive_entries (
  beach_id uuid not null,
  month_start date not null,
  rank integer not null check (rank >= 1),
  surfer_id uuid not null references public.profiles (id),
  display_name text not null,
  eligible_minutes integer not null check (eligible_minutes >= 0),
  earliest_reviewed_at timestamptz,
  tied_with_previous boolean not null default false,
  primary key (beach_id, month_start, surfer_id),
  constraint surfhero_archive_fk_closure foreign key (beach_id, month_start)
    references public.surfhero_month_closures (beach_id, month_start)
    on delete cascade
);

create index if not exists surfhero_archive_rank_idx
  on public.surfhero_month_archive_entries (beach_id, month_start, rank);

alter table public.surfhero_month_closures enable row level security;
alter table public.surfhero_month_archive_entries enable row level security;
alter table public.surfhero_month_closures force row level security;
alter table public.surfhero_month_archive_entries force row level security;

-- Closures are public metadata (beach/month closed_at). Archive rows hold surfer_id;
-- public clients read safe projections via surfhero_public_archives / winners.
drop policy if exists surfhero_closures_public_read on public.surfhero_month_closures;
create policy surfhero_closures_public_read
  on public.surfhero_month_closures for select
  using (true);

drop policy if exists surfhero_archive_moderator_read on public.surfhero_month_archive_entries;
create policy surfhero_archive_moderator_read
  on public.surfhero_month_archive_entries for select
  using (public.is_moderator());

revoke all on public.surfhero_month_closures from authenticated, anon;
revoke all on public.surfhero_month_archive_entries from authenticated, anon;
grant select on public.surfhero_month_closures to anon, authenticated;
grant select on public.surfhero_month_archive_entries to authenticated;

-- ---------------------------------------------------------------------------
-- Beach-local month helpers
-- ---------------------------------------------------------------------------

create or replace function public.beach_local_month_start(
  p_instant timestamptz,
  p_timezone text
)
returns date
language sql
immutable
as $$
  select date_trunc(
    'month',
    (p_instant at time zone p_timezone)
  )::date;
$$;

comment on function public.beach_local_month_start(timestamptz, text) is
  'First calendar day of the beach-local month containing the instant.';

create or replace function public.beach_local_month_bounds(
  p_month_start date,
  p_timezone text,
  out month_start_utc timestamptz,
  out month_end_utc timestamptz
)
language sql
immutable
as $$
  select
    (p_month_start::timestamp at time zone p_timezone),
    ((p_month_start + interval '1 month')::timestamp at time zone p_timezone);
$$;

-- Split an eligible session's minutes across beach-local months by overlap.
create or replace function public.surfhero_session_month_minutes(
  p_beach_id uuid,
  p_start_at timestamptz,
  p_end_at timestamptz,
  p_eligible_minutes integer
)
returns table (
  month_start date,
  minutes integer
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  beach_tz text;
  cursor_month date;
  last_month date;
  bounds record;
  overlap_start timestamptz;
  overlap_end timestamptz;
  overlap_seconds numeric;
  total_seconds numeric;
  remaining integer;
  allocated integer := 0;
  month_count integer := 0;
  months date[];
  i integer;
begin
  if p_end_at <= p_start_at or coalesce(p_eligible_minutes, 0) <= 0 then
    return;
  end if;

  select timezone into beach_tz from public.beaches where id = p_beach_id;
  if beach_tz is null then
    raise exception 'beach required for SurfHero month attribution';
  end if;

  total_seconds := extract(epoch from (p_end_at - p_start_at));
  if total_seconds <= 0 then
    return;
  end if;

  cursor_month := public.beach_local_month_start(p_start_at, beach_tz);
  last_month := public.beach_local_month_start(p_end_at - interval '1 microsecond', beach_tz);

  months := array[]::date[];
  while cursor_month <= last_month loop
    months := months || cursor_month;
    cursor_month := (cursor_month + interval '1 month')::date;
  end loop;

  month_count := coalesce(array_length(months, 1), 0);
  remaining := p_eligible_minutes;

  for i in 1..month_count loop
    select * into bounds
    from public.beach_local_month_bounds(months[i], beach_tz);

    overlap_start := greatest(p_start_at, bounds.month_start_utc);
    overlap_end := least(p_end_at, bounds.month_end_utc);
    if overlap_end <= overlap_start then
      continue;
    end if;

    overlap_seconds := extract(epoch from (overlap_end - overlap_start));
    if i = month_count then
      -- Last month absorbs rounding remainder so sums equal eligible_minutes.
      minutes := remaining;
    else
      minutes := greatest(
        0,
        least(
          remaining,
          round((p_eligible_minutes::numeric * overlap_seconds / total_seconds))::integer
        )
      );
      remaining := remaining - minutes;
    end if;

    if minutes > 0 then
      month_start := months[i];
      return next;
      allocated := allocated + minutes;
    end if;
  end loop;
end;
$$;

revoke all on function public.surfhero_session_month_minutes(uuid, timestamptz, timestamptz, integer)
  from public;
grant execute on function public.surfhero_session_month_minutes(uuid, timestamptz, timestamptz, integer)
  to authenticated;

-- ---------------------------------------------------------------------------
-- Refresh live standings for one beach/month (authoritative aggregation)
-- ---------------------------------------------------------------------------

create or replace function public.refresh_surfhero_standings_for_beach_month(
  p_beach_id uuid,
  p_month_start date
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if extract(day from p_month_start) <> 1 then
    raise exception 'month_start must be the first day of a month';
  end if;

  delete from public.surfhero_monthly_standings
  where beach_id = p_beach_id
    and month_start = p_month_start;

  insert into public.surfhero_monthly_standings (
    beach_id,
    month_start,
    surfer_id,
    eligible_minutes,
    earliest_reviewed_at,
    updated_at
  )
  select
    p_beach_id,
    p_month_start,
    s.surfer_id,
    sum(m.minutes)::integer as eligible_minutes,
    min(s.reviewed_at) as earliest_reviewed_at,
    now()
  from public.surf_sessions s
  cross join lateral public.surfhero_session_month_minutes(
    s.beach_id,
    s.start_at,
    s.end_at,
    s.eligible_minutes
  ) m
  where s.beach_id = p_beach_id
    and s.status = 'eligible'
    and s.purpose = 'surf_hours'
    and s.eligible_minutes > 0
    and m.month_start = p_month_start
  group by s.surfer_id
  having sum(m.minutes) > 0;
end;
$$;

revoke all on function public.refresh_surfhero_standings_for_beach_month(uuid, date)
  from public;
-- Not granted to authenticated: only triggers / service / postgres call it.

create or replace function public.refresh_surfhero_standings_for_session(
  p_session_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  sess public.surf_sessions%rowtype;
  beach_tz text;
  months date[];
  m date;
  slice record;
begin
  select * into sess from public.surf_sessions where id = p_session_id;
  if not found then
    return;
  end if;

  select timezone into beach_tz from public.beaches where id = sess.beach_id;

  months := array[
    public.beach_local_month_start(sess.start_at, beach_tz),
    public.beach_local_month_start(sess.end_at - interval '1 microsecond', beach_tz)
  ];

  -- Also refresh any months the session previously overlapped if times changed;
  -- caller may invoke for old+new via trigger.
  for m in select distinct unnest(months) loop
    perform public.refresh_surfhero_standings_for_beach_month(sess.beach_id, m);
  end loop;

  -- When eligible, ensure every attributed month is refreshed.
  if sess.status = 'eligible' and sess.eligible_minutes > 0 then
    for slice in
      select month_start
      from public.surfhero_session_month_minutes(
        sess.beach_id, sess.start_at, sess.end_at, sess.eligible_minutes
      )
    loop
      perform public.refresh_surfhero_standings_for_beach_month(
        sess.beach_id, slice.month_start
      );
    end loop;
  end if;
end;
$$;

revoke all on function public.refresh_surfhero_standings_for_session(uuid) from public;

-- Trigger: keep standings in sync when eligibility/evidence changes.
create or replace function public.surf_sessions_refresh_surfhero_standings()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  beach_tz text;
  old_months date[];
  new_months date[];
  m date;
begin
  if tg_op = 'DELETE' then
    if old.status = 'eligible' and old.eligible_minutes > 0 then
      select timezone into beach_tz from public.beaches where id = old.beach_id;
      for m in
        select distinct month_start
        from public.surfhero_session_month_minutes(
          old.beach_id, old.start_at, old.end_at, old.eligible_minutes
        )
      loop
        perform public.refresh_surfhero_standings_for_beach_month(old.beach_id, m);
      end loop;
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' then
    if old.status = 'eligible' and old.eligible_minutes > 0 then
      for m in
        select distinct month_start
        from public.surfhero_session_month_minutes(
          old.beach_id, old.start_at, old.end_at, old.eligible_minutes
        )
      loop
        perform public.refresh_surfhero_standings_for_beach_month(old.beach_id, m);
      end loop;
    end if;
  end if;

  if new.status = 'eligible' and new.eligible_minutes > 0 then
    for m in
      select distinct month_start
      from public.surfhero_session_month_minutes(
        new.beach_id, new.start_at, new.end_at, new.eligible_minutes
      )
    loop
      perform public.refresh_surfhero_standings_for_beach_month(new.beach_id, m);
    end loop;
  elsif tg_op = 'UPDATE'
        and old.status = 'eligible'
        and new.status is distinct from 'eligible' then
    -- Already refreshed old months above.
    null;
  end if;

  return new;
end;
$$;

drop trigger if exists surf_sessions_refresh_surfhero_standings on public.surf_sessions;
create trigger surf_sessions_refresh_surfhero_standings
  after insert or update of status, eligible_minutes, beach_id, start_at, end_at
    or delete
  on public.surf_sessions
  for each row execute function public.surf_sessions_refresh_surfhero_standings();

-- ---------------------------------------------------------------------------
-- Ranked standings helper (live) with deterministic ties
-- ---------------------------------------------------------------------------

create or replace function public.surfhero_ranked_standings(
  p_beach_id uuid,
  p_month_start date
)
returns table (
  rank integer,
  surfer_id uuid,
  display_name text,
  eligible_minutes integer,
  earliest_reviewed_at timestamptz,
  tied_with_previous boolean
)
language sql
stable
security definer
set search_path = public
as $$
  with ordered as (
    select
      s.surfer_id,
      coalesce(nullif(btrim(p.display_name), ''), 'BeachHero member') as display_name,
      s.eligible_minutes,
      s.earliest_reviewed_at,
      rank() over (order by s.eligible_minutes desc) as rank,
      row_number() over (
        order by
          s.eligible_minutes desc,
          s.earliest_reviewed_at asc nulls last,
          s.surfer_id asc
      ) as sort_key,
      lag(s.eligible_minutes) over (
        order by
          s.eligible_minutes desc,
          s.earliest_reviewed_at asc nulls last,
          s.surfer_id asc
      ) as prev_minutes
    from public.surfhero_monthly_standings s
    join public.profiles p on p.id = s.surfer_id
    where s.beach_id = p_beach_id
      and s.month_start = p_month_start
      and s.eligible_minutes > 0
  )
  select
    o.rank::integer,
    o.surfer_id,
    o.display_name,
    o.eligible_minutes,
    o.earliest_reviewed_at,
    (o.prev_minutes is not null and o.prev_minutes = o.eligible_minutes) as tied_with_previous
  from ordered o
  order by o.sort_key;
$$;

-- Internal helper (returns surfer_id for archive freeze). Not a public API.
revoke all on function public.surfhero_ranked_standings(uuid, date) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Close month → immutable archive snapshot
-- ---------------------------------------------------------------------------

create or replace function public.close_surfhero_month(
  p_beach_id uuid,
  p_month_start date,
  p_notes text default null
)
returns public.surfhero_month_closures
language plpgsql
security definer
set search_path = public
as $$
declare
  beach_tz text;
  month_end_utc timestamptz;
  closure public.surfhero_month_closures%rowtype;
begin
  if not (
    public.is_service_or_postgres()
    or (auth.uid() is not null and public.is_moderator())
  ) then
    raise exception 'only moderators can close SurfHero months';
  end if;
  if extract(day from p_month_start) <> 1 then
    raise exception 'month_start must be the first day of a month';
  end if;

  select timezone into beach_tz from public.beaches where id = p_beach_id;
  if beach_tz is null then
    raise exception 'beach not found';
  end if;

  select bl.month_end_utc into month_end_utc
  from public.beach_local_month_bounds(p_month_start, beach_tz) bl;

  if now() < month_end_utc then
    raise exception 'cannot archive a beach-local month before it has ended';
  end if;

  if exists (
    select 1 from public.surfhero_month_closures
    where beach_id = p_beach_id and month_start = p_month_start
  ) then
    select * into closure
    from public.surfhero_month_closures
    where beach_id = p_beach_id and month_start = p_month_start;
    return closure;
  end if;

  -- Ensure live standings are current before freezing.
  perform public.refresh_surfhero_standings_for_beach_month(p_beach_id, p_month_start);

  insert into public.surfhero_month_closures (
    beach_id, month_start, closed_at, closed_by, notes
  ) values (
    p_beach_id, p_month_start, now(), auth.uid(), p_notes
  )
  returning * into closure;

  insert into public.surfhero_month_archive_entries (
    beach_id,
    month_start,
    rank,
    surfer_id,
    display_name,
    eligible_minutes,
    earliest_reviewed_at,
    tied_with_previous
  )
  select
    p_beach_id,
    p_month_start,
    ranked.rank,
    ranked.surfer_id,
    ranked.display_name,
    ranked.eligible_minutes,
    ranked.earliest_reviewed_at,
    ranked.tied_with_previous
  from public.surfhero_ranked_standings(p_beach_id, p_month_start) ranked;

  return closure;
end;
$$;

revoke all on function public.close_surfhero_month(uuid, date, text) from public;
grant execute on function public.close_surfhero_month(uuid, date, text) to authenticated;

comment on function public.close_surfhero_month(uuid, date, text) is
  'Freeze an ended beach-local month into an immutable winner archive. Live standings may still update later.';

-- ---------------------------------------------------------------------------
-- Public views: live rankings + archived winners (safe fields only)
-- ---------------------------------------------------------------------------

drop view if exists public.surfhero_public_winners;
drop view if exists public.surfhero_public_archives;
drop view if exists public.surfhero_public_rankings;

create view public.surfhero_public_rankings
with (security_invoker = false)
as
select
  s.beach_id,
  b.slug as beach_slug,
  b.name as beach_name,
  s.month_start,
  coalesce(nullif(btrim(p.display_name), ''), 'BeachHero member') as display_name,
  s.eligible_minutes,
  rank() over (
    partition by s.beach_id, s.month_start
    order by s.eligible_minutes desc
  )::integer as rank,
  (
    lag(s.eligible_minutes) over (
      partition by s.beach_id, s.month_start
      order by
        s.eligible_minutes desc,
        s.earliest_reviewed_at asc nulls last,
        s.surfer_id asc
    ) = s.eligible_minutes
  ) as tied_with_previous,
  exists (
    select 1 from public.surfhero_month_closures c
    where c.beach_id = s.beach_id and c.month_start = s.month_start
  ) as month_archived
from public.surfhero_monthly_standings s
join public.beaches b on b.id = s.beach_id
join public.profiles p on p.id = s.surfer_id
where b.is_public
  and s.eligible_minutes > 0;

grant select on public.surfhero_public_rankings to anon, authenticated;

comment on view public.surfhero_public_rankings is
  'Public SurfHero live standings. Safe aggregates only; no session times, notes, or surfer ids.';

create view public.surfhero_public_archives
with (security_invoker = false)
as
select
  a.beach_id,
  b.slug as beach_slug,
  b.name as beach_name,
  a.month_start,
  c.closed_at,
  a.rank,
  a.display_name,
  a.eligible_minutes,
  a.tied_with_previous
from public.surfhero_month_archive_entries a
join public.surfhero_month_closures c
  on c.beach_id = a.beach_id and c.month_start = a.month_start
join public.beaches b on b.id = a.beach_id
where b.is_public;

grant select on public.surfhero_public_archives to anon, authenticated;

comment on view public.surfhero_public_archives is
  'Frozen SurfHero monthly archives. Immutable after close_surfhero_month; safe fields only.';

create view public.surfhero_public_winners
with (security_invoker = false)
as
select
  beach_id,
  beach_slug,
  beach_name,
  month_start,
  closed_at,
  display_name,
  eligible_minutes,
  tied_with_previous
from public.surfhero_public_archives
where rank = 1;

grant select on public.surfhero_public_winners to anon, authenticated;

comment on view public.surfhero_public_winners is
  'Archived SurfHero monthly winners (rank 1, including co-winners on ties).';
