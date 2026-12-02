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

-- ---------------------------------------------------------------------------
-- TES-1: photographer creates drafts; drafts are private.
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path, caption) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
   '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg', 'Synthetic photo'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'dominical', date '2026-11-20', 'clip', 'video/mp4',
   '11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.mp4', 'Synthetic clip');

do $$ begin
  -- Path in another user's folder is refused.
  begin
    insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path)
    values ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
            '22222222-2222-4222-8222-222222222222/dddddddd-dddd-4ddd-8ddd-dddddddddddd.jpg');
    raise exception 'FAIL: inserted media into another user''s folder';
  exception when check_violation then null; end;

  -- Status cannot be chosen on insert.
  begin
    insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path, status)
    values ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
            '11111111-1111-4111-8111-111111111111/dddddddd-dddd-4ddd-8ddd-dddddddddddd.jpg', 'published');
    raise exception 'FAIL: inserted media as published';
  exception when insufficient_privilege then null; end;

  -- Owner cannot be chosen on insert.
  begin
    insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path)
    values ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', '22222222-2222-4222-8222-222222222222', 'dominical',
            date '2026-11-20', 'photo', 'image/jpeg',
            '22222222-2222-4222-8222-222222222222/dddddddd-dddd-4ddd-8ddd-dddddddddddd.jpg');
    raise exception 'FAIL: inserted media for another owner';
  exception when insufficient_privilege then null; end;

  -- Future capture dates are refused.
  begin
    insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path)
    values ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'dominical', current_date + 30, 'photo', 'image/jpeg',
            '11111111-1111-4111-8111-111111111111/dddddddd-dddd-4ddd-8ddd-dddddddddddd.jpg');
    raise exception 'FAIL: accepted a future capture date';
  exception when invalid_parameter_value then null; end;

  -- Photo with a video type is refused.
  begin
    insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path)
    values ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'dominical', date '2026-11-20', 'photo', 'video/mp4',
            '11111111-1111-4111-8111-111111111111/dddddddd-dddd-4ddd-8ddd-dddddddddddd.mp4');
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
    values ('media', '11111111-1111-4111-8111-111111111111/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee.jpg',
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
  -- Wrong type on purpose: publish must refuse it.
  ('media', '11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.mp4',
   '11111111-1111-4111-8111-111111111111', '{"size": 5678, "mimetype": "image/jpeg"}');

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
  if public.media_content_path('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') is not null then
    raise exception 'FAIL: anon got a draft content path';
  end if;
end $$;

-- Publish once; retries are harmless.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
do $$
declare r text;
begin
  r := public.publish_media('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  if r <> 'published' then raise exception 'FAIL: first publish returned %', r; end if;
  r := public.publish_media('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  if r <> 'already_published' then raise exception 'FAIL: retry publish returned %', r; end if;
  if (select byte_size from public.media where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') <> 1234 then
    raise exception 'FAIL: byte_size not taken from the stored object';
  end if;

  begin
    perform public.publish_media('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    raise exception 'FAIL: published a clip whose upload has the wrong type';
  exception when invalid_parameter_value then null; end;

  -- Owner can read and delete their own bytes before publishing.
  if not exists (select 1 from storage.objects
                 where name = '11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.mp4') then
    raise exception 'FAIL: owner cannot read own draft bytes';
  end if;

  -- Overwriting bytes is not possible (no UPDATE policy).
  update storage.objects set metadata = '{"size": 1, "mimetype": "image/jpeg"}'
  where name = '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg';
  if (select metadata ->> 'size' from storage.objects
      where name = '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg') <> '1234' then
    raise exception 'FAIL: owner overwrote published bytes';
  end if;
end $$;

delete from storage.objects
where name = '11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.mp4';

reset role;
insert into storage.objects (bucket_id, name, owner, metadata) values
  ('media', '11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.mp4',
   '11111111-1111-4111-8111-111111111111', '{"size": 5678, "mimetype": "video/mp4"}');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
do $$
declare n int;
begin
  if public.publish_media('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') <> 'published' then
    raise exception 'FAIL: clip did not publish after a correct upload';
  end if;
  update public.media set caption = 'Edited by owner' where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: owner could not edit caption'; end if;
end $$;

-- Owner-only changes: another user changes nothing.
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
do $$
declare n int;
begin
  update public.media set caption = 'vandal' where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: non-owner edited a caption'; end if;
  delete from public.media where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: non-owner deleted media'; end if;
  delete from storage.objects
  where name = '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: non-owner deleted bytes'; end if;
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
    raise exception 'FAIL: anon gallery does not show both published items';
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
  if public.media_content_path('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') is null then
    raise exception 'FAIL: anon cannot resolve published content';
  end if;
  if (select count(*) from storage.objects where bucket_id = 'media') <> 2 then
    raise exception 'FAIL: anon cannot read published bytes';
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
    perform public.hide_media('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'nope');
    raise exception 'FAIL: anon can call hide';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.media (beach_id, captured_on, kind, content_type, storage_path)
    values ('dominical', date '2026-11-20', 'photo', 'image/jpeg', 'x/y.jpg');
    raise exception 'FAIL: anon inserted media';
  exception when insufficient_privilege then null; end;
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
      where media_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and action = 'hide_media') <> 1 then
    raise exception 'FAIL: hide audit missing or duplicated';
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

-- After the hide: gone for everyone else, locked for the owner.
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  if exists (select 1 from public.media where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') then
    raise exception 'FAIL: hidden media still visible to anon';
  end if;
  if public.media_content_path('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') is not null then
    raise exception 'FAIL: hidden media still resolves content for anon';
  end if;
  if exists (select 1 from storage.objects
             where name = '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg') then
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
  delete from public.media where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: owner deleted hidden media'; end if;
  if exists (select 1 from storage.objects
             where name = '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg') then
    raise exception 'FAIL: owner can still read hidden bytes';
  end if;
  delete from storage.objects
  where name = '11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: owner deleted hidden bytes'; end if;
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
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
do $$
declare n int;
begin
  if public.publish_media('cccccccc-cccc-4ccc-8ccc-cccccccccccc') <> 'published' then
    raise exception 'FAIL: fresh upload after hide did not publish';
  end if;
  -- Owner deletes their published clip: row first, then bytes.
  delete from public.media where id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: owner could not delete own media'; end if;
  delete from storage.objects
  where name = '11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.mp4';
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: owner could not delete own orphaned bytes'; end if;

  -- Published bytes cannot be swapped: once published, no new upload is
  -- accepted for that record even if the owner removed the old object.
  delete from storage.objects
  where name = '11111111-1111-4111-8111-111111111111/cccccccc-cccc-4ccc-8ccc-cccccccccccc.png';
  begin
    insert into storage.objects (bucket_id, name, metadata)
    values ('media', '11111111-1111-4111-8111-111111111111/cccccccc-cccc-4ccc-8ccc-cccccccccccc.png',
            '{"size": 5, "mimetype": "image/png"}');
    raise exception 'FAIL: owner replaced the bytes of published media';
  exception when insufficient_privilege then null; end;
end $$;

reset role;
select 'scaled_back_mvp.sql: all checks passed' as result;
rollback;
