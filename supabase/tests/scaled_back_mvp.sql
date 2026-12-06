-- Scaled-back MVP database security test (TES-1 to TES-4).
-- Synthetic data only. Runs inside one transaction and rolls back.
-- Any failed expectation raises an exception (psql -v ON_ERROR_STOP=1).
--
-- Actors:
--   P  photographer   11111111-1111-4111-8111-111111111111
--   O  other user     22222222-2222-4222-8222-222222222222
--   V  viewer         33333333-3333-4333-8333-333333333333
--   M  moderator      44444444-4444-4444-8444-444444444444
-- Media:
--   A  photo  aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa
--   B  clip   bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb
--   C  photo  cccccccc-cccc-4ccc-8ccc-cccccccccccc (fresh upload after a hide)
--   D  photo  dddddddd-dddd-4ddd-8ddd-dddddddddddd (upload with the wrong file type)
--   E  photo  eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee (draft deleted before any upload)
--   F  photo  99999999-9999-4999-8999-999999999999 (second hide, relocation left pending)
--
-- Storage rows: the Storage API writes storage.objects itself, and Supabase
-- refuses direct DELETE on that table. This file therefore inserts the rows an
-- upload would create (as the table owner) and never deletes them; it checks
-- the delete policy through its predicate. Real Storage API uploads and
-- removals are exercised end to end by apps/web/scripts/mvp.integration.mts.

begin;

insert into auth.users (id, aud, role, email) values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'photographer@example.test'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'other@example.test'),
  ('33333333-3333-4333-8333-333333333333', 'authenticated', 'authenticated', 'viewer@example.test'),
  ('44444444-4444-4444-8444-444444444444', 'authenticated', 'authenticated', 'moderator@example.test');

do $$ begin
  if (select count(*) from public.profiles where id in (
    '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222',
    '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444')) <> 4 then
    raise exception 'FAIL: profiles were not created on signup';
  end if;
end $$;

update public.profiles set is_moderator = true where id = '44444444-4444-4444-8444-444444444444';

-- Signed-in roles can no longer select owner_id, storage_path or the quarantine columns of
-- media. Assertions about those columns read them through this fixture-only reader.
create function public.bh_test_media_value(p_id uuid, p_column text) returns text
language plpgsql security definer set search_path = '' as $$
declare v text;
begin
  execute format('select %I::text from public.media where id = $1', p_column) into v using p_id;
  return v;
end;
$$;
grant execute on function public.bh_test_media_value(uuid, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- TES-1: photographer creates drafts; drafts are private.
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path, caption) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
   '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg', 'Synthetic photo'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'dominical', date '2026-11-20', 'clip', 'video/mp4',
   '11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.mp4', 'Synthetic clip'),
  ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
   '11111111-1111-4111-8111-111111111111/dddddddd-dddd-4ddd-8ddd-dddddddddddd.jpg', 'Synthetic mismatch'),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
   '11111111-1111-4111-8111-111111111111/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee.jpg', 'Synthetic abandoned draft');

