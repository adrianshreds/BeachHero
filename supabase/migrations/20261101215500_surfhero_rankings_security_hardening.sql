-- HERO-14 follow-up: closure privacy, concurrent-safe refresh, revoke internal RPCs.
--
-- Product policy (approved): manual moderator month-close; archives stay frozen;
-- late corrections update live standings only.

-- ---------------------------------------------------------------------------
-- 1. Closures: public metadata only (no closed_by / notes)
-- ---------------------------------------------------------------------------

drop policy if exists surfhero_closures_public_read on public.surfhero_month_closures;
drop policy if exists surfhero_closures_moderator_read on public.surfhero_month_closures;

revoke all on public.surfhero_month_closures from anon, authenticated;

-- Column-scoped grants: clients cannot SELECT closed_by or notes even with *.
grant select (beach_id, month_start, closed_at)
  on public.surfhero_month_closures to anon, authenticated;

create policy surfhero_closures_public_metadata_read
  on public.surfhero_month_closures for select
  using (true);

drop view if exists public.surfhero_public_month_closures;
create view public.surfhero_public_month_closures
with (security_invoker = false)
as
select
  c.beach_id,
  b.slug as beach_slug,
  c.month_start,
  c.closed_at
from public.surfhero_month_closures c
join public.beaches b on b.id = c.beach_id
where b.is_public;

grant select on public.surfhero_public_month_closures to anon, authenticated;

comment on view public.surfhero_public_month_closures is
  'Public SurfHero month-close metadata. Exposes beach/month/closed_at only.';

comment on table public.surfhero_month_closures is
  'Month archive freeze markers. closed_by/notes are internal; public clients use surfhero_public_month_closures.';

-- ---------------------------------------------------------------------------
-- 2. Revoke client EXECUTE on internal aggregation helpers
-- ---------------------------------------------------------------------------

revoke all on function public.surfhero_session_month_minutes(uuid, timestamptz, timestamptz, integer)
  from public, anon, authenticated;

revoke all on function public.refresh_surfhero_standings_for_beach_month(uuid, date)
  from public, anon, authenticated;

revoke all on function public.refresh_surfhero_standings_for_session(uuid)
  from public, anon, authenticated;

revoke all on function public.surfhero_ranked_standings(uuid, date)
  from public, anon, authenticated;

-- beach_local helpers are pure/timezone utilities; keep callable for tests/clients if needed
-- but month-minute aggregation stays internal.

-- ---------------------------------------------------------------------------
-- 3. Concurrent-safe beach/month refresh (transaction advisory locks)
-- ---------------------------------------------------------------------------

create or replace function public.surfhero_standings_lock_keys(
  p_beach_id uuid,
  p_month_start date,
  out lock_k1 integer,
  out lock_k2 integer
)
language sql
immutable
as $$
  select
    hashtext('surfhero_standings:' || p_beach_id::text),
    hashtext(p_month_start::text);
$$;

revoke all on function public.surfhero_standings_lock_keys(uuid, date)
  from public, anon, authenticated;

