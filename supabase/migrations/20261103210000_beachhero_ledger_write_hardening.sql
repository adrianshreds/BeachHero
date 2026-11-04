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
