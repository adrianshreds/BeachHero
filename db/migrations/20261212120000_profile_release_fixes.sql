-- HERO-16 release fixes, on top of 20261212100000 (Lifetime Shakas, clip activity) and 20261212110000 (pins).
--
-- 1. (The deletion cause, media_deletion_causes, is created in 20261212100000 together with the archive
--    step, so the owner-deletion rule holds from the first migration that can archive.)
-- 2. Clip activity pages. A day used to list at most 20 playable clips and call the rest "no longer
--    available". Each day now reports how many of its clips are playable, and one selected day can be
--    paged 20 at a time with a (published_at, id) cursor, so every playable clip is reachable.
-- 3. One snapshot per profile. Pins, the viewer-owns-this-profile flag and the owner's pin ids now come
--    from public_profile itself, keyed by the selected profile's account id in the same snapshot as its
--    name, bio and captures. A rename between separate reads can no longer pair one profile with another
--    account's pins or owner controls. profile_pins and own_clip_pins stay for the previous app release.

-- public_profile: the old arguments keep their names and defaults (the previous release calls them by
-- name); three new optional ones page one activity day. New columns: pins, viewer_owns, owner_pins.
--   activity: one entry per day with clips: clips (counted), playable (publicly playable now), available
--     (up to 20 playable, newest first, after the cursor on the selected day), more (playable clips remain
--     after these) and after (this list starts after a cursor).
--   pins: up to 3 publicly playable pins, newest pin first.
--   viewer_owns: the signed-in viewer is this profile's account.
--   owner_pins: every pin id of the profile (stale ones too, so they can be unpinned), only for its owner.
drop function public.public_profile(text, date, timestamptz, uuid, uuid);
create function public.public_profile(
  p_username text, p_before_date date default null, p_before_time timestamptz default null,
  p_before_id uuid default null, p_credit_capture uuid default null,
  p_activity_day date default null, p_activity_before_time timestamptz default null,
  p_activity_before_id uuid default null
)
returns table (username text, bio text, avatar_version uuid, captures jsonb, instagram text,
  lifetime_shakas bigint, activity_today date, activity jsonb, pins jsonb, viewer_owns boolean, owner_pins jsonb)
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
  p.instagram_handle,
  (coalesce((select x.shakas from beachhero_private.profile_shaka_archive x where x.account_id = p.id), 0)
    + (select count(*) from public.media m
        join beachhero_private.shaka_reactions s on s.media_id = m.id
        where m.owner_id = p.id
          and beachhero_private.media_counts_toward_activity(m.status, m.deleting_at, m.published_at, m.expires_at, m.id))
  )::bigint,
  t.today,
  coalesce((
    select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('day', g.day, 'clips', g.clips, 'playable', g.playable,
             'available', g.available, 'more', g.more, 'after', coalesce(g.day = t.paged_day, false)) order by g.day)
    from (
      select k.day, count(*)::integer as clips, (count(*) filter (where k.ready))::integer as playable,
        coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'id', k.id, 'beach', k.beach, 'caption', k.caption, 'captured_on', k.captured_on,
            'published_at', k.published_at)
            order by k.published_at desc, k.id desc) filter (where k.listed and k.rank <= 20), '[]'::jsonb) as available,
        count(*) filter (where k.listed and k.rank > 20) > 0 as more
      from (
        select l.*, pg_catalog.row_number() over (partition by l.day, l.listed order by l.published_at desc, l.id desc) as rank
        from (
          select m.id, b.name as beach, m.caption, m.captured_on, m.published_at, r.day, r.ready,
                 r.ready and (r.day is distinct from t.paged_day
                   or (m.published_at, m.id) < (p_activity_before_time, p_activity_before_id)) as listed
            from public.media m
            join public.beaches b on b.id = m.beach_id
            cross join lateral (select beachhero_private.activity_day(m.published_at) as day,
                                       public.media_public_ready(m.id) as ready) r
            where m.owner_id = p.id and m.kind = 'clip'
              and m.published_at >= ((t.today - 29)::timestamp at time zone 'America/Costa_Rica')
              and beachhero_private.media_counts_toward_activity(m.status, m.deleting_at, m.published_at, m.expires_at, m.id)
              and r.day between t.today - 29 and t.today
        ) l
      ) k
      group by k.day
    ) g
  ), '[]'::jsonb),
  coalesce((
    select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'id', q.id, 'beach', q.beach, 'caption', q.caption, 'captured_on', q.captured_on)
             order by q.pinned_at desc, q.id desc)
    from (
      select m.id, b.name as beach, m.caption, m.captured_on, pp.pinned_at
      from beachhero_private.profile_pins pp
      join public.media m on m.id = pp.media_id
      join public.beaches b on b.id = m.beach_id
      where pp.account_id = p.id and beachhero_private.clip_pinnable(m.id, p.id)
      order by pp.pinned_at desc, m.id desc
      limit 3
    ) q
  ), '[]'::jsonb),
  coalesce(p.id = auth.uid(), false),
  case when p.id = auth.uid() then coalesce((
    select pg_catalog.jsonb_agg(pp.media_id order by pp.pinned_at desc, pp.media_id desc)
    from beachhero_private.profile_pins pp where pp.account_id = p.id
  ), '[]'::jsonb) end
  from public.profiles p
  left join beachhero_private.profile_avatars a on a.account_id = p.id
  cross join lateral (
    select (pg_catalog.now() at time zone 'America/Costa_Rica')::date as today,
           case when p_activity_before_time is not null and p_activity_before_id is not null
                then p_activity_day end as paged_day
  ) t
  where p.username = p_username and not p.public_profile_hidden and beachhero_private.account_active(p.id)
    and (p_credit_capture is null or exists (
      select 1 from public.media m where m.id = p_credit_capture and m.owner_id = p.id
        and m.status = 'published' and m.deleting_at is null and public.media_public_ready(m.id)
    ));
$$;
revoke all on function public.public_profile(text, date, timestamptz, uuid, uuid, date, timestamptz, uuid)
  from public, anon, authenticated;
grant execute on function public.public_profile(text, date, timestamptz, uuid, uuid, date, timestamptz, uuid)
  to anon, authenticated;