create or replace function public.refresh_surfhero_standings_for_beach_month(
  p_beach_id uuid,
  p_month_start date
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  lock_k1 integer;
  lock_k2 integer;
begin
  if extract(day from p_month_start) <> 1 then
    raise exception 'month_start must be the first day of a month';
  end if;

  select l.lock_k1, l.lock_k2 into lock_k1, lock_k2
  from public.surfhero_standings_lock_keys(p_beach_id, p_month_start) l;

  -- Serialize rebuilds for this beach+month within the transaction.
  perform pg_advisory_xact_lock(lock_k1, lock_k2);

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
  from public, anon, authenticated;

-- Refresh multiple beach/months with deterministic lock order (beach_id, month_start).
create or replace function public.refresh_surfhero_standings_months(
  p_pairs jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  rec record;
begin
  if p_pairs is null or jsonb_typeof(p_pairs) is distinct from 'array' then
    return;
  end if;

  for rec in
    select distinct
      (elem->>'beach_id')::uuid as beach_id,
      (elem->>'month_start')::date as month_start
    from jsonb_array_elements(p_pairs) elem
    where elem ? 'beach_id'
      and elem ? 'month_start'
    order by 1, 2
  loop
    perform public.refresh_surfhero_standings_for_beach_month(
      rec.beach_id,
      rec.month_start
    );
  end loop;
end;
$$;

revoke all on function public.refresh_surfhero_standings_months(jsonb)
  from public, anon, authenticated;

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
  pairs jsonb := '[]'::jsonb;
  slice record;
  m date;
begin
  select * into sess from public.surf_sessions where id = p_session_id;
  if not found then
    return;
  end if;

  select timezone into beach_tz from public.beaches where id = sess.beach_id;

  pairs := pairs || jsonb_build_array(
    jsonb_build_object(
      'beach_id', sess.beach_id,
      'month_start', public.beach_local_month_start(sess.start_at, beach_tz)
    ),
    jsonb_build_object(
      'beach_id', sess.beach_id,
      'month_start', public.beach_local_month_start(
        sess.end_at - interval '1 microsecond',
        beach_tz
      )
    )
  );

  if sess.status = 'eligible' and sess.eligible_minutes > 0 then
    for slice in
      select month_start
      from public.surfhero_session_month_minutes(
        sess.beach_id, sess.start_at, sess.end_at, sess.eligible_minutes
      )
    loop
      pairs := pairs || jsonb_build_array(
        jsonb_build_object(
          'beach_id', sess.beach_id,
          'month_start', slice.month_start
        )
      );
    end loop;
  end if;

  perform public.refresh_surfhero_standings_months(pairs);
end;
$$;

revoke all on function public.refresh_surfhero_standings_for_session(uuid)
  from public, anon, authenticated;

-- Trigger: collect old+new months, refresh in sorted lock order.
create or replace function public.surf_sessions_refresh_surfhero_standings()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  pairs jsonb := '[]'::jsonb;
  slice record;
begin
  if tg_op = 'DELETE' then
    if old.status = 'eligible' and old.eligible_minutes > 0 then
      for slice in
        select month_start
        from public.surfhero_session_month_minutes(
          old.beach_id, old.start_at, old.end_at, old.eligible_minutes
        )
      loop
        pairs := pairs || jsonb_build_array(
          jsonb_build_object(
            'beach_id', old.beach_id,
            'month_start', slice.month_start
          )
        );
      end loop;
      perform public.refresh_surfhero_standings_months(pairs);
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE'
     and old.status = 'eligible'
     and old.eligible_minutes > 0 then
    for slice in
      select month_start
      from public.surfhero_session_month_minutes(
        old.beach_id, old.start_at, old.end_at, old.eligible_minutes
      )
    loop
      pairs := pairs || jsonb_build_array(
        jsonb_build_object(
          'beach_id', old.beach_id,
          'month_start', slice.month_start
        )
      );
    end loop;
  end if;

  if new.status = 'eligible' and new.eligible_minutes > 0 then
    for slice in
      select month_start
      from public.surfhero_session_month_minutes(
        new.beach_id, new.start_at, new.end_at, new.eligible_minutes
      )
    loop
      pairs := pairs || jsonb_build_array(
        jsonb_build_object(
          'beach_id', new.beach_id,
          'month_start', slice.month_start
        )
      );
    end loop;
  end if;

  if jsonb_array_length(pairs) > 0 then
    perform public.refresh_surfhero_standings_months(pairs);
  end if;

  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Public ranking/archive views: deterministic sort_key (no private ids)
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
  row_number() over (
    partition by s.beach_id, s.month_start
    order by
      s.eligible_minutes desc,
      s.earliest_reviewed_at asc nulls last,
      s.surfer_id asc
  )::integer as sort_key,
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
  'Public SurfHero live standings. sort_key follows minutes/reviewed_at/surfer_id order without exposing private ids.';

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
  row_number() over (
    partition by a.beach_id, a.month_start
    order by
      a.rank asc,
      a.earliest_reviewed_at asc nulls last,
      a.surfer_id asc
  )::integer as sort_key,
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
  'Frozen SurfHero monthly archives. sort_key preserves freeze-time tie order without exposing surfer_id.';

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
  tied_with_previous,
  sort_key
from public.surfhero_public_archives
where rank = 1;

grant select on public.surfhero_public_winners to anon, authenticated;

-- Keep close_surfhero_month using ranked helper (already revoked from clients).
comment on function public.close_surfhero_month(uuid, date, text) is
  'Manual moderator month-close (MVP). Freezes archive after beach-local month ends; live standings may still change.';
