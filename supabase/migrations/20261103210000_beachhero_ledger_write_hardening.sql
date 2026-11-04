-- HERO-18 follow-up: close raw beachhero_connection_ledger write path.
--
-- beachhero_ledger_moderator_write (FOR ALL, is_moderator()) let any moderator
-- INSERT/UPDATE/DELETE ledger rows directly — including a photographer who also
-- holds the moderator role. Combined with table grants that still allowed
-- authenticated INSERT/UPDATE/DELETE, that bypassed claim transitions and the
-- audit trail.
--
-- Ledger writes remain exclusively via the HERO-17 security-definer trigger
-- award_beachhero_point_on_claim_approval (search_path = public), fired by
-- audited claim transitions. No new moderator raw-adjustment RPC in this PR;
-- disputes/revocations through transition_identity_claim stay the audited path.
-- Manual moderator ledger corrections beyond claim transitions are a follow-up.

drop policy if exists beachhero_ledger_moderator_write
  on public.beachhero_connection_ledger;

-- Table grants are a second boundary in addition to RLS (same pattern as
-- identity_claims in HERO-17). Keep SELECT for authenticated under
-- beachhero_ledger_select; public totals stay on beachhero_public_* views.
revoke all on public.beachhero_connection_ledger
  from public, anon, authenticated;
grant select on public.beachhero_connection_ledger to authenticated;

-- Ensure the award/reconcile trigger function remains usable without client
-- table write grants (security definer + fixed search_path; owner postgres).
-- Do not alter HERO-17 reconcile / advisory-lock logic.
do $$
declare
  definer boolean;
  cfg text[];
  owner_name text;
begin
  select p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner)
  into definer, cfg, owner_name
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname = 'award_beachhero_point_on_claim_approval'
    and pg_get_function_identity_arguments(p.oid) = '';

  if definer is not true then
    raise exception
      'award_beachhero_point_on_claim_approval must remain SECURITY DEFINER';
  end if;

  if owner_name is distinct from 'postgres'
     and owner_name is distinct from 'supabase_admin' then
    raise exception
      'award_beachhero_point_on_claim_approval unexpected owner: %', owner_name;
  end if;

  if cfg is null
     or not exists (
       select 1
       from unnest(cfg) as c(val)
       where val = 'search_path=public'
     ) then
    raise exception
      'award_beachhero_point_on_claim_approval must keep search_path = public';
  end if;
end $$;

comment on table public.beachhero_connection_ledger is
  'BeachHero connection points. Clients SELECT only (participants/moderators via RLS). '
  'INSERT/UPDATE/DELETE are revoked for anon/authenticated; writes happen only through '
  'the HERO-17 security-definer award_beachhero_point_on_claim_approval trigger on '
  'audited identity claim transitions. No client moderator raw-write path.';

-- ---------------------------------------------------------------------------
-- Month close: conflict-of-interest guard + deletable closer reference
-- ---------------------------------------------------------------------------

-- A dual-role photographer-moderator must not freeze a month in which they hold
-- BeachHero points (closing early, before pending claims are approved, could lock
-- in their own lead). Mirrors HERO-17 "participants cannot adjudicate" rules.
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

  month_end_utc := ((p_month_start + interval '1 month')::timestamp at time zone 'UTC');
  if now() < month_end_utc then
    raise exception 'cannot archive a BeachHero month before it has ended (UTC)';
  end if;

  if auth.uid() is not null and exists (
    select 1
    from public.beachhero_connection_ledger l
    where l.photographer_id = auth.uid()
      and date_trunc('month', l.capture_local_date)::date = p_month_start
  ) then
    raise exception 'a moderator with BeachHero points in this month cannot close it';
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

-- Closing a month must not block a moderator's later account deletion.
-- Archive photographer rows keep their FK; account-deletion handling is HERO-19.
alter table public.beachhero_month_closures
  drop constraint if exists beachhero_month_closures_closed_by_fkey;
alter table public.beachhero_month_closures
  add constraint beachhero_month_closures_closed_by_fkey
  foreign key (closed_by) references public.profiles (id) on delete set null;
