-- HERO-34 and HERO-33 release gates, on top of 20261212120000 (public_profile, 8 arguments) and
-- 20261217000000 (the operator_* moderation functions). Forward-only; an app-only rollback keeps working.
--
-- 1. Capture activity (HERO-34). The 30-day profile activity counted and listed only clips, so a
--    photographer who posted photos saw "No clips posted". It now counts and lists every published
--    capture, photos and clips alike, that media_counts_toward_activity accepts. The one change is the
--    activity filter (no "m.kind = 'clip'"); the arguments, defaults, columns, JSON keys (day, clips,
--    playable, available, more, after), ordering, paging and grants are those of 20261212120000, so the
--    previous app release reads the same shape. Pins stay clips only (clip_pinnable is unchanged).
--
-- 2. beachhero_operator_moderator (HERO-33). A least-privilege NOLOGIN role for the automated moderation
--    run: schema usage on beachhero_private and EXECUTE on the seven operator_* functions, nothing else
--    (no table, sequence or other function privilege). It cannot log in and does not bypass row
--    security; an operator login is granted membership in it separately, outside the migrations.
--    db/provision-roles.sql is unchanged. Creating the role is idempotent; the grants are repeatable.
--    Recovery: "drop owned by beachhero_operator_moderator; drop role beachhero_operator_moderator;"
--    removes it again without touching any data.

create or replace function public.public_profile(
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
            where m.owner_id = p.id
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

do $$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'beachhero_operator_moderator') then
    create role beachhero_operator_moderator nologin nobypassrls;
  end if;
end $$;
grant usage on schema beachhero_private to beachhero_operator_moderator;
grant execute on function
  beachhero_private.operator_published_media(integer, timestamptz, uuid),
  beachhero_private.operator_hide_media(uuid, text, boolean),
  beachhero_private.operator_hidden_media_files(uuid),
  beachhero_private.operator_finish_hidden_media_relocation(uuid),
  beachhero_private.operator_unhide_media_check(uuid),
  beachhero_private.operator_unhide_media_files(uuid),
  beachhero_private.operator_finish_unhide_media(uuid, text)
  to beachhero_operator_moderator;
