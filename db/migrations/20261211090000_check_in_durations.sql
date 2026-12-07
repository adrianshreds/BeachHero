-- HERO-5: the person chooses how long a check-in lasts, in whole hours, per role:
-- surfing 1 to 4 hours, behind a camera 1 to 8. The limits are enforced here as well
-- as in the app, so a direct caller cannot pass the picker.
--
-- Additive and rollout-safe:
-- * Existing check-ins keep their expiry. Their new `hours` column stays null.
-- * The two-argument check_in_to_beach (the app before this change, during rollout
--   or after a rollback) keeps working with the operator's default lifetime (2 hours),
--   now capped at the role's maximum so it cannot outlast what the picker allows.
-- * New calls pass p_hours to the three-argument overload; it has no default, so a
--   two-argument call can never be ambiguous between the two.
-- Still one row per account, no position, and only the totals are visible to guests.

alter table beachhero_private.beach_check_ins
  add column hours smallint,
  add constraint beach_check_ins_hours_for_activity check (
    hours is null
    or (activity = 'surfing' and hours between 1 and 4)
    or (activity = 'filming' and hours between 1 and 8)
  );

create function beachhero_private.check_in_max_hours(p_activity text)
returns integer language sql immutable set search_path = '' as $$
  select case p_activity when 'surfing' then 4 when 'filming' then 8 end;
$$;
revoke all on function beachhero_private.check_in_max_hours(text) from public, anon, authenticated;

-- The one place a check-in is written. p_hours null means the legacy default lifetime.
create function beachhero_private.save_check_in(p_beach_id text, p_activity text, p_hours integer)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  v_account uuid := auth.uid();
  v_lifetime interval;
  v_expires timestamptz;
begin
  if v_account is null then
    raise exception 'Active account required' using errcode = '42501';
  end if;
  -- The deletion lock: a check-in cannot slip in behind an account deletion.
  perform pg_catalog.pg_advisory_xact_lock(public.media_owner_lock_key(v_account));
  if not beachhero_private.account_active(v_account) then
    raise exception 'Active account required' using errcode = '42501';
  end if;
  if p_activity is null or p_activity not in ('surfing', 'filming')
      or not exists (select 1 from public.beaches where id = p_beach_id) then
    raise exception 'Choose a listed beach and activity' using errcode = '22023';
  end if;
  if p_hours is null then
    select least(s.lifetime, pg_catalog.make_interval(hours => beachhero_private.check_in_max_hours(p_activity)))
      into v_lifetime from beachhero_private.check_in_settings s;
  elsif p_hours between 1 and beachhero_private.check_in_max_hours(p_activity) then
    v_lifetime := pg_catalog.make_interval(hours => p_hours);
  else
    raise exception 'Choose 1 to % hours for this activity', beachhero_private.check_in_max_hours(p_activity)
      using errcode = '22023';
  end if;

  -- Expired rows have no further use. Skip any another transaction holds.
  delete from beachhero_private.beach_check_ins c where c.account_id in (
    select account_id from beachhero_private.beach_check_ins
    where expires_at <= pg_catalog.statement_timestamp()
    for update skip locked
  );

  -- Each confirmation starts a new lifetime from now.
  insert into beachhero_private.beach_check_ins (account_id, beach_id, activity, expires_at, hours)
  values (v_account, p_beach_id, p_activity, pg_catalog.clock_timestamp() + v_lifetime, p_hours)
  on conflict (account_id) do update
    set beach_id = excluded.beach_id, activity = excluded.activity, expires_at = excluded.expires_at, hours = excluded.hours
  returning expires_at into v_expires;
  return v_expires;
end;
$$;
revoke all on function beachhero_private.save_check_in(text, text, integer) from public, anon, authenticated;

-- Legacy call: same name, arguments, result and grants as before.
create or replace function public.check_in_to_beach(p_beach_id text, p_activity text)
returns timestamptz language sql security definer set search_path = '' as $$
  select beachhero_private.save_check_in(p_beach_id, p_activity, null);
$$;

-- The picker's call: an explicit whole number of hours is required.
create function public.check_in_to_beach(p_beach_id text, p_activity text, p_hours integer)
returns timestamptz language plpgsql security definer set search_path = '' as $$
begin
  if p_hours is null then
    raise exception 'Choose how many hours' using errcode = '22023';
  end if;
  return beachhero_private.save_check_in(p_beach_id, p_activity, p_hours);
end;
$$;
revoke all on function public.check_in_to_beach(text, text, integer) from public, anon, authenticated;
grant execute on function public.check_in_to_beach(text, text, integer) to authenticated;
