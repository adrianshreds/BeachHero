-- CLAIMS-RETIREMENT-FENCE-01 stage B: forward containment, no data disposal.
-- The executor must stop on any error. Lock timeout aborts the WHOLE transaction;
-- never automatically retry or report a partial cutoff. No live application here.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

-- Drain transactions already touching history before installing the atomic fence.
-- A stale function that has not yet acquired these relation locks must encounter
-- the new ALWAYS statement trigger on its later feature write. Concurrent engine
-- proof remains required; routine replacement alone is NOT that proof.
lock table public.identity_claims, public.identity_claim_events,
  public.beachhero_connection_ledger, public.beachhero_month_closures,
  public.beachhero_month_archive_entries in access exclusive mode;

do $$
begin
  if (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname in
        ('request_identity_claim','transition_identity_claim','close_beachhero_month')) <> 3
     or to_regprocedure('public.request_identity_claim(uuid,text)') is null
     or to_regprocedure('public.transition_identity_claim(uuid,text,text,text)') is null
     or to_regprocedure('public.close_beachhero_month(date,text)') is null then
    raise exception 'Unexpected retirement RPC inventory; explicit dependency review required';
  end if;
end;
$$;

-- Preserve exact identity arguments, names, defaults, returns and definer property.
-- No auth, input validation, history lookup, audit event, scoring or redirect.
create or replace function public.request_identity_claim(
  p_candidate_id uuid, p_surfer_message text default null
)
returns uuid language plpgsql security definer set search_path = public
as $$
begin
  raise exception using errcode = '55000', message = 'Identity claims have been retired.';
end;
$$;

create or replace function public.transition_identity_claim(
  p_claim_id uuid, p_action text, p_note text default null,
  p_verification_method text default null
)
returns uuid language plpgsql security definer set search_path = public
as $$
begin
  raise exception using errcode = '55000', message = 'Identity claims have been retired.';
end;
$$;

create or replace function public.close_beachhero_month(
  p_month_start date, p_notes text default null
)
returns public.beachhero_month_closures
language plpgsql security definer set search_path = public
as $$
begin
  raise exception using errcode = '55000', message = 'Identity claims have been retired.';
end;
$$;

revoke all on function public.request_identity_claim(uuid,text),
  public.transition_identity_claim(uuid,text,text,text),
  public.close_beachhero_month(date,text)
  from public, anon, authenticated, service_role;
-- Reassert internal helpers are not alternative ordinary-client APIs.
revoke all on function public.lock_identity_claim_candidate(uuid,uuid),
  public.beachhero_ranked_standings(date) from public, anon, authenticated;

-- One unconditional, invoker-only statement fence works even for zero-row stale
-- writes, before old row guards/FKs can mask the retirement reason. No trusted
-- service-role exemption. Schema owners can still alter enforcement: not OS or
-- superuser isolation. No DELETE events; no new block on FK-only housekeeping.
create function public.identity_claims_retired_write_guard()
returns trigger language plpgsql security invoker set search_path = pg_catalog
as $$
begin
  raise exception using errcode = '55000', message = 'Identity claims have been retired.';
end;
$$;
revoke all on function public.identity_claims_retired_write_guard()
  from public, anon, authenticated, service_role;

create trigger identity_claims_retired_write
before insert or update of status, verification_method, verified_by, verified_at,
  surfer_message, photographer_note, decided_at
on public.identity_claims for each statement
execute function public.identity_claims_retired_write_guard();

create trigger beachhero_ledger_retired_write
before insert or update of surfer_id, photographer_id, beach_id,
  capture_local_date, claim_id, points, status, created_at, reversed_at, reversal_reason
on public.beachhero_connection_ledger for each statement
execute function public.identity_claims_retired_write_guard();

create trigger beachhero_closure_retired_insert
before insert on public.beachhero_month_closures for each statement
execute function public.identity_claims_retired_write_guard();

create trigger beachhero_archive_retired_insert
before insert on public.beachhero_month_archive_entries for each statement
execute function public.identity_claims_retired_write_guard();

alter table public.identity_claims enable always trigger identity_claims_retired_write;
alter table public.beachhero_connection_ledger enable always trigger beachhero_ledger_retired_write;
alter table public.beachhero_month_closures enable always trigger beachhero_closure_retired_insert;
alter table public.beachhero_month_archive_entries enable always trigger beachhero_archive_retired_insert;

-- Disconnect ONLY the obsolete award hook. Retain legacy guard/function/history.
drop trigger identity_claims_award_point on public.identity_claims;

revoke all on table public.identity_claims, public.identity_claim_events,
  public.beachhero_connection_ledger, public.beachhero_month_closures,
  public.beachhero_month_archive_entries, public.beachhero_public_rankings,
  public.beachhero_public_month_closures, public.beachhero_public_archives,
  public.beachhero_public_winners, public.beachhero_own_connection_points
  from public, anon, authenticated;

-- Table REVOKE does not remove column grants (notably closure month_start/closed_at).
-- Enumerate actual columns of ONLY this audited relation set, never unrelated data.
do $$
declare
  relation_name text;
  columns_sql text;
begin
  foreach relation_name in array array[
    'identity_claims','identity_claim_events','beachhero_connection_ledger',
    'beachhero_month_closures','beachhero_month_archive_entries',
    'beachhero_public_rankings','beachhero_public_month_closures',
    'beachhero_public_archives','beachhero_public_winners','beachhero_own_connection_points'
  ] loop
    select string_agg(format('%I',a.attname), ', ' order by a.attnum)
      into columns_sql from pg_attribute a
      where a.attrelid = format('public.%I',relation_name)::regclass
        and a.attnum > 0 and not a.attisdropped;
    if columns_sql is null then
      raise exception 'Unexpected retirement relation shape; explicit dependency review required';
    end if;
    execute format('revoke all (%s) on table public.%I from public, anon, authenticated',
      columns_sql,relation_name);
  end loop;
end;
$$;

-- No row UPDATE/DELETE, FK/policy changes, archive rewrites or replacement scores.
-- closed_by SET NULL/DELETE remain subject to existing constraints only. The old
-- candidate_id immutable-guard versus ON DELETE SET NULL hazard is NOT fixed here.
commit;
