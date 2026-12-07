-- HERO-3 read-side fallback: published captures without a validated public
-- rendition (legacy, or damaged / stale / missing object) are not listed, counted
-- or ranked for anyone, before ordering and limits; the id still answers
-- "being prepared"; owners and moderators keep private recovery.
-- Run via scaled_back_mvp.sql (uses pg_temp.bh_ready from ready_fixture.sql).
-- Synthetic fixtures only; one transaction, rolled back.
begin;

insert into public.beaches (id, name) values ('readiness-test', 'Readiness test beach');
insert into auth.users (id, aud, role, email) values
  ('61400000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'ready-owner@example.test'),
  ('61400000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'ready-voter-a@example.test'),
  ('61400000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'ready-voter-b@example.test'),
  ('61400000-0000-4000-8000-000000000004', 'authenticated', 'authenticated', 'ready-voter-c@example.test'),
  ('61400000-0000-4000-8000-000000000005', 'authenticated', 'authenticated', 'ready-moderator@example.test');
update public.profiles set is_moderator = true where id = '61400000-0000-4000-8000-000000000005';
update public.profiles set username = 'ready_surfer' where id = '61400000-0000-4000-8000-000000000001';

-- r_* ready; n_clip legacy (no rendition); n_size, n_rev, n_obj damaged renditions;
-- hid hidden; gone deleting. n_* are newer and higher-ranked than the r_* ones.
insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at,
  hidden_at, hidden_reason, deleting_at)
select id::uuid, '61400000-0000-4000-8000-000000000001', 'readiness-test', date '2026-11-20', kind,
  case when kind = 'clip' then 'video/mp4' else 'image/jpeg' end,
  '61400000-0000-4000-8000-000000000001/' || id || case when kind = 'clip' then '.mp4' else '.jpg' end,
  state, published_at, case when state = 'hidden' then now() end,
  case when state = 'hidden' then 'Synthetic hidden' end, case when deleting then now() end
from (values
  ('61400000-0000-4000-8001-000000000001', 'photo', 'published', now() - interval '5 days', false),
  ('61400000-0000-4000-8001-000000000002', 'clip',  'published', now() - interval '4 days', false),
  ('61400000-0000-4000-8001-000000000003', 'clip',  'published', now() - interval '1 day', false),
  ('61400000-0000-4000-8001-000000000004', 'photo', 'published', now() - interval '3 hours', false),
  ('61400000-0000-4000-8001-000000000005', 'photo', 'published', now() - interval '2 hours', false),
  ('61400000-0000-4000-8001-000000000006', 'photo', 'published', now() - interval '1 hour', false),
  ('61400000-0000-4000-8001-000000000007', 'photo', 'hidden',    now() - interval '1 day', false),
  ('61400000-0000-4000-8001-000000000008', 'photo', 'published', now() - interval '1 day', true)
) as fixtures(id, kind, state, published_at, deleting);

-- Older ready captures on another date, to prove a profile page is not short.
insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at)
select id, '61400000-0000-4000-8000-000000000001',
  'readiness-test', date '2026-10-01', 'photo', 'image/jpeg',
  '61400000-0000-4000-8000-000000000001/' || id || '.jpg', 'published', now() - interval '30 days' - n * interval '1 minute'
from (select n, ('61400000-0000-4000-8002-' || lpad(n::text, 12, '0'))::uuid as id from generate_series(1, 26) n) bulk;

select pg_temp.bh_ready(id) from public.media
  where id::text like '61400000-0000-4000-8001-00000000000%' and id::text not like '%0003' and id::text not like '%0004'
    and id::text not like '%0005' and id::text not like '%0006' and status <> 'draft';
select pg_temp.bh_ready(id) from public.media where id::text like '61400000-0000-4000-8002-%';
-- Damaged renditions: size differs from the validated size, revision changed, object missing.
select pg_temp.bh_ready('61400000-0000-4000-8001-000000000004');
select pg_temp.bh_ready('61400000-0000-4000-8001-000000000005');
select pg_temp.bh_ready('61400000-0000-4000-8001-000000000006');
update storage.objects set metadata = metadata || '{"size": 101}'::jsonb
  where id = (select object_id from beachhero_private.media_renditions where media_id = '61400000-0000-4000-8001-000000000004');
update storage.objects set version = 'replaced-revision'
  where id = (select object_id from beachhero_private.media_renditions where media_id = '61400000-0000-4000-8001-000000000005');
update storage.objects set name = name || '.missing'
  where id = (select object_id from beachhero_private.media_renditions where media_id = '61400000-0000-4000-8001-000000000006');

-- Reactions in the last hour: every not-ready capture outranks its ready peer.
insert into beachhero_private.shaka_reactions (account_id, media_id, reacted_at)
select v::uuid, m::uuid, now() - interval '30 minutes' from (values
  ('61400000-0000-4000-8000-000000000002', '61400000-0000-4000-8001-000000000003'),
  ('61400000-0000-4000-8000-000000000003', '61400000-0000-4000-8001-000000000003'),
  ('61400000-0000-4000-8000-000000000004', '61400000-0000-4000-8001-000000000003'),
  ('61400000-0000-4000-8000-000000000002', '61400000-0000-4000-8001-000000000002'),
  ('61400000-0000-4000-8000-000000000002', '61400000-0000-4000-8001-000000000004'),
  ('61400000-0000-4000-8000-000000000003', '61400000-0000-4000-8001-000000000004'),
  ('61400000-0000-4000-8000-000000000004', '61400000-0000-4000-8001-000000000004'),
  ('61400000-0000-4000-8000-000000000002', '61400000-0000-4000-8001-000000000001')
) as r(v, m);

-- ---------------------------------------------------------------------------
-- Readiness itself: only the two ready captures. Hidden, deleting, draft-like,
-- legacy, damaged and unknown all answer the same way.
-- ---------------------------------------------------------------------------
do $$ begin
  if not public.media_public_ready('61400000-0000-4000-8001-000000000001')
     or not public.media_public_ready('61400000-0000-4000-8001-000000000002') then
    raise exception 'FAIL: ready captures are not ready';
  end if;
  if public.media_public_ready('61400000-0000-4000-8001-000000000003')
     or public.media_public_ready('61400000-0000-4000-8001-000000000004')
     or public.media_public_ready('61400000-0000-4000-8001-000000000005')
     or public.media_public_ready('61400000-0000-4000-8001-000000000006')
     or public.media_public_ready('61400000-0000-4000-8001-000000000007')
     or public.media_public_ready('61400000-0000-4000-8001-000000000008')
     or public.media_public_ready('61400000-0000-4000-8001-0000000000ff') then
    raise exception 'FAIL: legacy, damaged, hidden, deleting or unknown capture counted as ready';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Guest-facing reads, as a guest, a signed-in non-owner, the owner and a
-- moderator. Every public list and ranking is identical for all four.
-- ---------------------------------------------------------------------------
create function public.bh_assert_public_views(p_moderator boolean default false) returns void language plpgsql as $$
declare
  ready_ids constant uuid[] := array['61400000-0000-4000-8001-000000000001', '61400000-0000-4000-8001-000000000002']::uuid[];
  g uuid[];
  prof jsonb;
  more jsonb;
begin
  -- Gallery list: filtered before the limit, newest ready first.
  select array_agg(id order by ord) into g from (select id, row_number() over () ord from public.public_gallery('readiness-test', date '2026-11-20', 200)) q;
  if g is distinct from array['61400000-0000-4000-8001-000000000002', '61400000-0000-4000-8001-000000000001']::uuid[] then
    raise exception 'FAIL: gallery lists a not-ready capture or the wrong order: %', g;
  end if;
  if (select count(*) from public.public_gallery('readiness-test', date '2026-11-20', 200)) <> 2 then
    raise exception 'FAIL: gallery count includes not-ready captures';
  end if;
  if (select id from public.public_gallery('readiness-test', date '2026-11-20', 1)) is distinct from '61400000-0000-4000-8001-000000000002' then
    raise exception 'FAIL: a newer not-ready capture used up the gallery limit';
  end if;
  -- Homepage latest: not-ready captures newer than ready ones are skipped before the limit.
  if (select array_agg(q.id order by q.ord) from (select id, row_number() over () ord
        from public.latest_public_captures(2)) q) is distinct from array[ready_ids[2], ready_ids[1]] then
    raise exception 'FAIL: latest captures include a not-ready capture';
  end if;
  -- Seven-day winner and 12-hour highlight skip the higher-ranked not-ready capture.
  if (select media_id from public.landing_weekly_clips() where beach_id = 'readiness-test') is distinct from ready_ids[2]
     or (select shaka_count from public.landing_weekly_clips() where beach_id = 'readiness-test') <> 1 then
    raise exception 'FAIL: weekly winner is a not-ready capture';
  end if;
  if (select media_id from public.beach_shaka_highlight('readiness-test')) is distinct from ready_ids[2] then
    raise exception 'FAIL: 12-hour highlight is a not-ready capture';
  end if;
  -- Profile capture list: not-ready skipped before cursor and page limit.
  select captures into prof from public.public_profile('ready_surfer');
  if jsonb_array_length(prof) <> 25
     or exists (select 1 from jsonb_array_elements(prof) e where (e->>'id')::uuid not in (select id from public.media where id::text like '61400000-0000-4000-8%' and status = 'published' and deleting_at is null and public.media_public_ready(id))) then
    raise exception 'FAIL: profile page is short or lists a not-ready capture (% rows)', jsonb_array_length(prof);
  end if;
  select captures into more from public.public_profile('ready_surfer',
    (prof->24->>'captured_on')::date, (prof->24->>'published_at')::timestamptz, (prof->24->>'id')::uuid);
  if jsonb_array_length(more) <> 3 then raise exception 'FAIL: second profile page has % rows', jsonb_array_length(more); end if;
  -- Credit and reactions only for an openable capture; the visible profile's credit stays.
  if (select username from public.capture_profile_credit(ready_ids[1])) is distinct from 'ready_surfer' then
    raise exception 'FAIL: public credit for a ready capture was lost';
  end if;
  if exists (select from public.capture_profile_credit('61400000-0000-4000-8001-000000000003'))
     or exists (select from public.capture_profile_credit('61400000-0000-4000-8001-000000000004'))
     or exists (select from public.capture_shakas('61400000-0000-4000-8001-000000000003')) then
    raise exception 'FAIL: credit or reactions disclosed for a not-ready capture';
  end if;
  if exists (select from public.public_profile('ready_surfer', null, null, null, '61400000-0000-4000-8001-000000000003')) then
    raise exception 'FAIL: profile confirmed a not-ready credit capture';
  end if;
  -- The id is still a public link: "preparing" for not-ready, nothing for hidden, deleting and unknown.
  if (select count(*) from public.media_delivery_target('61400000-0000-4000-8001-000000000003')
        where state = 'preparing' and audience = 'public' and private_path is null and delivery_key is null) <> 1
     or (select count(*) from public.media_delivery_target('61400000-0000-4000-8001-000000000004') where state = 'preparing') <> 1
     or (select count(*) from public.media_delivery_target('61400000-0000-4000-8001-000000000005') where state = 'preparing') <> 1
     or (select count(*) from public.media_delivery_target('61400000-0000-4000-8001-000000000006') where state = 'preparing') <> 1 then
    raise exception 'FAIL: a not-ready capture does not answer preparing';
  end if;
  -- (A moderator may review a hidden item through the moderator audience; nobody else can tell.)
  if (not p_moderator and exists (select from public.media_delivery_target('61400000-0000-4000-8001-000000000007')))
     or exists (select from public.media_delivery_target('61400000-0000-4000-8001-000000000008'))
     or exists (select from public.media_delivery_target('61400000-0000-4000-8001-0000000000ff')) then
    raise exception 'FAIL: hidden, deleting or unknown ids are distinguishable';
  end if;
end $$;
grant execute on function public.bh_assert_public_views(boolean) to public;

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select public.bh_assert_public_views();
do $$ begin
  -- Direct table reads: only the two ready captures of the day, and the same count.
  if (select count(*) from public.media where beach_id = 'readiness-test' and captured_on = date '2026-11-20') <> 2
     or exists (select from public.media where id in ('61400000-0000-4000-8001-000000000003', '61400000-0000-4000-8001-000000000004',
       '61400000-0000-4000-8001-000000000005', '61400000-0000-4000-8001-000000000006')) then
    raise exception 'FAIL: guest can read a not-ready capture row';
  end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61400000-0000-4000-8000-000000000003"}', true);
select public.bh_assert_public_views();
do $$ begin
  if exists (select from public.media where id in ('61400000-0000-4000-8001-000000000003', '61400000-0000-4000-8001-000000000006')) then
    raise exception 'FAIL: signed-in non-owner can read a not-ready capture row';
  end if;
end $$;

-- Owner: same public lists, but their own not-ready captures stay readable and listed for recovery.
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61400000-0000-4000-8000-000000000001"}', true);
select public.bh_assert_public_views();
do $$ begin
  if (select count(*) from public.media where id in ('61400000-0000-4000-8001-000000000003', '61400000-0000-4000-8001-000000000004',
        '61400000-0000-4000-8001-000000000005', '61400000-0000-4000-8001-000000000006')) <> 4
     or (select count(*) from public.own_media(200)
          where id in ('61400000-0000-4000-8001-000000000003', '61400000-0000-4000-8001-000000000006')) <> 2 then
    raise exception 'FAIL: the owner lost private recovery of not-ready captures';
  end if;
end $$;

-- Moderator: same public lists; hidden and not-ready captures stay reviewable.
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61400000-0000-4000-8000-000000000005"}', true);
select public.bh_assert_public_views(true);
do $$ begin
  if (select count(*) from public.media where id in ('61400000-0000-4000-8001-000000000003', '61400000-0000-4000-8001-000000000007')) <> 2 then
    raise exception 'FAIL: the moderator cannot review a not-ready or hidden capture';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Recovery and staleness. Nothing is rewritten: preparing a rendition makes the
-- capture eligible everywhere at once, and a later replacement withdraws it again.
-- ---------------------------------------------------------------------------
reset role;
select pg_temp.bh_ready('61400000-0000-4000-8001-000000000003');
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  if (select media_id from public.landing_weekly_clips() where beach_id = 'readiness-test') is distinct from '61400000-0000-4000-8001-000000000003'
     or (select shaka_count from public.landing_weekly_clips() where beach_id = 'readiness-test') <> 3
     or (select media_id from public.beach_shaka_highlight('readiness-test')) is distinct from '61400000-0000-4000-8001-000000000003'
     or (select count(*) from public.public_gallery('readiness-test', date '2026-11-20', 200)) <> 3
     or not exists (select from public.media where id = '61400000-0000-4000-8001-000000000003')
     or (select username from public.capture_profile_credit('61400000-0000-4000-8001-000000000003')) is distinct from 'ready_surfer'
     or (select state from public.media_delivery_target('61400000-0000-4000-8001-000000000003')) is distinct from 'ready' then
    raise exception 'FAIL: a prepared public copy did not make the capture eligible';
  end if;
end $$;
reset role;
update storage.objects set version = 'replaced-again'
  where id = (select object_id from beachhero_private.media_renditions where media_id = '61400000-0000-4000-8001-000000000003');
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  if (select media_id from public.landing_weekly_clips() where beach_id = 'readiness-test') is distinct from '61400000-0000-4000-8001-000000000002'
     or exists (select from public.media where id = '61400000-0000-4000-8001-000000000003')
     or (select state from public.media_delivery_target('61400000-0000-4000-8001-000000000003')) is distinct from 'preparing' then
    raise exception 'FAIL: a stale rendition stayed public';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Adding a Shaka follows the same rule. 0003 is unready again (replaced revision);
-- the moderator account has not reacted to it. Existing votes stay, removal works.
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61400000-0000-4000-8000-000000000005"}', true);
do $$ begin
  if exists (select from public.set_capture_shaka('61400000-0000-4000-8001-000000000003', true))
     or exists (select from public.set_capture_shaka('61400000-0000-4000-8001-000000000005', true))
     or exists (select from public.set_capture_shaka('61400000-0000-4000-8001-000000000004', true))
     or exists (select from public.set_capture_shaka('61400000-0000-4000-8001-000000000006', true)) then
    raise exception 'FAIL: a Shaka was accepted for a not-ready capture';
  end if;
  -- A ready capture still takes one, once, and the summary is returned.
  if (select row(shaka_count, viewer_has_shaka) from public.set_capture_shaka('61400000-0000-4000-8001-000000000002', true))
      is distinct from row(2::bigint, true) then raise exception 'FAIL: a ready capture refused a Shaka'; end if;
end $$;
reset role;
do $$ begin
  if exists (select from beachhero_private.shaka_reactions where account_id = '61400000-0000-4000-8000-000000000005'
      and media_id in ('61400000-0000-4000-8001-000000000003', '61400000-0000-4000-8001-000000000004',
        '61400000-0000-4000-8001-000000000005', '61400000-0000-4000-8001-000000000006')) then
    raise exception 'FAIL: a rejected Shaka was recorded';
  end if;
end $$;
-- Voter C removes an earlier vote on the not-ready capture; the other earlier votes stay.
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61400000-0000-4000-8000-000000000004"}', true);
select 1 from public.set_capture_shaka('61400000-0000-4000-8001-000000000003', false);
reset role;
do $$ begin
  if (select count(*) from beachhero_private.shaka_reactions where media_id = '61400000-0000-4000-8001-000000000003') <> 2
     or exists (select from beachhero_private.shaka_reactions where media_id = '61400000-0000-4000-8001-000000000003'
        and account_id = '61400000-0000-4000-8000-000000000004') then
    raise exception 'FAIL: removal on a not-ready capture, or the earlier votes it should keep';
  end if;
end $$;
-- Preparing the copy afterwards: the rejected Shaka does not appear, the kept ones count.
update storage.objects set version = 'v-61400000-0000-4000-8001-000000000003'
  where id = (select object_id from beachhero_private.media_renditions where media_id = '61400000-0000-4000-8001-000000000003');
update storage.objects set version = 'v-61400000-0000-4000-8001-000000000005'
  where id = (select object_id from beachhero_private.media_renditions where media_id = '61400000-0000-4000-8001-000000000005');
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  if not public.media_public_ready('61400000-0000-4000-8001-000000000003')
     or (select shaka_count from public.capture_shakas('61400000-0000-4000-8001-000000000003')) <> 2
     or (select shaka_count from public.capture_shakas('61400000-0000-4000-8001-000000000005')) <> 0 then
    raise exception 'FAIL: a rejected Shaka appeared after the public copy was prepared';
  end if;
end $$;

-- The rendition internals stay unreachable for guests; readiness is only a boolean.
reset role;
do $$ begin
  if has_table_privilege('anon', 'beachhero_private.media_renditions', 'SELECT')
     or has_function_privilege('anon', 'public.published_media_rendition(uuid)', 'EXECUTE') then
    raise exception 'FAIL: rendition internals reachable by a guest';
  end if;
end $$;

reset role;
select 'public copy readiness: all checks passed' as result;
rollback;
