-- HERO-6: never publish email-local-part as a public display name.
-- Forward-only: do not edit earlier migrations.

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  meta_name text := nullif(btrim(coalesce(new.raw_user_meta_data ->> 'display_name', '')), '');
  email_local text := lower(split_part(coalesce(new.email, ''), '@', 1));
  chosen_name text := null;
begin
  -- Only accept an explicit metadata name that is not the email username.
  if meta_name is not null and lower(meta_name) is distinct from email_local then
    chosen_name := meta_name;
  end if;

  insert into public.profiles (id, display_name)
  values (new.id, chosen_name);
  return new;
end;
$$;

-- Clear already-leaked email-prefix display names from earlier defaults.
update public.profiles p
set display_name = null
from auth.users u
where u.id = p.id
  and p.display_name is not null
  and lower(p.display_name) = lower(split_part(coalesce(u.email, ''), '@', 1));

-- Public projections never fall back to email; show a neutral label instead.
create or replace view public.profiles_public
with (security_invoker = false)
as
select
  p.id,
  coalesce(nullif(btrim(p.display_name), ''), 'BeachHero member') as display_name,
  p.avatar_path,
  case
    when exists (
      select 1 from public.user_roles ur
      where ur.user_id = p.id and ur.role = 'photographer'
    ) then 'photographer'::public.app_role
    when exists (
      select 1 from public.user_roles ur
      where ur.user_id = p.id and ur.role = 'surfer'
    ) then 'surfer'::public.app_role
    else p.primary_role
  end as public_role
from public.profiles p
where
  exists (
    select 1
    from public.media_assets m
    where m.photographer_id = p.id
      and m.visibility = 'public'
      and m.moderation_status = 'approved'
      and m.status = 'ready'
  )
  or exists (
    select 1
    from public.surfhero_monthly_standings s
    where s.surfer_id = p.id
      and s.eligible_minutes > 0
  );

grant select on public.profiles_public to anon, authenticated;

create or replace view public.surfhero_public_rankings
with (security_invoker = false)
as
select
  s.beach_id,
  b.slug as beach_slug,
  s.month_start,
  s.surfer_id,
  coalesce(nullif(btrim(p.display_name), ''), 'BeachHero member') as display_name,
  s.eligible_minutes
from public.surfhero_monthly_standings s
join public.beaches b on b.id = s.beach_id
join public.profiles p on p.id = s.surfer_id
where b.is_public
  and s.eligible_minutes > 0;

grant select on public.surfhero_public_rankings to anon, authenticated;

create or replace view public.beachhero_public_rankings
with (security_invoker = false)
as
select
  l.photographer_id,
  coalesce(nullif(btrim(p.display_name), ''), 'BeachHero member') as display_name,
  date_trunc('month', l.capture_local_date)::date as month_start,
  count(*)::integer as connection_points
from public.beachhero_connection_ledger l
join public.profiles p on p.id = l.photographer_id
where l.status = 'active'
group by l.photographer_id, coalesce(nullif(btrim(p.display_name), ''), 'BeachHero member'), date_trunc('month', l.capture_local_date)::date;

grant select on public.beachhero_public_rankings to anon, authenticated;

comment on function public.handle_new_user() is
  'Creates a profile without email-derived display names; users choose a public name in onboarding.';