do $$ begin
  -- Path in another user's folder is refused.
  begin
    insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path)
    values ('ffffffff-ffff-4fff-8fff-ffffffffffff', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
            '22222222-2222-4222-8222-222222222222/ffffffff-ffff-4fff-8fff-ffffffffffff.jpg');
    raise exception 'FAIL: inserted media into another user''s folder';
  exception when check_violation then null; end;

  -- Status cannot be chosen on insert.
  begin
    insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path, status)
    values ('ffffffff-ffff-4fff-8fff-ffffffffffff', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
            '11111111-1111-4111-8111-111111111111/ffffffff-ffff-4fff-8fff-ffffffffffff.jpg', 'published');
    raise exception 'FAIL: inserted media as published';
  exception when insufficient_privilege then null; end;

  -- Owner cannot be chosen on insert.
  begin
    insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path)
    values ('ffffffff-ffff-4fff-8fff-ffffffffffff', '22222222-2222-4222-8222-222222222222', 'dominical',
            date '2026-11-20', 'photo', 'image/jpeg',
            '22222222-2222-4222-8222-222222222222/ffffffff-ffff-4fff-8fff-ffffffffffff.jpg');
    raise exception 'FAIL: inserted media for another owner';
  exception when insufficient_privilege then null; end;

  -- Future capture dates are refused.
  begin
    insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path)
    values ('ffffffff-ffff-4fff-8fff-ffffffffffff', 'dominical', current_date + 30, 'photo', 'image/jpeg',
            '11111111-1111-4111-8111-111111111111/ffffffff-ffff-4fff-8fff-ffffffffffff.jpg');
    raise exception 'FAIL: accepted a future capture date';
  exception when invalid_parameter_value then null; end;

  -- Photo with a video type is refused.
  begin
    insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path)
    values ('ffffffff-ffff-4fff-8fff-ffffffffffff', 'dominical', date '2026-11-20', 'photo', 'video/mp4',
            '11111111-1111-4111-8111-111111111111/ffffffff-ffff-4fff-8fff-ffffffffffff.mp4');
    raise exception 'FAIL: accepted photo with video content type';
  exception when check_violation then null; end;

  -- Publishing before the upload exists is refused.
  begin
    perform public.publish_media('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    raise exception 'FAIL: published before upload';
  exception when no_data_found then null; end;

  -- Status cannot be set directly.
  begin
    update public.media set status = 'published', published_at = now()
    where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    raise exception 'FAIL: owner set status directly';
  exception when insufficient_privilege then null; end;

  -- Beach and date cannot be edited directly.
  begin
    update public.media set beach_id = 'uvita' where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    raise exception 'FAIL: owner changed beach directly';
  exception when insufficient_privilege then null; end;

  -- Storage: no upload without a matching own draft row.
  begin
    insert into storage.objects (bucket_id, name, metadata)
    values ('media', '11111111-1111-4111-8111-111111111111/99999999-9999-4999-8999-999999999999.jpg',
            '{"size": 10, "mimetype": "image/jpeg"}');
    raise exception 'FAIL: uploaded an object with no draft row';
  exception when insufficient_privilege then null; end;
end $$;

-- Other user cannot upload into P's draft path.
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
do $$ begin
  begin
    insert into storage.objects (bucket_id, name, metadata)
    values ('media', '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg',
            '{"size": 10, "mimetype": "image/jpeg"}');
    raise exception 'FAIL: other user uploaded into photographer''s draft path';
  exception when insufficient_privilege then null; end;
  if exists (select 1 from public.media where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') then
    raise exception 'FAIL: other user can see a draft';
  end if;
end $$;

-- The uploads themselves (the Storage API writes these rows in production).
reset role;
insert into storage.objects (bucket_id, name, owner, metadata) values
  ('media', '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg',
   '11111111-1111-4111-8111-111111111111', '{"size": 1234, "mimetype": "image/jpeg"}'),
  ('media', '11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.mp4',
   '11111111-1111-4111-8111-111111111111', '{"size": 5678, "mimetype": "video/mp4"}'),
  -- Wrong type on purpose: publish must refuse it.
  ('media', '11111111-1111-4111-8111-111111111111/dddddddd-dddd-4ddd-8ddd-dddddddddddd.jpg',
   '11111111-1111-4111-8111-111111111111', '{"size": 77, "mimetype": "image/png"}');

-- Drafts stay private to anonymous visitors, even with bytes uploaded.
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  if exists (select 1 from public.media where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') then
    raise exception 'FAIL: anon can see a draft';
  end if;
  if exists (select 1 from storage.objects where bucket_id = 'media') then
    raise exception 'FAIL: anon can read draft bytes';
  end if;
  if exists (select 1 from public.media_delivery_target('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')) then
    raise exception 'FAIL: anon got a draft content path';
  end if;
end $$;

-- A regular photographer needs a current passing object verification.
reset role;
update storage.objects set version = 'eaa00000-0000-4000-8000-000000000010', metadata = metadata || '{"eTag": "test-etag"}'::jsonb
where bucket_id = 'media' and name = '11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.mp4';

-- A draft attested by the previous verifier had no revision read evidence.
insert into beachhero_private.clip_verifications (media_id, object_id, object_version, object_size, duration_ns)
select 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', object_id, object_version, object_size, 20000000000
from beachhero_private.clip_object_for_verification('11111111-1111-4111-8111-111111111111', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

do $$ begin
  if has_function_privilege('authenticated', 'beachhero_private.record_clip_verification(uuid,uuid,uuid,text,integer,bigint,text)', 'execute')
      or has_function_privilege('anon', 'beachhero_private.clip_object_for_verification(uuid,uuid)', 'execute')
      or not has_function_privilege('beachhero_clip_verifier', 'beachhero_private.record_clip_verification(uuid,uuid,uuid,text,integer,bigint,text)', 'execute')
      or has_table_privilege('beachhero_clip_verifier', 'beachhero_private.clip_verifications', 'INSERT, UPDATE') then
    raise exception 'FAIL: clip verification privileges are too broad';
  end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
do $$ begin
  begin
    perform public.publish_media('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    raise exception 'FAIL: unverified clip published';
  exception when sqlstate 'BH001' then null; end;
end $$;

reset role;
do $$
declare
  owner_id constant uuid := '11111111-1111-4111-8111-111111111111';
  clip_id constant uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  object record;
begin
  select * into object from beachhero_private.clip_object_for_verification(owner_id, clip_id);
  if not found then raise exception 'FAIL: verifier could not read the draft object'; end if;
  if beachhero_private.record_clip_verification(owner_id, clip_id, object.object_id, object.object_version, object.object_size, 20000000001, object.object_etag)
      or beachhero_private.record_clip_verification(owner_id, clip_id, object.object_id, object.object_version, object.object_size, 20000000000, 'different-etag')
      or beachhero_private.record_clip_verification(owner_id, clip_id, object.object_id, 'stale-version', object.object_size, 20000000000, object.object_etag)
      or not beachhero_private.record_clip_verification(owner_id, clip_id, object.object_id, object.object_version, object.object_size, 20000000000, object.object_etag) then
    raise exception 'FAIL: verification did not honor the exact duration or object version';
  end if;
end $$;
reset role;
update storage.objects set version = 'eaa00000-0000-4000-8000-000000000011'
where bucket_id = 'media' and name = '11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.mp4';

set local role authenticated;
do $$ begin
  begin
    perform public.publish_media('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    raise exception 'FAIL: stale object verification permitted publication';
  exception when sqlstate 'BH001' then null; end;
end $$;
reset role;
select beachhero_private.record_clip_verification(
  '11111111-1111-4111-8111-111111111111', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  object_id, object_version, object_size, 20000000000, object_etag)
from beachhero_private.clip_object_for_verification('11111111-1111-4111-8111-111111111111', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

-- The old duration-only proof cannot publish a clip or a photo.
set local role authenticated;
do $$ begin
  begin
    perform public.publish_media('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    raise exception 'FAIL: a photo published without its verified public copy';
  exception when sqlstate 'BH001' then null; end;
  begin
    perform public.publish_media('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    raise exception 'FAIL: a duration-only proof published raw video';
  exception when sqlstate 'BH001' then null; end;
end $$;
reset role;
do $$ begin
  if has_function_privilege('authenticated', 'public.published_media_rendition(uuid)', 'execute')
    or has_function_privilege('authenticated', 'beachhero_private.reserve_media_rendition(uuid,uuid)', 'execute')
    or has_function_privilege('authenticated', 'beachhero_private.finish_media_publication(uuid,uuid,uuid,text,text,integer,uuid,integer,bigint)', 'execute') then
    raise exception 'FAIL: client can retrieve or attest private copies';
  end if;
end $$;
reset role;

-- Synthetic Storage rows exercise permissions, version binding and state
-- transitions. The application/browser tests exercise the actual encoders.
create function pg_temp.publish_fixture(p_media uuid)
returns text language plpgsql as $$
declare
  v_owner uuid;
  v_path text;
  source record;
  output record;
  output_id uuid;
  ns bigint;
  result text;
begin
  select owner_id, storage_path into strict v_owner, v_path from public.media where id = p_media;
  update storage.objects set version = gen_random_uuid()::text, metadata = metadata || '{"eTag":"synthetic-source"}'::jsonb
    where bucket_id = 'media' and name = v_path;
  select * into strict source from beachhero_private.publication_source(v_owner, p_media);
  select * into strict output from beachhero_private.reserve_media_rendition(v_owner, p_media);
  if output.content_type = 'video/mp4' then ns := 20000000000; end if;
  insert into storage.objects (bucket_id, name, owner, version, metadata)
    values ('media', output.storage_path, v_owner, gen_random_uuid()::text,
      jsonb_build_object('mimetype', output.content_type, 'size', 100, 'eTag', 'synthetic-public'))
    returning id into output_id;
  if beachhero_private.finish_media_publication(v_owner, p_media, source.object_id, gen_random_uuid()::text,
    source.object_etag, source.object_size, output_id, 100, ns) is not null then
    raise exception 'FAIL: stale original became a public copy';
  end if;
  if ns is not null and beachhero_private.finish_media_publication(v_owner, p_media, source.object_id,
    source.object_version, source.object_etag, source.object_size, output_id, 100, ns + 1) is not null then
    raise exception 'FAIL: a clip over 20 seconds became a public copy';
  end if;
  result := beachhero_private.finish_media_publication(v_owner, p_media, source.object_id, source.object_version,
    source.object_etag, source.object_size, output_id, 100, ns);
  if result is distinct from 'published' then raise exception 'FAIL: publication was not completed'; end if;
  return output.storage_path;
end $$;
revoke all on function pg_temp.publish_fixture(uuid) from public;

select set_config('tests.photo_rendition', pg_temp.publish_fixture('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'), true);
select set_config('tests.clip_rendition', pg_temp.publish_fixture('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'), true);
-- The opaque public identifier a guest must receive for the photo: its rendition's object id.
select set_config('tests.photo_delivery_key', (select id::text from storage.objects where bucket_id = 'media' and name = current_setting('tests.photo_rendition')), true);

-- Publish once; retries are harmless.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
select set_config('storage.operation', 'object.get_authenticated', true);
do $$
declare r text; n int;
begin
  r := public.publish_media('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  if r <> 'already_published' then raise exception 'FAIL: retry publish returned %', r; end if;
  if (select byte_size from public.media where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') <> 1234 then
    raise exception 'FAIL: byte_size not taken from the stored object';
  end if;
  if public.publish_media('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') <> 'already_published' then
    raise exception 'FAIL: clip did not publish';
  end if;

  begin
    perform public.publish_media('dddddddd-dddd-4ddd-8ddd-dddddddddddd');
    raise exception 'FAIL: published an upload with the wrong type';
  exception when invalid_parameter_value then null; end;

  if not exists (select 1 from storage.objects
                 where name = '11111111-1111-4111-8111-111111111111/dddddddd-dddd-4ddd-8ddd-dddddddddddd.jpg') then
    raise exception 'FAIL: owner cannot read own draft bytes';
  end if;

  -- Bytes of live media cannot be removed or replaced by the owner.
  if public.media_object_deletable('11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg')
     or public.media_object_deletable('11111111-1111-4111-8111-111111111111/dddddddd-dddd-4ddd-8ddd-dddddddddddd.jpg') then
    raise exception 'FAIL: bytes of live media are deletable without starting deletion';
  end if;
  update storage.objects set metadata = '{"size": 1, "mimetype": "image/jpeg"}'
  where name = '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: owner overwrote published bytes'; end if;
  if public.media_object_uploadable('11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg') then
    raise exception 'FAIL: published media accepts a new upload';
  end if;

  update public.media set caption = 'Edited by owner' where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: owner could not edit caption'; end if;

  -- Owners never delete rows directly; only through the deletion RPCs.
  begin
    delete from public.media where id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    raise exception 'FAIL: owner deleted a media row directly';
  exception when insufficient_privilege then null; end;
end $$;

-- Owner-only changes: another user changes nothing.
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
do $$
declare n int;
begin
  update public.media set caption = 'vandal' where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: non-owner edited a caption'; end if;
  begin
    perform public.begin_media_deletion('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    raise exception 'FAIL: non-owner started deleting another''s media';
  exception when no_data_found then null; end;
  begin
    perform public.finish_media_deletion('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    raise exception 'FAIL: non-owner finished deleting another''s media';
  exception when no_data_found then null; end;
  if public.media_object_deletable('11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg')
     or public.media_object_deletable('11111111-1111-4111-8111-111111111111/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee.jpg') then
    raise exception 'FAIL: non-owner may delete bytes in another user''s folder';
  end if;
  begin
    perform public.publish_media('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    raise exception 'FAIL: non-owner could call publish on another''s media';
  exception when no_data_found then null; end;
  begin
    update public.profiles set is_moderator = true where id = '22222222-2222-4222-8222-222222222222';
    raise exception 'FAIL: user made themselves a moderator';
  exception when insufficient_privilege then null; end;
end $$;

-- ---------------------------------------------------------------------------
-- TES-2: anonymous beach/date gallery, detail and content access.
-- ---------------------------------------------------------------------------
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  if (select count(*) from public.media
      where beach_id = 'dominical' and captured_on = date '2026-11-20' and status = 'published') <> 2 then
    raise exception 'FAIL: anon gallery does not show exactly the two published items';
  end if;
  if exists (select 1 from public.media where beach_id = 'uvita' and captured_on = date '2026-11-20') then
    raise exception 'FAIL: wrong beach returned media';
  end if;
  if exists (select 1 from public.media where beach_id = 'dominical' and captured_on = date '2026-11-21') then
    raise exception 'FAIL: wrong date returned media';
  end if;
  begin
    perform owner_id from public.media limit 1;
    raise exception 'FAIL: anon can read owner_id';
  exception when insufficient_privilege then null; end;
  begin
    perform storage_path from public.media limit 1;
    raise exception 'FAIL: anon can read storage_path';
  exception when insufficient_privilege then null; end;
  -- Anonymous delivery names the public WebP rendition, never the JPEG original or a path.
  if (select count(*) from public.media_delivery_target('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
        where state = 'ready' and private_path is null and content_type = 'image/webp' and audience = 'public'
          and delivery_key::text = current_setting('tests.photo_delivery_key')) <> 1
     or (select count(*) from public.media_delivery_target('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')) <> 1 then
    raise exception 'FAIL: anon can resolve a published original';
  end if;
  if exists (select 1 from storage.objects where bucket_id = 'media') then
    raise exception 'FAIL: anon can read published objects directly';
  end if;
  begin
    insert into public.reports (media_id, reason) values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'spam');
    raise exception 'FAIL: anon filed a report';
  exception when insufficient_privilege then null; end;
  begin
    perform public.publish_media('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    raise exception 'FAIL: anon can call publish';
  exception when insufficient_privilege then null; end;
  begin
    perform public.begin_media_deletion('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    raise exception 'FAIL: anon can call begin_media_deletion';
  exception when insufficient_privilege then null; end;
  begin
    perform public.hide_media('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'nope');
    raise exception 'FAIL: anon can call hide';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.media (beach_id, captured_on, kind, content_type, storage_path)
    values ('dominical', date '2026-11-20', 'photo', 'image/jpeg', 'x/y.jpg');
    raise exception 'FAIL: anon inserted media';
  exception when insufficient_privilege then null; end;
end $$;

set local role beachhero_media_reader;
select set_config('storage.operation', 'object.get_authenticated', true);
do $$ begin
  if (select count(*) from storage.objects
      where bucket_id = 'media' and name like '11111111-1111-4111-8111-111111111111/%') <> 2
     or not exists (select 1 from storage.objects where bucket_id = 'media' and name = current_setting('tests.photo_rendition'))
     or not exists (select 1 from storage.objects where bucket_id = 'media' and name = current_setting('tests.clip_rendition')) then
    raise exception 'FAIL: delivery reader did not see exactly the two verified copies';
  end if;
  if (select storage_path from public.published_media_rendition('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'))
      is distinct from current_setting('tests.photo_rendition') then
    raise exception 'FAIL: reader did not get the specific verified rendition';
  end if;
  if has_table_privilege(current_user, 'public.media', 'INSERT, UPDATE, DELETE')
    or has_function_privilege(current_user, 'public.hide_media(uuid, text)', 'EXECUTE') then
    raise exception 'FAIL: delivery reader may modify media';
  end if;
  perform set_config('storage.operation', 'object.sign', true);
  if exists (select 1 from storage.objects where bucket_id = 'media') then
    raise exception 'FAIL: delivery reader can sign a direct URL';
  end if;
  perform set_config('storage.operation', 'object.get_authenticated', true);
end $$;

-- ---------------------------------------------------------------------------
-- TES-3: report and moderator hide.
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated"}', true);
insert into public.reports (media_id, reason, details)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'not_surf', 'Synthetic report');
do $$ begin
  begin
    insert into public.reports (media_id, reason) values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'spam');
    raise exception 'FAIL: duplicate report accepted';
  exception when unique_violation then null; end;
  begin
    insert into public.reports (media_id, reason) values ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'spam');
    raise exception 'FAIL: reported a draft';
  exception when insufficient_privilege then null; end;
  begin
    update public.reports set status = 'dismissed';
    raise exception 'FAIL: reporter changed report status';
  exception when insufficient_privilege then null; end;
  begin
    perform public.hide_media('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Not a moderator');
    raise exception 'FAIL: non-moderator hid media';
  exception when insufficient_privilege then null; end;
  begin
    perform public.dismiss_report((select id from public.reports limit 1));
    raise exception 'FAIL: non-moderator dismissed a report';
  exception when insufficient_privilege then null; end;
  if exists (select 1 from public.moderation_actions) then
    raise exception 'FAIL: non-moderator can read the audit';
  end if;
end $$;
insert into public.reports (media_id, reason) values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'other');

-- The owner cannot report their own media or see others' reports.
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
do $$ begin
  if exists (select 1 from public.reports) then
    raise exception 'FAIL: owner can see reports filed by others';
  end if;
  begin
    insert into public.reports (media_id, reason) values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'spam');
    raise exception 'FAIL: owner reported own media';
  exception when insufficient_privilege then null; end;
end $$;

-- Moderator hides A (reason required, idempotent) and dismisses the report on B.
select set_config('request.jwt.claims', '{"sub":"44444444-4444-4444-8444-444444444444","role":"authenticated"}', true);
do $$
declare r text;
begin
  if (select count(*) from public.reports where status = 'open') <> 2 then
    raise exception 'FAIL: moderator cannot see the open reports';
  end if;
  begin
    perform public.hide_media('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '  ');
    raise exception 'FAIL: hide without a reason accepted';
  exception when invalid_parameter_value then null; end;
  r := public.hide_media('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Synthetic: not a surf photo');
  if r <> 'hidden' then raise exception 'FAIL: hide returned %', r; end if;
  r := public.hide_media('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Synthetic: not a surf photo');
  if r <> 'already_hidden' then raise exception 'FAIL: hide retry returned %', r; end if;
  if (select status from public.reports where media_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') <> 'actioned' then
    raise exception 'FAIL: report not marked actioned by the hide';
  end if;
  if (select count(*) from public.moderation_actions
      where media_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and action = 'hide_media'
        and media_owner_id = '11111111-1111-4111-8111-111111111111') <> 1 then
    raise exception 'FAIL: hide audit missing, duplicated or without owner';
  end if;
  if not exists (select 1 from storage.objects
                 where name = '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg') then
    raise exception 'FAIL: moderator cannot review hidden bytes';
  end if;
  r := public.dismiss_report((select id from public.reports where media_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'));
  if r <> 'dismissed' then raise exception 'FAIL: dismiss returned %', r; end if;
  r := public.dismiss_report((select id from public.reports where media_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'));
  if r <> 'already_resolved' then raise exception 'FAIL: dismiss retry returned %', r; end if;
end $$;

-- The hide is not complete until the bytes leave the path earlier signed
-- links point at. Storage's move is an UPDATE of the object row under the
-- caller's policies (simulated here as that UPDATE); the real Storage API
-- move is exercised by apps/web/scripts/mvp.integration.mts.
set local role anon;
do $$ begin
  begin
    perform public.pending_hidden_media();
    raise exception 'FAIL: signed-out user fetched the unfinished hide queue';
  exception when insufficient_privilege then null; end;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated"}', true);
do $$ begin
  begin
    perform public.hidden_media_relocation('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    raise exception 'FAIL: non-moderator read the relocation target';
  exception when insufficient_privilege then null; end;
  begin
    perform public.finish_hidden_media_relocation('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    raise exception 'FAIL: non-moderator finished a relocation';
  exception when insufficient_privilege then null; end;
end $$;

select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
do $$
declare n int;
begin
  begin
    perform public.pending_hidden_media();
    raise exception 'FAIL: non-moderator owner fetched the unfinished hide queue';
  exception when insufficient_privilege then null; end;

  -- The owner can neither move the hidden bytes nor treat the quarantine path as a stray.
  with u as (
    update storage.objects set name = '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.hidden.jpg'
     where name = '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg' returning 1
  ) select count(*) into n from u;
  if n <> 0 then raise exception 'FAIL: owner moved hidden bytes'; end if;
  if public.media_object_deletable('11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.hidden.jpg') then
    raise exception 'FAIL: owner may delete the quarantine path of live hidden media';
  end if;
end $$;

-- A second hidden item F, also waiting for its move, so the policy has to
-- tell two pending relocations apart.
insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path)
values ('99999999-9999-4999-8999-999999999999', 'dominical', date '2026-11-20', 'photo', 'image/jpeg', '11111111-1111-4111-8111-111111111111/99999999-9999-4999-8999-999999999999.jpg');
reset role;
insert into storage.objects (bucket_id, name, owner, metadata) values
  ('media', '11111111-1111-4111-8111-111111111111/99999999-9999-4999-8999-999999999999.jpg', '11111111-1111-4111-8111-111111111111', '{"size": 7, "mimetype": "image/jpeg"}');
select pg_temp.publish_fixture('99999999-9999-4999-8999-999999999999');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"44444444-4444-4444-8444-444444444444","role":"authenticated"}', true);
select public.hide_media('99999999-9999-4999-8999-999999999999', 'Synthetic: second pending hide');

-- now() is fixed in this transaction, so both hides have the same timestamp.
do $$
declare first_hide record;
begin
  select * into strict first_hide from public.pending_hidden_media(p_limit => 1);
  if first_hide.id <> 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' then
    raise exception 'FAIL: wrong first hide for a tied timestamp';
  end if;
  if (select array_agg(id) from public.pending_hidden_media(first_hide.hidden_at, first_hide.id, 1))
      is distinct from array['99999999-9999-4999-8999-999999999999'::uuid] then
    raise exception 'FAIL: cursor skipped the second hide with a tied timestamp';
  end if;
end $$;

select set_config('request.jwt.claims', '{"sub":"44444444-4444-4444-8444-444444444444","role":"authenticated"}', true);
select set_config('storage.operation', 'object.move', true);
do $$
declare n int; f text; t text; obj uuid;
begin
  select from_path, to_path into f, t from public.hidden_media_relocation('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  if f is distinct from '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg' or t is distinct from '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.hidden.jpg' then
    raise exception 'FAIL: relocation target is % -> %', f, t;
  end if;
  select id into obj from storage.objects where name = f;
  if public.bh_test_media_value('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'quarantine_object_id') is distinct from obj::text then
    raise exception 'FAIL: hide did not bind the object to move';
  end if;
  if public.hidden_media_relocation('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') is not null then
    raise exception 'FAIL: relocation target offered for published media';
  end if;

  -- Not complete while the bytes are still at the old path.
  begin
    perform public.finish_hidden_media_relocation('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    raise exception 'FAIL: hide completed while earlier links still resolve';
  exception when object_not_in_prerequisite_state then null; end;
  begin
    perform public.finish_hidden_media_relocation('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    raise exception 'FAIL: finished relocation of published media';
  exception when invalid_parameter_value then null; end;

  -- Only the bound move is allowed: no other destination, no other object.
  begin
    update storage.objects set name = '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.elsewhere.jpg' where name = f;
    raise exception 'FAIL: moderator moved hidden bytes somewhere else';
  exception when insufficient_privilege then null; end;
  with u as (
    update storage.objects set name = t
     where name = '11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.mp4' returning 1
  ) select count(*) into n from u;
  if n <> 0 then raise exception 'FAIL: moderator moved another object into the quarantine path'; end if;
  -- F is also hidden and pending: its bytes still cannot take A's quarantine path.
  begin
    update storage.objects set name = t where name = '11111111-1111-4111-8111-111111111111/99999999-9999-4999-8999-999999999999.jpg';
    raise exception 'FAIL: moderator moved another hidden item''s bytes into this quarantine path';
  exception when insufficient_privilege then null; end;
  -- A same-path update fails WITH CHECK, so nothing else about the object changes.
  begin
    update storage.objects set metadata = '{"size": 1, "mimetype": "image/jpeg"}' where name = f;
    raise exception 'FAIL: moderator changed hidden bytes in place';
  exception when insufficient_privilege then null; end;
end $$;

do $$
declare n int; r text;
begin
  with u as (
    update storage.objects set name = '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.hidden.jpg'
     where name = '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg' returning 1
  ) select count(*) into n from u;
  if n <> 1 then raise exception 'FAIL: moderator could not move hidden bytes to quarantine'; end if;
  r := public.finish_hidden_media_relocation('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  if r <> 'revoked' then raise exception 'FAIL: finish relocation returned %', r; end if;
  r := public.finish_hidden_media_relocation('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  if r <> 'already_revoked' then raise exception 'FAIL: finish relocation retry returned %', r; end if;
  if public.bh_test_media_value('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'storage_path') <> '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.hidden.jpg' then
    raise exception 'FAIL: storage_path not moved to quarantine';
  end if;
  if exists (select 1 from public.hidden_media_relocation('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')) then
    raise exception 'FAIL: completed hide still offers a relocation';
  end if;
  if (select private_path from public.media_delivery_target('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')) is distinct from '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.hidden.jpg' then
    raise exception 'FAIL: moderator cannot resolve quarantined content';
  end if;
  perform set_config('storage.operation', 'object.get_authenticated', true);
  if not exists (select 1 from storage.objects where name = '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.hidden.jpg') then
    raise exception 'FAIL: moderator cannot review quarantined bytes';
  end if;
  -- A completed hide cannot be moved again.
  perform set_config('storage.operation', 'object.move', true);
  with u as (
    update storage.objects set name = '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg'
     where name = '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.hidden.jpg' returning 1
  ) select count(*) into n from u;
  if n <> 0 then raise exception 'FAIL: quarantined bytes moved back'; end if;
end $$;

-- After the hide: gone for everyone else, locked for the owner.
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  if exists (select 1 from public.media where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') then
    raise exception 'FAIL: hidden media still visible to anon';
  end if;
  if exists (select 1 from public.media_delivery_target('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')) then
    raise exception 'FAIL: hidden media still resolves content for anon';
  end if;
  if exists (select 1 from storage.objects
             where name in ('11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg', '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.hidden.jpg')) then
    raise exception 'FAIL: hidden bytes still readable by anon';
  end if;
  if not exists (select 1 from public.media where id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') then
    raise exception 'FAIL: dismissing a report hid the media';
  end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
do $$
declare n int;
begin
  if (select status from public.media where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') <> 'hidden' then
    raise exception 'FAIL: owner cannot see that their media was hidden';
  end if;
  update public.media set caption = 'try again' where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: owner edited hidden media'; end if;
  if exists (select 1 from storage.objects
             where name in ('11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg', '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.hidden.jpg')) then
    raise exception 'FAIL: owner can still read hidden bytes';
  end if;
  if exists (select 1 from public.media_delivery_target('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')) then
    raise exception 'FAIL: owner resolves content of hidden media';
  end if;
  begin
    perform public.publish_media('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    raise exception 'FAIL: owner republished hidden media';
  exception when insufficient_privilege then null; end;
end $$;

-- A fresh upload after a hide is a separate record that publishes normally.
insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path)
values ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'dominical', date '2026-11-20', 'photo', 'image/png',
        '11111111-1111-4111-8111-111111111111/cccccccc-cccc-4ccc-8ccc-cccccccccccc.png');
reset role;
insert into storage.objects (bucket_id, name, owner, metadata) values
  ('media', '11111111-1111-4111-8111-111111111111/cccccccc-cccc-4ccc-8ccc-cccccccccccc.png',
   '11111111-1111-4111-8111-111111111111', '{"size": 99, "mimetype": "image/png"}');
select pg_temp.publish_fixture('cccccccc-cccc-4ccc-8ccc-cccccccccccc');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
do $$ begin
  if public.publish_media('cccccccc-cccc-4ccc-8ccc-cccccccccccc') <> 'already_published' then
    raise exception 'FAIL: fresh upload after hide did not publish';
  end if;
  -- Published bytes cannot be swapped: no new upload into a published record.
  begin
    insert into storage.objects (bucket_id, name, metadata)
    values ('media', '11111111-1111-4111-8111-111111111111/cccccccc-cccc-4ccc-8ccc-cccccccccccc.png',
            '{"size": 5, "mimetype": "image/png"}');
    raise exception 'FAIL: owner uploaded over published media';
  exception when insufficient_privilege then null; end;
end $$;

-- ---------------------------------------------------------------------------
-- Owner deletion: two steps, retryable, allowed for hidden media too.
-- ---------------------------------------------------------------------------
do $$
declare r text; n int;
begin
  -- Finishing before starting is refused.
  begin
    perform public.finish_media_deletion('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    raise exception 'FAIL: finished a deletion that was never started';
  exception when object_not_in_prerequisite_state then null; end;

  -- Hidden media: the owner may start deleting it; content stays unavailable.
  r := public.begin_media_deletion('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  if r <> '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.hidden.jpg' then
    raise exception 'FAIL: begin_media_deletion returned %', r;
  end if;
  if not public.media_object_deletable(r) then
    raise exception 'FAIL: owner may not remove bytes of hidden media being deleted';
  end if;
  -- Deleting grants the owner read access only for Storage's DELETE request,
  -- never for a download or a new signed link.
  if exists (select 1 from storage.objects where name = r) then
    raise exception 'FAIL: owner deleting hidden media can read (and sign) its bytes';
  end if;
  perform set_config('storage.operation', 'object.delete_many', true);
  if not exists (select 1 from storage.objects where name = r) then
    raise exception 'FAIL: owner deleting hidden media cannot pass Storage''s DELETE read check';
  end if;
  perform set_config('storage.operation', 'object.sign', true);
  if exists (select 1 from storage.objects where name = r) then
    raise exception 'FAIL: owner deleting hidden media can sign a link to its bytes';
  end if;
  perform set_config('storage.operation', '', true);
  if exists (select 1 from public.media_delivery_target('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')) then
    raise exception 'FAIL: media being deleted still resolves content';
  end if;
  -- Bytes still present (Storage removal failed or not attempted): refused,
  -- the row stays, marked for deletion, and the retry is idempotent.
  begin
    perform public.finish_media_deletion('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    raise exception 'FAIL: finished deletion while the bytes still exist';
  exception when object_not_in_prerequisite_state then null; end;
  if (select deleting_at from public.media where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') is null then
    raise exception 'FAIL: refused deletion lost its pending state';
  end if;
  r := public.begin_media_deletion('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');

  if public.media_rendition_for_deletion('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
      is distinct from current_setting('tests.photo_rendition') then
    raise exception 'FAIL: owner was not given the copy to remove during deletion';
  end if;

  -- Published clip being deleted leaves every view at once.
  perform public.begin_media_deletion('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
  update public.media set caption = 'late edit' where id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: edited media that is being deleted'; end if;
  begin
    perform public.publish_media('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    raise exception 'FAIL: publish accepted media being deleted';
  exception when object_not_in_prerequisite_state then null; end;

  -- A draft with no upload finishes immediately; retries are harmless.
  perform public.begin_media_deletion('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee');
  if public.media_object_uploadable('11111111-1111-4111-8111-111111111111/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee.jpg') then
    raise exception 'FAIL: upload still accepted for media being deleted';
  end if;
  r := public.finish_media_deletion('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee');
  if r <> 'deleted' then raise exception 'FAIL: finish returned %', r; end if;
  r := public.finish_media_deletion('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee');
  if r <> 'already_deleted' then raise exception 'FAIL: finish retry returned %', r; end if;
end $$;

-- Media being deleted is invisible to everyone else and unreportable.
select set_config('request.jwt.claims', '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated"}', true);
do $$ begin
  if exists (select 1 from public.media where id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') then
    raise exception 'FAIL: media being deleted still visible';
  end if;
  if exists (select 1 from storage.objects
             where name = '11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.mp4') then
    raise exception 'FAIL: bytes of media being deleted still readable';
  end if;
  begin
    insert into public.reports (media_id, reason) values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'spam');
    raise exception 'FAIL: reported media being deleted';
  exception when insufficient_privilege then null; end;
end $$;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  if exists (select 1 from public.media where id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') then
    raise exception 'FAIL: anon sees media being deleted';
  end if;
  if exists (select 1 from public.media_delivery_target('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')) then
    raise exception 'FAIL: anon resolves content of media being deleted';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Audit and account cleanup.
-- ---------------------------------------------------------------------------
reset role;
do $$ begin
  -- The owner's account cannot be removed while it owns media rows.
  begin
    delete from auth.users where id = '11111111-1111-4111-8111-111111111111';
    raise exception 'FAIL: deleted an account that still owns media';
  exception when foreign_key_violation or object_not_in_prerequisite_state then null; end;

  -- What finish_media_deletion does once the bytes are gone; the audit stays.
  delete from public.media where owner_id = '11111111-1111-4111-8111-111111111111';
  if (select count(*) from public.moderation_actions
      where media_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
        and media_owner_id = '11111111-1111-4111-8111-111111111111') <> 1 then
    raise exception 'FAIL: hide audit lost when the media row was deleted';
  end if;
  if (select count(*) from public.moderation_actions
      where action = 'dismiss_report'
        and media_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
        and media_owner_id = '11111111-1111-4111-8111-111111111111'
        and moderator_id = '44444444-4444-4444-8444-444444444444') <> 1 then
    raise exception 'FAIL: dismiss audit lost when the media row was deleted';
  end if;

  -- These test-only Storage rows have no backing bytes and roll back.
  perform set_config('storage.allow_delete_query', 'true', true);
  delete from storage.objects where bucket_id = 'media'
    and name like '11111111-1111-4111-8111-111111111111/%';
  perform set_config('storage.allow_delete_query', 'false', true);

  -- With no media left, the accounts go; the audit outlives them too.
  delete from auth.users where id in ('11111111-1111-4111-8111-111111111111', '44444444-4444-4444-8444-444444444444');
  if exists (select 1 from public.profiles where id = '11111111-1111-4111-8111-111111111111') then
    raise exception 'FAIL: profile survived account deletion';
  end if;
  if (select count(*) from public.moderation_actions
      where moderator_id is null
        and media_owner_id = '11111111-1111-4111-8111-111111111111'
        and media_id in (
          'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          '99999999-9999-4999-8999-999999999999'
        )) <> 3 then
    raise exception 'FAIL: audit rows lost or kept the deleted moderator id';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Account cleanup racing the owner's own uploads: once begin_account_deletion
-- has run, the owner gets no new draft row and no new upload; others are
-- unaffected. (The real overlap is exercised by mvp.integration.mts.)
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated","session_id":"bac00000-0000-4000-8000-000000000003"}', true);
insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path) values
  ('77777777-7777-4777-8777-777777777777', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
   '33333333-3333-4333-8333-333333333333/77777777-7777-4777-8777-777777777777.jpg');
do $$ begin
  if not public.begin_password_setup() then
    raise exception 'FAIL: active native owner could not begin password setup';
  end if;
  if not public.media_object_uploadable('33333333-3333-4333-8333-333333333333/77777777-7777-4777-8777-777777777777.jpg') then
    raise exception 'FAIL: owner cannot upload to their own draft';
  end if;
  begin
    perform public.begin_account_deletion('33333333-3333-4333-8333-333333333333');
    raise exception 'FAIL: a signed-in user started an account deletion';
  exception when insufficient_privilege then null; end;
  begin
    perform public.finish_account_media_deletion('33333333-3333-4333-8333-333333333333');
    raise exception 'FAIL: a signed-in user finalized an account deletion';
  exception when insufficient_privilege then null; end;
  begin
    perform 1 from public.account_deletions;
    raise exception 'FAIL: account_deletions is readable by users';
  exception when insufficient_privilege then null; end;
end $$;

reset role;
update auth.users set encrypted_password = 'synthetic-pending-change'
where id = '33333333-3333-4333-8333-333333333333';
set local role service_role;
do $$ begin
  begin
    perform public.finish_account_media_deletion('33333333-3333-4333-8333-333333333333');
    raise exception 'FAIL: finalized an account deletion before marking it';
  exception when object_not_in_prerequisite_state then null; end;
  if public.begin_account_deletion('33333333-3333-4333-8333-333333333333') <> 1 then
    raise exception 'FAIL: begin_account_deletion did not mark the owner''s draft';
  end if;
  if public.begin_account_deletion('33333333-3333-4333-8333-333333333333') <> 0 then
    raise exception 'FAIL: begin_account_deletion is not idempotent';
  end if;
  if (select storage_path from public.media where owner_id = '33333333-3333-4333-8333-333333333333')
      is distinct from '33333333-3333-4333-8333-333333333333/77777777-7777-4777-8777-777777777777.jpg' then
    raise exception 'FAIL: service role cannot read the marked owner''s storage path';
  end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated","session_id":"bac00000-0000-4000-8000-000000000003"}', true);
do $$ begin
  begin
    perform public.begin_media_deletion('77777777-7777-4777-8777-777777777777');
    raise exception 'FAIL: inactive owner could begin owner media deletion';
  exception when insufficient_privilege then null; end;
  begin
    perform public.finish_media_deletion('77777777-7777-4777-8777-777777777777');
    raise exception 'FAIL: inactive owner could finish owner media deletion';
  exception when insufficient_privilege then null; end;
  if public.finish_password_setup() or public.begin_password_setup() then
    raise exception 'FAIL: inactive native owner could advance password setup';
  end if;
  if public.media_object_uploadable('33333333-3333-4333-8333-333333333333/77777777-7777-4777-8777-777777777777.jpg') then
    raise exception 'FAIL: upload allowed for an account being deleted';
  end if;
  begin
    insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path)
    values ('88888888-8888-4888-8888-888888888888', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
            '33333333-3333-4333-8333-333333333333/88888888-8888-4888-8888-888888888888.jpg');
    raise exception 'FAIL: new draft accepted for an account being deleted';
  exception when insufficient_privilege then null; end;
end $$;

select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path) values
  ('66666666-6666-4666-8666-666666666666', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
   '22222222-2222-4222-8222-222222222222/66666666-6666-4666-8666-666666666666.jpg');
do $$ begin
  if not public.media_object_uploadable('22222222-2222-4222-8222-222222222222/66666666-6666-4666-8666-666666666666.jpg') then
    raise exception 'FAIL: another owner was blocked by someone else''s account deletion';
  end if;
end $$;

-- The deletion record goes with the account.
set local role service_role;
do $$ begin
  if public.finish_account_media_deletion('33333333-3333-4333-8333-333333333333') <> 1 then
    raise exception 'FAIL: service role did not finalize the marked owner''s media';
  end if;
  if public.finish_account_media_deletion('33333333-3333-4333-8333-333333333333') <> 0 then
    raise exception 'FAIL: finish_account_media_deletion is not idempotent';
  end if;
  if not exists (select 1 from public.media where owner_id = '22222222-2222-4222-8222-222222222222') then
    raise exception 'FAIL: finalizing one account removed another owner''s media';
  end if;
end $$;

reset role;
do $$ begin
  delete from auth.users where id = '33333333-3333-4333-8333-333333333333';
  if not public.finish_canonical_account_deletion('33333333-3333-4333-8333-333333333333')
     or public.finish_canonical_account_deletion('33333333-3333-4333-8333-333333333333') then
    raise exception 'FAIL: canonical finalization was missing or not repeatable';
  end if;
  if exists (select 1 from public.account_deletions) then
    raise exception 'FAIL: account_deletions kept a row for a deleted account';
  end if;
end $$;

select 'scaled_back_mvp.sql: all checks passed' as result;

-- Existing passwords and client-controlled metadata cannot opt in to a
-- password grant. A new password must be recorded by the same setup session.
insert into auth.users (id, aud, role, email, encrypted_password, raw_user_meta_data)
values ('ad2509e7-93aa-40d0-9f2f-9dd1d95b3627', 'authenticated', 'authenticated',
  'auth-policy@example.test', 'synthetic-old', '{"password_login_enabled":true}');

do $$ begin
  if has_function_privilege('anon', 'public.begin_password_setup()', 'execute') or
     has_function_privilege('authenticated', 'public.beachhero_access_token(jsonb)', 'execute') or
     has_function_privilege('anon', 'public.beachhero_password_verification(jsonb)', 'execute') or
     has_function_privilege('authenticated', 'public.beachhero_password_verification(jsonb)', 'execute') then
    raise exception 'FAIL: password setup or the Auth hook is exposed to the wrong role';
  end if;
  if not public.beachhero_access_token(
    '{"user_id":"ad2509e7-93aa-40d0-9f2f-9dd1d95b3627","authentication_method":"password","claims":{}}'
  ) ? 'error' then
    raise exception 'FAIL: a historical password received a session';
  end if;
  if public.beachhero_password_verification(
    '{"user_id":"ad2509e7-93aa-40d0-9f2f-9dd1d95b3627","valid":true}'
  ) <> '{"decision":"reject","message":"Invalid login credentials","should_logout_user":false}'::jsonb then
    raise exception 'FAIL: a historical password did not use the native invalid-credentials rejection';
  end if;
  if public.beachhero_password_verification(
    '{"user_id":"ad2509e7-93aa-40d0-9f2f-9dd1d95b3627","valid":false}'
  ) <> '{"decision":"continue"}'::jsonb then
    raise exception 'FAIL: an incorrect password did not use normal Auth verification';
  end if;
  if not public.beachhero_access_token(
    '{"user_id":"ad2509e7-93aa-40d0-9f2f-9dd1d95b3627","authentication_method":"token_refresh","claims":{"amr":[{"method":"password"}]}}'
  ) ? 'error' then
    raise exception 'FAIL: a historical password session was refreshed';
  end if;
  if not public.beachhero_access_token(
    '{"user_id":"ad2509e7-93aa-40d0-9f2f-9dd1d95b3627","authentication_method":"otp","claims":{}}'
  ) ? 'claims' then
    raise exception 'FAIL: an existing account was blocked from using an email link';
  end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"ad2509e7-93aa-40d0-9f2f-9dd1d95b3627","session_id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
do $$ begin
  if public.password_login_enabled() or not public.begin_password_setup() then
    raise exception 'FAIL: existing password was enabled or setup did not start';
  end if;
  if public.finish_password_setup() then
    raise exception 'FAIL: password opt-in accepted without a new password';
  end if;
end $$;

reset role;
update auth.users set encrypted_password = 'synthetic-new'
where id = 'ad2509e7-93aa-40d0-9f2f-9dd1d95b3627';

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"ad2509e7-93aa-40d0-9f2f-9dd1d95b3627","session_id":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}', true);
do $$ begin
  if public.finish_password_setup() then
    raise exception 'FAIL: a different session could finish password setup';
  end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"ad2509e7-93aa-40d0-9f2f-9dd1d95b3627","session_id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
do $$ begin
  if not public.finish_password_setup() then
    raise exception 'FAIL: authenticated password setup could not finish';
  end if;
  if not public.password_login_enabled() then
    raise exception 'FAIL: authenticated password setup did not enable the password';
  end if;
end $$;

reset role;
do $$ begin
  if public.beachhero_password_verification(
    '{"user_id":"ad2509e7-93aa-40d0-9f2f-9dd1d95b3627","valid":true}'
  ) <> '{"decision":"continue"}'::jsonb then
    raise exception 'FAIL: the password set in Settings was rejected';
  end if;
end $$;
update auth.users set encrypted_password = 'synthetic-provider-update'
where id = 'ad2509e7-93aa-40d0-9f2f-9dd1d95b3627';
do $$ begin
  if not public.beachhero_access_token(
    '{"user_id":"ad2509e7-93aa-40d0-9f2f-9dd1d95b3627","authentication_method":"password","claims":{}}'
  ) ? 'error' then
    raise exception 'FAIL: changing the password outside setup retained the opt-in';
  end if;
end $$;
select 'password opt-in: all checks passed' as result;

-- The identity bridge resolves a stable realm and never silently replaces a mapping.
do $$
declare
  first_account uuid;
  second_account uuid;
  native_account constant uuid := 'ad2509e7-93aa-40d0-9f2f-9dd1d95b3627';
  realm constant text := 'urn:beachhero:identity:better-auth:primary';
begin
  if has_function_privilege('anon', 'beachhero_private.resolve_better_auth_account(text,text)', 'execute') or
      has_function_privilege('authenticated', 'beachhero_private.resolve_better_auth_account(text,text)', 'execute') or
      has_function_privilege('authenticated', 'beachhero_private.link_verified_native_account(text,text,uuid)', 'execute') or
      has_function_privilege('authenticated', 'public.finish_canonical_account_deletion(uuid)', 'execute') or
      has_function_privilege('authenticated', 'beachhero_private.prepare_better_auth_sign_in(text,text)', 'execute') or
      has_function_privilege('authenticated', 'beachhero_private.complete_better_auth_link(text,text,uuid)', 'execute') or
      has_function_privilege('beachhero_identity_bridge', 'beachhero_private.resolve_better_auth_account(text,text)', 'execute') or
      has_function_privilege('beachhero_identity_bridge', 'beachhero_private.link_verified_native_account(text,text,uuid)', 'execute') or
      has_table_privilege('beachhero_identity_bridge', 'beachhero_private.better_auth_identities', 'INSERT, UPDATE, DELETE') then
    raise exception 'FAIL: the identity mapping is writable outside the trusted resolver';
  end if;
  first_account := beachhero_private.resolve_better_auth_account(realm, 'synthetic-subject');
  second_account := beachhero_private.resolve_better_auth_account(realm, 'other-subject');
  if first_account = second_account or
      first_account <> beachhero_private.account_for_better_auth(realm, 'synthetic-subject') then
    raise exception 'FAIL: the canonical UUID is unstable or shared across subjects';
  end if;
  begin
    perform beachhero_private.resolve_better_auth_account('http://127.0.0.1:38461', 'synthetic-subject');
    raise exception 'FAIL: mutable web origin was accepted as an identity realm';
  exception when invalid_parameter_value then null; end;
  update auth.users set email_confirmed_at = now() where id = native_account;
  if beachhero_private.link_verified_native_account(realm, 'synthetic-subject', native_account)
      or not beachhero_private.link_verified_native_account(realm, 'unused-subject', native_account)
      or beachhero_private.link_verified_native_account(realm, 'conflicting-subject', native_account) then
    raise exception 'FAIL: the link operation replaced a conflicting account or rejected a valid link';
  end if;
  if not exists (select 1 from public.profiles where id = first_account and not is_moderator) then
    raise exception 'FAIL: a new identity has no default photographer profile';
  end if;
end $$;
select 'Better Auth identity bridge: all checks passed' as result;
-- Legacy metadata is preserved, with no readable bytes until a validated rendition exists.
reset role;
insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at)
values ('a0430000-0000-4000-8000-000000000001', 'ad2509e7-93aa-40d0-9f2f-9dd1d95b3627',
  'dominical', date '2026-11-21', 'clip', 'video/mp4',
  'ad2509e7-93aa-40d0-9f2f-9dd1d95b3627/a0430000-0000-4000-8000-000000000001.mp4', 'published', now());
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  -- Without a validated public copy the row is not listed to guests, but the id answers "preparing".
  if exists (select 1 from public.media where id = 'a0430000-0000-4000-8000-000000000001') then
    raise exception 'FAIL: legacy clip without a public copy is listed to guests';
  end if;
  if (select count(*) from public.media_delivery_target('a0430000-0000-4000-8000-000000000001')
        where state = 'preparing' and delivery_key is null and private_path is null) <> 1
     or (select count(*) from public.media_delivery_target('a0430000-0000-4000-8000-000000000001')) <> 1 then
    raise exception 'FAIL: legacy clip does not answer preparing';
  end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"ad2509e7-93aa-40d0-9f2f-9dd1d95b3627","role":"authenticated"}', true);
do $$ begin
  if not exists (select 1 from public.media where id = 'a0430000-0000-4000-8000-000000000001') then
    raise exception 'FAIL: legacy clip became private to its owner';
  end if;
  begin
    perform public.publish_media('a0430000-0000-4000-8000-000000000001');
    raise exception 'FAIL: legacy publication with no original was treated as ready';
  exception when no_data_found then null; end;
end $$;
reset role;
do $$ begin
  if has_function_privilege('authenticated', 'beachhero_private.legacy_publication_batch(uuid,integer)', 'execute')
    or has_function_privilege('beachhero_clip_verifier', 'beachhero_private.legacy_publication_batch(uuid,integer)', 'execute')
    or has_function_privilege('beachhero_clip_verifier', 'beachhero_private.legacy_publication_coverage_page(uuid)', 'execute')
    or has_function_privilege('anon', 'beachhero_private.legacy_publication_coverage_page(uuid)', 'execute')
    or has_function_privilege('authenticated', 'beachhero_private.legacy_publication_coverage_page(uuid)', 'execute')
    or not has_function_privilege('beachhero_legacy_backfill', 'beachhero_private.legacy_publication_coverage_page(uuid)', 'execute')
    or has_function_privilege('beachhero_clip_verifier', 'beachhero_private.finish_legacy_publication(uuid,uuid,uuid,text,text,integer,uuid,integer,bigint)', 'execute')
    or has_function_privilege('beachhero_legacy_backfill', 'beachhero_private.finish_media_publication(uuid,uuid,uuid,text,text,integer,uuid,integer,bigint)', 'execute')
    or has_table_privilege('beachhero_legacy_backfill', 'beachhero_private.media_renditions', 'SELECT, INSERT, UPDATE')
    or not has_function_privilege('beachhero_legacy_backfill', 'beachhero_private.legacy_publication_batch(uuid,integer)', 'execute') then
    raise exception 'FAIL: backfill and normal publishing share broader privileges than intended';
  end if;
end $$;
-- A missing account is normally prevented by the media foreign key.
-- Exercise the classification without disabling constraints in the fixtures.
do $$ begin
  if beachhero_private.legacy_publication_state(
    '76000000-0000-4000-8000-000000000001', '76000000-0000-4000-8000-000000000002', 'photo', 'image/jpeg', 'synthetic'
  ) <> 'missing_account' then
    raise exception 'FAIL: unavailable media with a missing account has the wrong coverage reason';
  end if;
end $$;
select 'clip duration policy: all checks passed' as result;

rollback;

\ir ready_fixture.sql

\ir shaka_reactions.sql

\ir public_profiles.sql

\ir profile_name_policy.sql

\ir read_side_delivery.sql

\ir public_copy_readiness.sql

\ir hosted_identity_gateway.sql
