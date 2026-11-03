-- HERO-24: allow trusted server invite resolution via service_role,
-- and return referral_token_id for optional search-request linkage.
-- Raw invite tokens are never stored; clients never call this with service keys.
-- Drop first: CREATE OR REPLACE cannot change OUT/return row type.

drop function if exists public.resolve_referral_token(text);

create or replace function public.resolve_referral_token(p_token_hash text)
returns table (
  referral_token_id uuid,
  beach_id uuid,
  beach_slug text,
  surf_drop_id uuid,
  prefill_local_date date,
  photographer_id uuid,
  photographer_display_name text
)
language sql
stable
security definer
set search_path = public
as $$
  select
    t.id,
    t.beach_id,
    b.slug,
    t.surf_drop_id,
    t.prefill_local_date,
    t.photographer_id,
    coalesce(nullif(btrim(p.display_name), ''), 'BeachHero photographer')
  from public.referral_tokens t
  join public.beaches b on b.id = t.beach_id
  join public.profiles p on p.id = t.photographer_id
  where t.token_hash = p_token_hash
    and t.status = 'active'
    and t.revoked_at is null
    and t.expires_at > now()
  limit 1;
$$;

revoke all on function public.resolve_referral_token(text)
  from public, anon;
grant execute on function public.resolve_referral_token(text)
  to authenticated, service_role;

comment on function public.resolve_referral_token(text) is
  'Hash-only referral resolve. Returns allowlisted prefill fields. Server may call via service_role for public invite landings; never returns private media or other surfers.';
