-- HERO-3 read-side fallback: a capture is publicly listed only while it has a
-- validated public rendition.
--
-- A published capture without one (legacy, or its rendition object is missing,
-- replaced, resized or malformed) cannot be played or downloaded, so guest-facing
-- lists, counts and rankings must not offer it either. Eligibility is the same
-- projection public delivery uses: public.published_media_rendition().
--
-- Only visibility changes. Nothing is deleted or rewritten, the legacy id, date
-- and credit stay, and owners and moderators still read their own rows through
-- the owner and moderator policies (private recovery).

-- ---------------------------------------------------------------------------
-- Narrow readiness projection: one boolean, no path, revision or reason.
-- Hidden, deleted, unknown, legacy and damaged all answer false, so the answer
-- alone cannot tell a visitor which of them applies.
-- ---------------------------------------------------------------------------
create function public.media_public_ready(p_media_id uuid)
returns boolean
language sql stable security definer set search_path = '' cost 50 as $$
  select exists (select 1 from public.published_media_rendition(p_media_id));
$$;
revoke all on function public.media_public_ready(uuid) from public, anon, authenticated;
grant execute on function public.media_public_ready(uuid) to anon, authenticated;

-- Public row visibility. Owners and moderators keep their own policies.
alter policy media_select_published on public.media
  using (status = 'published' and deleting_at is null and public.media_public_ready(id));

-- ---------------------------------------------------------------------------
-- Public lists. Filtered before ordering and limits, for every audience, so an
-- owner or moderator session sees the same public list a guest does.
-- ---------------------------------------------------------------------------
create function public.public_gallery(p_beach_id text, p_date date, p_limit integer default 200)
returns table (id uuid, kind text, caption text)
language sql stable security definer set search_path = '' as $$
  select m.id, m.kind, m.caption
  from public.media m
  where m.status = 'published' and m.deleting_at is null
    and m.beach_id = p_beach_id and m.captured_on = p_date
    and public.media_public_ready(m.id)
  order by m.published_at desc, m.id desc
  limit least(greatest(coalesce(p_limit, 200), 1), 200);
$$;

create function public.latest_public_captures(p_limit integer default 6)
returns table (id uuid, kind text, caption text, captured_on date, beach_name text)
language sql stable security definer set search_path = '' as $$
  select m.id, m.kind, m.caption, m.captured_on, b.name
  from public.media m join public.beaches b on b.id = m.beach_id
  where m.status = 'published' and m.deleting_at is null
    and public.media_public_ready(m.id)
  order by m.captured_on desc, m.published_at desc, m.id desc
  limit least(greatest(coalesce(p_limit, 6), 1), 50);
$$;

-- Rankings: not-ready captures are removed before the winner is chosen, so a
-- not-ready capture with more reactions never hides a ready one.
create or replace function public.landing_weekly_clips()
returns table (beach_id text, media_id uuid, shaka_count bigint)
language sql stable security definer set search_path = '' as $$
  select distinct on (m.beach_id) m.beach_id, m.id, count(*)
  from public.media m
  join beachhero_private.shaka_reactions r on r.media_id = m.id
  where m.kind = 'clip' and m.status = 'published' and m.deleting_at is null
    and r.reacted_at >= pg_catalog.statement_timestamp() - interval '168 hours'
    and r.reacted_at <= pg_catalog.statement_timestamp()
    and public.media_public_ready(m.id)
  group by m.beach_id, m.id
  order by m.beach_id, count(*) desc, m.published_at desc, m.id asc;
$$;

create or replace function public.beach_shaka_highlight(p_beach_id text)
returns table (media_id uuid, shaka_count bigint)
language sql stable security definer set search_path = '' as $$
  select m.id, count(*)
  from public.media m
  join beachhero_private.shaka_reactions r on r.media_id = m.id
  where m.beach_id = p_beach_id and m.status = 'published' and m.deleting_at is null
    and r.reacted_at >= pg_catalog.statement_timestamp() - interval '12 hours'
    and r.reacted_at <= pg_catalog.statement_timestamp()
    and public.media_public_ready(m.id)
  group by m.id
  order by count(*) desc, m.published_at desc, m.id asc
  limit 1;
$$;

-- Public credit and counts belong to a capture people can actually open.
create or replace function public.capture_profile_credit(p_media_id uuid)
returns table (username text, avatar_version uuid)
language sql stable security definer set search_path = '' as $$
  select p.username, a.version
  from public.media m join public.profiles p on p.id = m.owner_id
  left join beachhero_private.profile_avatars a on a.account_id = p.id
  where m.id = p_media_id and m.status = 'published' and m.deleting_at is null
    and p.username is not null and not p.public_profile_hidden and beachhero_private.account_active(p.id)
    and public.media_public_ready(m.id);
$$;

create or replace function public.capture_shakas(p_media_id uuid)
returns table (shaka_count bigint, viewer_has_shaka boolean)
language sql stable security definer set search_path = '' as $$
  select count(r.media_id), coalesce(bool_or(r.account_id = auth.uid()), false)
  from public.media m
  left join beachhero_private.shaka_reactions r on r.media_id = m.id
  where m.id = p_media_id and m.status = 'published' and m.deleting_at is null
    and public.media_public_ready(m.id)
  group by m.id;
$$;

-- Same signature and return type as 20261206100000. The capture list is
-- filtered before the cursor and the 25-row page limit, so a page is never
-- short because of not-ready captures and the cursor never lands on one.
create or replace function public.public_profile(
  p_username text, p_before_date date default null, p_before_time timestamptz default null,
  p_before_id uuid default null, p_credit_capture uuid default null
)
returns table (username text, bio text, avatar_version uuid, captures jsonb, instagram text)
language sql stable security definer set search_path = '' as $$
  select p.username, p.bio, a.version, coalesce((
    select pg_catalog.jsonb_agg(c order by c.captured_on desc, c.published_at desc, c.id desc)
    from (
      select m.id, m.kind, m.caption, b.name as beach, m.captured_on, m.published_at
      from public.media m join public.beaches b on b.id = m.beach_id
      where m.owner_id = p.id and m.status = 'published' and m.deleting_at is null
        and public.media_public_ready(m.id)
        and ((p_before_date is null and p_before_time is null and p_before_id is null)
          or (m.captured_on, m.published_at, m.id) < (p_before_date, p_before_time, p_before_id))
      order by m.captured_on desc, m.published_at desc, m.id desc
      limit 25
    ) c
  ), '[]'::jsonb),
  -- Shown with the profile, so never from a hidden, inactive or deleting one.
  p.instagram_handle
  from public.profiles p left join beachhero_private.profile_avatars a on a.account_id = p.id
  where p.username = p_username and not p.public_profile_hidden and beachhero_private.account_active(p.id)
    and (p_credit_capture is null or exists (
      select 1 from public.media m where m.id = p_credit_capture and m.owner_id = p.id
        and m.status = 'published' and m.deleting_at is null and public.media_public_ready(m.id)
    ));
$$;

revoke all on function public.public_gallery(text, date, integer), public.latest_public_captures(integer)
  from public, anon, authenticated;
grant execute on function public.public_gallery(text, date, integer), public.latest_public_captures(integer)
  to anon, authenticated;
