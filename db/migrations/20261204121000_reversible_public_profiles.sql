-- Preserve existing opt-ins. Hiding reserves the username and keeps the
-- owner's settings, avatar and captures so the profile can be restored.
alter table public.profiles add column public_profile_hidden boolean not null default false;

create function public.set_public_profile_hidden(p_hidden boolean)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
begin
  if v_owner is null then return 'inactive'; end if;
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(v_owner));
  if not beachhero_private.account_active(v_owner) then return 'inactive'; end if;
  if p_hidden is null then return 'invalid'; end if;

  update public.profiles set public_profile_hidden = p_hidden
  where id = v_owner and username is not null;
  return case when found then 'saved' else 'username_required' end;
end;
$$;

drop function public.own_public_profile();
drop function public.public_profile(text, date, timestamptz, uuid);

create function public.own_public_profile()
returns table (username text, bio text, avatar_version uuid, hidden boolean)
language sql stable security definer set search_path = '' as $$
  select p.username, p.bio, a.version, p.public_profile_hidden
  from public.profiles p left join beachhero_private.profile_avatars a on a.account_id = p.id
  where p.id = auth.uid() and beachhero_private.account_active(p.id);
$$;

create or replace function public.capture_profile_credit(p_media_id uuid)
returns table (username text, avatar_version uuid)
language sql stable security definer set search_path = '' as $$
  select p.username, a.version
  from public.media m join public.profiles p on p.id = m.owner_id
  left join beachhero_private.profile_avatars a on a.account_id = p.id
  where m.id = p_media_id and m.status = 'published' and m.deleting_at is null
    and p.username is not null and not p.public_profile_hidden and beachhero_private.account_active(p.id);
$$;

-- Read the profile and its feed in one snapshot. A concurrent rename and
-- reclaim cannot pair one account's profile with another account's captures.
create function public.public_profile(
  p_username text, p_before_date date default null, p_before_time timestamptz default null,
  p_before_id uuid default null, p_credit_capture uuid default null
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
  where p.username = p_username and not p.public_profile_hidden and beachhero_private.account_active(p.id)
    and (p_credit_capture is null or exists (
      select 1 from public.media m where m.id = p_credit_capture and m.owner_id = p.id
        and m.status = 'published' and m.deleting_at is null
    ));
$$;

create or replace function public.public_profile_avatar(p_username text, p_version uuid)
returns text language sql stable security definer set search_path = '' as $$
  select pg_catalog.encode(a.webp, 'base64')
  from public.profiles p join beachhero_private.profile_avatars a on a.account_id = p.id
  where p.username = p_username and a.version = p_version
    and not p.public_profile_hidden and beachhero_private.account_active(p.id);
$$;

-- Credit links may carry a capture ID. A stale link cannot resolve to
-- a new holder of the username or to the former owner of a withdrawn capture.
revoke all on function public.set_public_profile_hidden(boolean), public.own_public_profile()
  from public, anon, authenticated;
grant execute on function public.set_public_profile_hidden(boolean), public.own_public_profile() to authenticated;

revoke all on function public.public_profile(text, date, timestamptz, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.public_profile(text, date, timestamptz, uuid, uuid) to anon, authenticated;
