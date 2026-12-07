-- Public profiles are opt-in. Existing accounts and identities have no username
-- until their owner saves one. Never read or derive a value from auth email.
alter table public.profiles
  add column username text unique,
  add column bio text,
  add constraint profile_username_valid check (
    username is null or (
      username collate pg_catalog."C" ~ '^[a-z][a-z0-9_]{2,29}$'
      and username not in ('admin', 'administrator', 'beachhero', 'moderator', 'mod', 'support', 'help', 'official', 'root', 'system')
    )
  ),
  add constraint profile_bio_valid check (
    bio is null or (username is not null and pg_catalog.char_length(bio) between 1 and 280)
  );

-- One small, server-rendered WebP per profile. Replacement is a row update
-- and account deletion cascades, with no separate object to clean up.
create table beachhero_private.profile_avatars (
  account_id uuid primary key references public.profiles(id) on delete cascade,
  version uuid not null default pg_catalog.gen_random_uuid(),
  webp bytea not null check (pg_catalog.octet_length(webp) between 12 and 100000)
);
revoke all on beachhero_private.profile_avatars from public, anon, authenticated;

create index media_public_profile_idx on public.media (owner_id, captured_on desc, published_at desc, id desc)
  where status = 'published' and deleting_at is null;

create function public.save_public_profile(p_username text, p_bio text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_username text := pg_catalog.btrim(p_username);
  v_bio text := nullif(pg_catalog.btrim(pg_catalog.replace(pg_catalog.replace(p_bio, E'\r\n', E'\n'), E'\r', E'\n'), E' \t\n'), '');
begin
  if v_owner is null then return 'inactive'; end if;
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(v_owner));
  if not beachhero_private.account_active(v_owner) then return 'inactive'; end if;

  if v_username is null or v_username collate pg_catalog."C" !~ '^[A-Za-z][A-Za-z0-9_]{2,29}$' then
    return 'invalid';
  end if;
  v_username := pg_catalog.lower(v_username collate pg_catalog."C");
  if v_username in ('admin', 'administrator', 'beachhero', 'moderator', 'mod', 'support', 'help', 'official', 'root', 'system') then
    return 'reserved';
  end if;
  if pg_catalog.char_length(v_bio) > 280 then return 'bio_invalid'; end if;

  update public.profiles set username = v_username, bio = v_bio where id = v_owner;
  return case when found then 'saved' else 'inactive' end;
exception when unique_violation then
  return 'taken';
end;
$$;

create function public.own_public_profile()
returns table (username text, bio text, avatar_version uuid)
language sql stable security definer set search_path = '' as $$
  select p.username, p.bio, a.version
  from public.profiles p left join beachhero_private.profile_avatars a on a.account_id = p.id
  where p.id = auth.uid() and beachhero_private.account_active(p.id);
$$;

create function public.capture_profile_credit(p_media_id uuid)
returns table (username text, avatar_version uuid)
language sql stable security definer set search_path = '' as $$
  select p.username, a.version
  from public.media m join public.profiles p on p.id = m.owner_id
  left join beachhero_private.profile_avatars a on a.account_id = p.id
  where m.id = p_media_id and m.status = 'published' and m.deleting_at is null
    and p.username is not null and beachhero_private.account_active(p.id);
$$;

-- Read the profile and its feed in one snapshot. A concurrent rename and
-- reclaim cannot pair one account's profile with another account's captures.
create function public.public_profile(
  p_username text, p_before_date date default null, p_before_time timestamptz default null,
  p_before_id uuid default null
)
returns table (username text, bio text, avatar_version uuid, captures jsonb)
language sql stable security definer set search_path = '' as $$
  select p.username, p.bio, a.version, coalesce((
    select pg_catalog.jsonb_agg(c order by c.captured_on desc, c.published_at desc, c.id desc)
    from (
      select m.id, m.kind, m.caption, b.name as beach, m.captured_on, m.published_at
      from public.media m join public.beaches b on b.id = m.beach_id
      where m.owner_id = p.id and m.status = 'published' and m.deleting_at is null
        and ((p_before_date is null and p_before_time is null and p_before_id is null)
          or (m.captured_on, m.published_at, m.id) < (p_before_date, p_before_time, p_before_id))
      order by m.captured_on desc, m.published_at desc, m.id desc
      limit 25
    ) c
  ), '[]'::jsonb)
  from public.profiles p left join beachhero_private.profile_avatars a on a.account_id = p.id
  where p.username = p_username and beachhero_private.account_active(p.id);
$$;

create function public.public_profile_avatar(p_username text, p_version uuid)
returns text language sql stable security definer set search_path = '' as $$
  select pg_catalog.encode(a.webp, 'base64')
  from public.profiles p join beachhero_private.profile_avatars a on a.account_id = p.id
  where p.username = p_username and a.version = p_version and beachhero_private.account_active(p.id);
$$;

create role beachhero_profile_avatar_writer nologin nobypassrls;

create function beachhero_private.write_profile_avatar(p_subject text, p_webp bytea)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := beachhero_private.active_better_auth_account('urn:beachhero:identity:better-auth:primary', p_subject);
  v_username text;
  v_version uuid;
begin
  if v_owner is null then return 'inactive'; end if;
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(v_owner));
  if not beachhero_private.account_active(v_owner) then return 'inactive'; end if;
  select username into v_username from public.profiles where id = v_owner for update;
  if v_username is null then return 'username_required'; end if;

  if p_webp is null then
    delete from beachhero_private.profile_avatars where account_id = v_owner;
    return 'removed';
  end if;
  insert into beachhero_private.profile_avatars (account_id, webp) values (v_owner, p_webp)
    on conflict (account_id) do update set webp = excluded.webp, version = excluded.version
    returning version into v_version;
  return v_version::text;
end;
$$;

revoke all on function public.save_public_profile(text, text), public.own_public_profile() from public, anon, authenticated;
grant execute on function public.save_public_profile(text, text), public.own_public_profile() to authenticated;

revoke all on function public.public_profile(text, date, timestamptz, uuid), public.capture_profile_credit(uuid),
  public.public_profile_avatar(text, uuid)
  from public, anon, authenticated;
grant execute on function public.public_profile(text, date, timestamptz, uuid), public.capture_profile_credit(uuid),
  public.public_profile_avatar(text, uuid)
  to anon, authenticated;

revoke all on function beachhero_private.write_profile_avatar(text, bytea) from public, anon, authenticated;
grant usage on schema beachhero_private to beachhero_profile_avatar_writer;
grant execute on function beachhero_private.write_profile_avatar(text, bytea) to beachhero_profile_avatar_writer;

do $$ begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'bh_better_auth_app') then
    grant beachhero_profile_avatar_writer to bh_better_auth_app;
  end if;
end $$;
