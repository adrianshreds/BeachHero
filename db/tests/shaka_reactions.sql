-- Run via scaled_back_mvp.sql. Dedicated IDs and beach isolate ranking fixtures.
begin;

insert into public.beaches (id, name) values ('test-shaka', 'Synthetic shaka beach');
insert into auth.users (id, aud, role, email)
select id::uuid, 'authenticated', 'authenticated', id || '@example.test'
from unnest(array[
  '61200000-0000-4000-8000-000000000001', '61200000-0000-4000-8000-000000000002',
  '61200000-0000-4000-8000-000000000003'
]) as users(id);
update public.profiles set is_moderator = true where id = '61200000-0000-4000-8000-000000000003';

insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at)
select id::uuid, '61200000-0000-4000-8000-000000000001', beach, date '2026-11-20', kind,
  case when kind = 'clip' then 'video/mp4' else 'image/jpeg' end,
  '61200000-0000-4000-8000-000000000001/' || id || case when kind = 'clip' then '.mp4' else '.jpg' end,
  state, published_at
from (values
  ('61200000-0000-4000-8001-000000000001', 'test-shaka', 'photo', 'published', now() - interval '3 days'),
  ('61200000-0000-4000-8001-000000000002', 'test-shaka', 'clip',  'published', now() - interval '2 days'),
  ('61200000-0000-4000-8001-000000000003', 'test-shaka', 'photo', 'published', now() - interval '2 days'),
  ('61200000-0000-4000-8001-000000000004', 'test-shaka', 'photo', 'draft', null),
  ('61200000-0000-4000-8001-000000000005', 'uvita',      'photo', 'published', now() - interval '1 day')
) as fixtures(id, beach, kind, state, published_at);
select pg_temp.bh_ready(id) from public.media where status = 'published' and deleting_at is null and id::text like '6120000%';

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  if (select row(shaka_count, viewer_has_shaka) from public.capture_shakas('61200000-0000-4000-8001-000000000001'))
      is distinct from row(0::bigint, false) then raise exception 'FAIL: guest zero summary'; end if;
  if exists (select from public.beach_shaka_highlight('test-shaka')) then
    raise exception 'FAIL: beach with no Shakas has a highlight';
  end if;
  begin
    perform public.set_capture_shaka('61200000-0000-4000-8001-000000000001', true);
    raise exception 'FAIL: guest may give a Shaka';
  exception when insufficient_privilege then null; end;
  begin
    perform 1 from beachhero_private.shaka_reactions;
    raise exception 'FAIL: guest may read reaction identities';
  exception when insufficient_privilege then null; end;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61200000-0000-4000-8000-000000000001"}', true);
do $$ begin
  if exists (select from public.capture_shakas('61200000-0000-4000-8001-000000000004'))
      or exists (select from public.set_capture_shaka('61200000-0000-4000-8001-000000000004', true)) then
    raise exception 'FAIL: draft owner can access a Shaka summary or give a Shaka';
  end if;
  begin
    perform 1 from beachhero_private.shaka_reactions;
    raise exception 'FAIL: signed-in account may read reaction identities';
  exception when insufficient_privilege then null; end;
  begin
    insert into beachhero_private.shaka_reactions (account_id, media_id)
    values ('61200000-0000-4000-8000-000000000002', '61200000-0000-4000-8001-000000000001');
    raise exception 'FAIL: signed-in account can write a reaction for another account';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- Use one statement timestamp so the exact age and the adjacent microsecond
-- exercise the database's rolling-window boundary deterministically.
do $$
declare
  a constant uuid := '61200000-0000-4000-8000-000000000001';
  b constant uuid := '61200000-0000-4000-8000-000000000002';
  first_photo constant uuid := '61200000-0000-4000-8001-000000000001';
  newest_clip constant uuid := '61200000-0000-4000-8001-000000000002';
  same_date_photo constant uuid := '61200000-0000-4000-8001-000000000003';
  other_beach constant uuid := '61200000-0000-4000-8001-000000000005';
  cutoff constant timestamptz := statement_timestamp() - interval '12 hours';
