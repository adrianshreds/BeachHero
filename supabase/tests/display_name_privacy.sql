-- HERO-6: email local-part must not become a public display name.
--
--   PGPASSWORD=postgres psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/tests/display_name_privacy.sql

create extension if not exists pgcrypto;

do $$
declare
  uid uuid := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaa99';
  published text;
begin
  delete from auth.users where id = uid;

  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at
  ) values (
    uid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    'secretuser@example.test', crypt('x', gen_salt('bf')), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
  );

  if exists (
    select 1 from public.profiles
    where id = uid and lower(coalesce(display_name, '')) = 'secretuser'
  ) then
    raise exception 'display_name must not default to email local-part';
  end if;

  -- Simulate ranking eligibility without a chosen name
  insert into public.user_roles (user_id, role) values (uid, 'surfer')
  on conflict do nothing;

  -- HERO-19: SQL fixtures are treated as pilot-confirmed adults.
  update public.profiles
  set adult_confirmed_at = now()
  where id in (uid)
    and adult_confirmed_at is null;

  insert into public.surfhero_monthly_standings (
    beach_id, month_start, surfer_id, eligible_minutes
  )
  select id, date_trunc('month', current_date)::date, uid, 60
  from public.beaches where slug = 'rincon'
  on conflict (beach_id, month_start, surfer_id)
  do update set eligible_minutes = excluded.eligible_minutes;

  select display_name into published
  from public.surfhero_public_rankings
  where beach_slug = 'rincon'
    and month_start = date_trunc('month', current_date)::date
    and eligible_minutes = 60
  limit 1;

  if published is null or lower(published) = 'secretuser' then
    raise exception 'public rankings must not expose email local-part (got %)', published;
  end if;

  if published is distinct from 'BeachHero member' then
    raise exception 'expected neutral public placeholder, got %', published;
  end if;

  raise notice 'HERO-6 display_name privacy checks passed';
end $$;
