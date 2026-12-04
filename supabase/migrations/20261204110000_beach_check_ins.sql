-- HERO-5: opt-in beach check-ins that expire. No position, accuracy or location
-- history is stored: only the beach and activity the person confirmed.
create table beachhero_private.check_in_settings (
  singleton boolean primary key default true check (singleton),
  -- Pilot default. An operator can change it; clients cannot.
  lifetime interval not null default interval '2 hours'
    check (lifetime between interval '15 minutes' and interval '12 hours')
);
insert into beachhero_private.check_in_settings default values;

-- The primary key allows one check-in per account, so repeats never add a count.
create table beachhero_private.beach_check_ins (
  account_id uuid primary key references beachhero_private.accounts(id) on delete cascade,
  beach_id text not null references public.beaches(id) on delete cascade,
  activity text not null check (activity in ('surfing', 'filming')),
  expires_at timestamptz not null
);
create index beach_check_ins_expiry_idx on beachhero_private.beach_check_ins (expires_at);

alter table beachhero_private.check_in_settings enable row level security;
alter table beachhero_private.beach_check_ins enable row level security;
revoke all on beachhero_private.check_in_settings, beachhero_private.beach_check_ins
  from public, anon, authenticated;

-- An account being deleted stops counting at once.
create function beachhero_private.clear_check_in_on_account_deletion()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from beachhero_private.beach_check_ins where account_id = new.user_id;
  return new;
end;
$$;
revoke all on function beachhero_private.clear_check_in_on_account_deletion() from public, anon, authenticated;
create trigger clear_check_in_on_account_deletion
  after insert on public.account_deletions
  for each row execute function beachhero_private.clear_check_in_on_account_deletion();

-- Guests see two totals for every beach and nothing about who is counted.
create function public.beach_activity()
returns table (beach_id text, surfing integer, filming integer, lifetime_minutes integer)
language sql stable security definer set search_path = '' as $$
  select b.id,
    (count(c.account_id) filter (where c.activity = 'surfing'))::integer,
    (count(c.account_id) filter (where c.activity = 'filming'))::integer,
    (select (extract(epoch from lifetime) / 60)::integer from beachhero_private.check_in_settings)
  from public.beaches b
  left join beachhero_private.beach_check_ins c
    on c.beach_id = b.id and c.expires_at > pg_catalog.statement_timestamp()
      and beachhero_private.account_active(c.account_id)
  group by b.id;
$$;

create function public.my_beach_check_in()
returns table (beach_id text, activity text, expires_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select c.beach_id, c.activity, c.expires_at
  from beachhero_private.beach_check_ins c
  where c.account_id = auth.uid() and c.expires_at > pg_catalog.statement_timestamp()
    and beachhero_private.account_active(c.account_id);
$$;

-- Checking in, changing activity, moving beach and renewing are one operation.
-- Each is a fresh confirmation, so each starts a new lifetime.
create function public.check_in_to_beach(p_beach_id text, p_activity text)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  v_account uuid := auth.uid();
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

  -- Expired rows have no further use. Skip any another transaction holds.
  delete from beachhero_private.beach_check_ins c where c.account_id in (
    select account_id from beachhero_private.beach_check_ins
    where expires_at <= pg_catalog.statement_timestamp()
    for update skip locked
  );

  insert into beachhero_private.beach_check_ins (account_id, beach_id, activity, expires_at)
  select v_account, p_beach_id, p_activity, pg_catalog.clock_timestamp() + lifetime
  from beachhero_private.check_in_settings
  on conflict (account_id) do update
    set beach_id = excluded.beach_id, activity = excluded.activity, expires_at = excluded.expires_at
  returning expires_at into v_expires;
  return v_expires;
end;
$$;

create function public.check_out_of_beach()
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_account uuid := auth.uid();
begin
  if v_account is null then
    raise exception 'Active account required' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(public.media_owner_lock_key(v_account));
  if not beachhero_private.account_active(v_account) then
    raise exception 'Active account required' using errcode = '42501';
  end if;
  delete from beachhero_private.beach_check_ins where account_id = v_account;
end;
$$;

revoke all on function public.beach_activity(), public.my_beach_check_in(),
  public.check_in_to_beach(text, text), public.check_out_of_beach()
  from public, anon, authenticated;
grant execute on function public.beach_activity() to anon, authenticated;
grant execute on function public.my_beach_check_in(), public.check_in_to_beach(text, text),
  public.check_out_of_beach() to authenticated;