begin
  insert into beachhero_private.shaka_reactions (account_id, media_id, reacted_at) values
    (a, first_photo, cutoff),
    (b, first_photo, cutoff - interval '1 microsecond'),
    (a, newest_clip, cutoff + interval '1 microsecond'),
    (a, same_date_photo, cutoff + interval '1 second'),
    (a, other_beach, cutoff + interval '1 second'),
    (b, other_beach, cutoff + interval '1 second');

  if (select row(media_id, shaka_count) from public.beach_shaka_highlight('test-shaka'))
      is distinct from row(newest_clip, 1::bigint) then
    raise exception 'FAIL: rank counted a reaction outside the window or sorted ties incorrectly';
  end if;
  if (select row(media_id, shaka_count) from public.beach_shaka_highlight('uvita'))
      is distinct from row(other_beach, 2::bigint) then raise exception 'FAIL: cross-beach ranking'; end if;

  update beachhero_private.shaka_reactions set reacted_at = cutoff
    where account_id = b and media_id = first_photo;
  if (select row(media_id, shaka_count) from public.beach_shaka_highlight('test-shaka'))
      is distinct from row(first_photo, 2::bigint) then
    raise exception 'FAIL: the exact boundary was excluded or count did not lead ranking';
  end if;

  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', a)::text, true);
  perform public.set_capture_shaka(first_photo, true);
  if (select reacted_at from beachhero_private.shaka_reactions where account_id = a and media_id = first_photo)
      is distinct from cutoff then raise exception 'FAIL: a retry refreshed the original reaction time'; end if;
  perform public.set_capture_shaka(first_photo, false);
  perform public.set_capture_shaka(first_photo, false);
  if (select row(shaka_count, viewer_has_shaka) from public.capture_shakas(first_photo))
      is distinct from row(1::bigint, false) then raise exception 'FAIL: repeated remove affected another account'; end if;

  update beachhero_private.shaka_reactions set reacted_at = cutoff - interval '1 microsecond'
    where account_id = b and media_id = first_photo;
  if (select shaka_count from public.capture_shakas(first_photo)) <> 1 then
    raise exception 'FAIL: the capture total must include older active Shakas';
  end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61200000-0000-4000-8000-000000000003"}', true);
select public.hide_media('61200000-0000-4000-8001-000000000002', 'Synthetic shaka visibility test');
do $$ begin
  if exists (select from public.capture_shakas('61200000-0000-4000-8001-000000000002'))
      or exists (select from public.set_capture_shaka('61200000-0000-4000-8001-000000000002', true)) then
    raise exception 'FAIL: moderator may see Shakas or react on a hidden clip';
  end if;
end $$;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61200000-0000-4000-8000-000000000001"}', true);
select public.begin_media_deletion('61200000-0000-4000-8001-000000000003');

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  if exists (select from public.capture_shakas('61200000-0000-4000-8001-000000000003'))
      or exists (select from public.beach_shaka_highlight('test-shaka')) then
    raise exception 'FAIL: a hidden/deleting capture or an old reaction still surfaces in guest highlights';
  end if;
  if (select row(shaka_count, viewer_has_shaka) from public.capture_shakas('61200000-0000-4000-8001-000000000001'))
      is distinct from row(1::bigint, false) then raise exception 'FAIL: guest summary exposes personal state'; end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61200000-0000-4000-8000-000000000001"}', true);
do $$ begin
  if exists (select from public.set_capture_shaka('61200000-0000-4000-8001-000000000003', false)) then
    raise exception 'FAIL: mutation returns reaction state for a deleting capture';
  end if;
end $$;
-- The stored copies must be gone before deletion can finish; the public copy is removed first.
reset role;
select set_config('storage.allow_delete_query', 'true', true);
delete from storage.objects where bucket_id = 'media' and id =
  (select object_id from beachhero_private.media_renditions where media_id = '61200000-0000-4000-8001-000000000003');
select set_config('storage.allow_delete_query', 'false', true);
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61200000-0000-4000-8000-000000000001"}', true);
select public.finish_media_deletion('61200000-0000-4000-8001-000000000003');

reset role;
select public.begin_account_deletion('61200000-0000-4000-8000-000000000002');
do $$ begin
  if exists (select from beachhero_private.shaka_reactions where
      media_id = '61200000-0000-4000-8001-000000000003' or account_id = '61200000-0000-4000-8000-000000000002') then
    raise exception 'FAIL: media or account deletion left reactions';
  end if;
  if (select shaka_count from public.capture_shakas('61200000-0000-4000-8001-000000000005')) <> 1 then
    raise exception 'FAIL: account cleanup removed another account''s Shaka';
  end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61200000-0000-4000-8000-000000000002"}', true);
do $$ begin
  perform public.set_capture_shaka('61200000-0000-4000-8001-000000000005', true);
  raise exception 'FAIL: account pending deletion may still give a Shaka';
exception when insufficient_privilege then null; end $$;

select 'Shaka reaction policies and 12-hour ranking: all checks passed' as result;
rollback;

\ir landing_weekly_clips.sql
