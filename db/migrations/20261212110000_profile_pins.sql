-- HERO-16: Pinned clips on a public profile.
--
-- An owner can pin up to 3 of their own clips. A pin is only a pointer: it adds no copy and keeps
-- nothing once the clip goes. Rules:
--   * pinning needs an active account, the caller's own clip, published, not being deleted, not
--     expired, with a ready public copy;
--   * unpinning only ever removes the caller's own pin, whatever state the clip is in;
--   * readers see a pin only while the clip is publicly playable and the profile is visible, so a
--     hidden, deleting, expired or damaged clip drops out at once, before any cleanup runs;
--   * the row goes with its clip (expiry, owner deletion), and account deletion clears all pins.

create table beachhero_private.profile_pins (
  media_id uuid primary key references public.media (id) on delete cascade,
  account_id uuid not null references beachhero_private.accounts (id) on delete cascade,
  pinned_at timestamptz not null default pg_catalog.now()
);
create index profile_pins_account_idx on beachhero_private.profile_pins (account_id, pinned_at desc);
alter table beachhero_private.profile_pins enable row level security;
revoke all on beachhero_private.profile_pins from public, anon, authenticated, beachhero_media_reader;

create function beachhero_private.clip_pinnable(p_media_id uuid, p_owner uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.media m
    where m.id = p_media_id and m.owner_id = p_owner and m.kind = 'clip' and m.status = 'published'
      and m.deleting_at is null and m.expires_at > pg_catalog.now() and public.media_public_ready(m.id)
  );
$$;
revoke all on function beachhero_private.clip_pinnable(uuid, uuid) from public, anon, authenticated;

create function beachhero_private.clear_pins_on_account_deletion()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from beachhero_private.profile_pins where account_id = new.user_id;
  return new;
end;
$$;
revoke all on function beachhero_private.clear_pins_on_account_deletion() from public, anon, authenticated;
create trigger clear_pins_on_account_deletion
  after insert on public.account_deletions
  for each row execute function beachhero_private.clear_pins_on_account_deletion();

-- 'pinned', 'unpinned', 'limit' (already 3), 'unavailable' (not the caller's eligible clip) or 'inactive'.
create function public.set_clip_pin(p_media_id uuid, p_pinned boolean)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_account uuid := auth.uid();
begin
  if p_media_id is null or p_pinned is null then
    raise exception 'Clip and desired pin state are required' using errcode = '22023';
  end if;
  if v_account is null then return 'inactive'; end if;
  -- Exclusive per owner: account deletion waits, and two tabs cannot both take the third slot.
  perform pg_catalog.pg_advisory_xact_lock(public.media_owner_lock_key(v_account));
  if not beachhero_private.account_active(v_account) then return 'inactive'; end if;
  if not p_pinned then
    delete from beachhero_private.profile_pins where media_id = p_media_id and account_id = v_account;
    return 'unpinned';
  end if;
  perform 1 from public.media m where m.id = p_media_id for share;
  if not beachhero_private.clip_pinnable(p_media_id, v_account) then return 'unavailable'; end if;
  if exists (select 1 from beachhero_private.profile_pins where media_id = p_media_id) then return 'pinned'; end if;
  -- Stale pins (hidden, deleting, expired) no longer hold a slot.
  if (select pg_catalog.count(*) from beachhero_private.profile_pins pp
        where pp.account_id = v_account and beachhero_private.clip_pinnable(pp.media_id, v_account)) >= 3 then
    return 'limit';
  end if;
  delete from beachhero_private.profile_pins pp
    where pp.account_id = v_account and not beachhero_private.clip_pinnable(pp.media_id, v_account);
  insert into beachhero_private.profile_pins (media_id, account_id) values (p_media_id, v_account);
  return 'pinned';
end;
$$;
revoke all on function public.set_clip_pin(uuid, boolean) from public, anon, authenticated;
grant execute on function public.set_clip_pin(uuid, boolean) to authenticated;

-- Publicly playable pins for a visible profile, newest pin first.
create function public.profile_pins(p_username text)
returns table (id uuid, beach text, caption text, captured_on date, pinned_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select m.id, b.name, m.caption, m.captured_on, pp.pinned_at
  from public.profiles p
  join beachhero_private.profile_pins pp on pp.account_id = p.id
  join public.media m on m.id = pp.media_id
  join public.beaches b on b.id = m.beach_id
  where p.username = p_username and not p.public_profile_hidden and beachhero_private.account_active(p.id)
    and beachhero_private.clip_pinnable(m.id, p.id)
  order by pp.pinned_at desc, m.id desc
  limit 3;
$$;
revoke all on function public.profile_pins(text) from public, anon, authenticated;
grant execute on function public.profile_pins(text) to anon, authenticated;

-- The owner's own pin ids, including stale ones they may still unpin. Empty for anyone else.
create function public.own_clip_pins()
returns table (media_id uuid)
language sql stable security definer set search_path = '' as $$
  select pp.media_id from beachhero_private.profile_pins pp
  where pp.account_id = auth.uid() and beachhero_private.account_active(auth.uid());
$$;
revoke all on function public.own_clip_pins() from public, anon, authenticated;
grant execute on function public.own_clip_pins() to authenticated;
