-- Structural / contract checks for HERO-5.
-- Run with: supabase db reset && psql ... -f supabase/tests/rls_policy_contract.sql
-- or via local SQL after migrations. These assertions do not require seeded auth users.

do $$
declare
  missing text;
begin
  -- Critical tables exist
  foreach missing in array array[
    'profiles',
    'user_roles',
    'beaches',
    'surf_sessions',
    'footage_search_requests',
    'surf_drops',
    'media_assets',
    'referral_tokens',
    'footage_candidates',
    'identity_claims',
    'beachhero_connection_ledger',
    'surfhero_monthly_standings',
    'moderation_reports',
    'moderation_actions',
    'media_takedown_events'
  ]
  loop
    if to_regclass('public.' || missing) is null then
      raise exception 'missing table public.%', missing;
    end if;
  end loop;

  -- RLS enabled on sensitive tables
  if exists (
    select 1
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname in (
        'surf_sessions',
        'footage_search_requests',
        'media_assets',
        'footage_candidates',
        'identity_claims',
        'referral_tokens'
      )
      and c.relrowsecurity is not true
  ) then
    raise exception 'RLS not enabled on one or more sensitive tables';
  end if;

  -- purpose/source separation encoded in checks
  if not exists (
    select 1 from pg_constraint
    where conname = 'surf_sessions_purpose_hours'
  ) then
    raise exception 'surf_sessions must constrain purpose to surf_hours';
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'footage_search_purpose'
  ) then
    raise exception 'footage_search_requests must constrain purpose to media_discovery';
  end if;

  -- BeachHero idempotency index
  if not exists (
    select 1 from pg_indexes
    where schemaname = 'public'
      and indexname = 'beachhero_ledger_active_unique'
  ) then
    raise exception 'missing beachhero_ledger_active_unique index';
  end if;

  -- Overlap exclusion present
  if not exists (
    select 1 from pg_constraint
    where conname = 'surf_sessions_no_overlap'
  ) then
    raise exception 'missing surf_sessions_no_overlap exclusion constraint';
  end if;

  raise notice 'HERO-5 schema contract checks passed';
end $$;
