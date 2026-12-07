-- HERO-3 read-side delivery: non-owner reads never expose the photographer's
-- stable account id or an original object path; public delivery needs a
-- published rendition and treats hidden, deleting and unknown ids alike.
-- Synthetic fixtures only; one transaction, rolled back.
begin;

insert into auth.users (id, aud, role, email) values
  ('61300000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'delivery-owner@example.test'),
  ('61300000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'delivery-other@example.test'),
  ('61300000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'delivery-moderator@example.test'),
  ('61300000-0000-4000-8000-000000000004', 'authenticated', 'authenticated', 'delivery-visible@example.test');
update public.profiles set is_moderator = true where id = '61300000-0000-4000-8000-000000000003';
-- Owner 1 keeps attribution hidden. Owner 4 has a visible public profile.
update public.profiles set username = 'visible_surfer' where id = '61300000-0000-4000-8000-000000000004';

-- READY published with a rendition; LEGACY published without one; DRAFT; HIDDEN; GONE deleting.
insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at,
  hidden_at, hidden_reason, deleting_at) values
  ('61300000-0000-4000-8001-000000000001', '61300000-0000-4000-8000-000000000001', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
   '61300000-0000-4000-8000-000000000001/61300000-0000-4000-8001-000000000001.jpg', 'published', now(), null, null, null),
  ('61300000-0000-4000-8001-000000000002', '61300000-0000-4000-8000-000000000001', 'dominical', date '2026-11-20', 'clip', 'video/mp4',
   '61300000-0000-4000-8000-000000000001/61300000-0000-4000-8001-000000000002.mp4', 'published', now(), null, null, null),
  ('61300000-0000-4000-8001-000000000003', '61300000-0000-4000-8000-000000000001', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
   '61300000-0000-4000-8000-000000000001/61300000-0000-4000-8001-000000000003.jpg', 'draft', null, null, null, null),
  ('61300000-0000-4000-8001-000000000004', '61300000-0000-4000-8000-000000000001', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
   '61300000-0000-4000-8000-000000000001/61300000-0000-4000-8001-000000000004.jpg', 'hidden', now(), now(), 'Synthetic reason', null),
  ('61300000-0000-4000-8001-000000000005', '61300000-0000-4000-8000-000000000001', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
   '61300000-0000-4000-8000-000000000001/61300000-0000-4000-8001-000000000005.jpg', 'published', now(), null, null, now()),
  ('61300000-0000-4000-8001-000000000006', '61300000-0000-4000-8000-000000000004', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
   '61300000-0000-4000-8000-000000000004/61300000-0000-4000-8001-000000000006.jpg', 'published', now(), null, null, null);

insert into storage.objects (id, bucket_id, name, owner, version, metadata)
select o_id::uuid, 'media', o_name, o_owner::uuid, 'v-' || o_id, o_meta::jsonb from (values
  ('61300000-0000-4000-8002-000000000001', '61300000-0000-4000-8000-000000000001/61300000-0000-4000-8001-000000000001.jpg', '61300000-0000-4000-8000-000000000001', '{"size": 1000, "mimetype": "image/jpeg", "eTag": "orig-1"}'),
  ('61300000-0000-4000-8002-000000000002', '61300000-0000-4000-8000-000000000001/61300000-0000-4000-8001-000000000002.mp4', '61300000-0000-4000-8000-000000000001', '{"size": 2000, "mimetype": "video/mp4", "eTag": "orig-2"}'),
  ('61300000-0000-4000-8002-000000000003', '61300000-0000-4000-8000-000000000001/61300000-0000-4000-8001-000000000003.jpg', '61300000-0000-4000-8000-000000000001', '{"size": 3000, "mimetype": "image/jpeg", "eTag": "orig-3"}'),
  ('61300000-0000-4000-8002-000000000004', '61300000-0000-4000-8000-000000000001/61300000-0000-4000-8001-000000000004.jpg', '61300000-0000-4000-8000-000000000001', '{"size": 4000, "mimetype": "image/jpeg", "eTag": "orig-4"}'),
  ('61300000-0000-4000-8002-000000000006', '61300000-0000-4000-8000-000000000004/61300000-0000-4000-8001-000000000006.jpg', '61300000-0000-4000-8000-000000000004', '{"size": 6000, "mimetype": "image/jpeg", "eTag": "orig-6"}'),
  -- Renditions of the two ready captures and of the hidden one.
  ('61300000-0000-4000-8003-000000000001', '61300000-0000-4000-8000-000000000001/rendition-61300000-0000-4000-8003-000000000001.webp', '61300000-0000-4000-8000-000000000001', '{"size": 111, "mimetype": "image/webp", "eTag": "r-1"}'),
  ('61300000-0000-4000-8003-000000000002', '61300000-0000-4000-8000-000000000001/rendition-61300000-0000-4000-8003-000000000002.mp4', '61300000-0000-4000-8000-000000000001', '{"size": 222, "mimetype": "video/mp4", "eTag": "r-2"}'),
  ('61300000-0000-4000-8003-000000000004', '61300000-0000-4000-8000-000000000001/rendition-61300000-0000-4000-8003-000000000004.webp', '61300000-0000-4000-8000-000000000001', '{"size": 444, "mimetype": "image/webp", "eTag": "r-4"}'),
  ('61300000-0000-4000-8003-000000000006', '61300000-0000-4000-8000-000000000004/rendition-61300000-0000-4000-8003-000000000006.webp', '61300000-0000-4000-8000-000000000004', '{"size": 666, "mimetype": "image/webp", "eTag": "r-6"}'),
  ('61300000-0000-4000-8003-000000000005', '61300000-0000-4000-8000-000000000001/rendition-61300000-0000-4000-8003-000000000005.webp', '61300000-0000-4000-8000-000000000001', '{"size": 555, "mimetype": "image/webp", "eTag": "r-5"}')
) as t(o_id, o_name, o_owner, o_meta);

insert into beachhero_private.media_renditions (media_id, storage_path, content_type, object_id, revision, byte_size)
select m_id::uuid, o.name, o.metadata->>'mimetype', o.id, o.version, (o.metadata->>'size')::bigint
from (values
  ('61300000-0000-4000-8001-000000000001', '61300000-0000-4000-8003-000000000001'),
  ('61300000-0000-4000-8001-000000000002', '61300000-0000-4000-8003-000000000002'),
  ('61300000-0000-4000-8001-000000000004', '61300000-0000-4000-8003-000000000004'),
  ('61300000-0000-4000-8001-000000000005', '61300000-0000-4000-8003-000000000005'),
  ('61300000-0000-4000-8001-000000000006', '61300000-0000-4000-8003-000000000006')
) as r(m_id, o_id) join storage.objects o on o.id = r.o_id::uuid;
-- LEGACY (no rendition): a published capture whose public copy is not prepared yet.
insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at) values
  ('61300000-0000-4000-8001-000000000007', '61300000-0000-4000-8000-000000000001', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
   '61300000-0000-4000-8000-000000000001/61300000-0000-4000-8001-000000000007.jpg', 'published', now());

-- ---------------------------------------------------------------------------
-- Column and function privileges.
-- ---------------------------------------------------------------------------
do $$
declare
  col text;
begin
  foreach col in array array['owner_id', 'storage_path', 'quarantine_path', 'quarantine_object_id',
    'hidden_by', 'hidden_reason', 'hidden_at', 'created_at', 'updated_at'] loop
    if has_column_privilege('anon', 'public.media', col, 'SELECT')
       or has_column_privilege('authenticated', 'public.media', col, 'SELECT') then
      raise exception 'FAIL: % is readable by anon or a signed-in visitor', col;
    end if;
  end loop;
  foreach col in array array['id', 'beach_id', 'captured_on', 'kind', 'content_type', 'byte_size', 'caption',
    'status', 'published_at', 'deleting_at'] loop
    if not has_column_privilege('anon', 'public.media', col, 'SELECT')
       or not has_column_privilege('authenticated', 'public.media', col, 'SELECT') then
      raise exception 'FAIL: public column % lost its grant', col;
    end if;
  end loop;
  if to_regprocedure('public.media_content_path(uuid)') is not null then
    raise exception 'FAIL: the path-returning lookup still exists';
  end if;
  if has_function_privilege('anon', 'public.published_media_rendition(uuid)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.published_media_rendition(uuid)', 'EXECUTE')
     or not has_function_privilege('beachhero_media_reader', 'public.published_media_rendition(uuid)', 'EXECUTE')
     or has_function_privilege('anon', 'public.own_media(integer)', 'EXECUTE')
     or has_function_privilege('anon', 'public.media_viewer_state(uuid)', 'EXECUTE')
     or not has_function_privilege('anon', 'public.media_delivery_target(uuid)', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.media_delivery_target(uuid)', 'EXECUTE') then
    raise exception 'FAIL: delivery function grants are wrong';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Guests and signed-in non-owners.
-- ---------------------------------------------------------------------------
create function public.bh_assert_hidden_attribution() returns void language plpgsql as $$
declare
  t record;
begin
  begin perform owner_id from public.media limit 1;
    raise exception 'FAIL: owner_id is readable'; exception when insufficient_privilege then null; end;
  begin perform storage_path from public.media limit 1;
    raise exception 'FAIL: storage_path is readable'; exception when insufficient_privilege then null; end;
  begin perform * from public.media limit 1;
    raise exception 'FAIL: select * exposes private columns'; exception when insufficient_privilege then null; end;
  begin perform id from public.media where owner_id = '61300000-0000-4000-8000-000000000001';
    raise exception 'FAIL: media can be filtered by owner'; exception when insufficient_privilege then null; end;
  begin perform hidden_reason from public.media limit 1;
    raise exception 'FAIL: hidden_reason is readable'; exception when insufficient_privilege then null; end;

  -- A published capture with a rendition: ready, opaque, no owner, no path.
  select * into t from public.media_delivery_target('61300000-0000-4000-8001-000000000001');
  if t.state is distinct from 'ready' or t.audience <> 'public' or t.private_path is not null
     or t.content_type <> 'image/webp' or t.byte_length <> 111
     or t.delivery_key <> '61300000-0000-4000-8003-000000000001' or t.revision <> 'v-61300000-0000-4000-8003-000000000001' then
    raise exception 'FAIL: public target is wrong: %', to_jsonb(t);
  end if;
  if to_jsonb(t)::text ~* '61300000-0000-4000-8000-00000000000[14]|jpg|rendition-' then
    raise exception 'FAIL: public target names an owner or a path: %', to_jsonb(t);
  end if;
  select * into t from public.media_delivery_target('61300000-0000-4000-8001-000000000002');
  if t.state is distinct from 'ready' or t.content_type <> 'video/mp4' or t.kind <> 'clip' or t.byte_length <> 222 then
    raise exception 'FAIL: public clip target is wrong';
  end if;
  -- Published without a rendition: preparing, never the original.
  select * into t from public.media_delivery_target('61300000-0000-4000-8001-000000000007');
  if t.state is distinct from 'preparing' or t.delivery_key is not null or t.private_path is not null or t.byte_length is not null then
    raise exception 'FAIL: legacy capture is not preparing: %', to_jsonb(t);
  end if;
  -- Draft, hidden, deleting and unknown ids have no row at all.
  if exists (select 1 from public.media_delivery_target('61300000-0000-4000-8001-000000000003'))
     or exists (select 1 from public.media_delivery_target('61300000-0000-4000-8001-000000000004'))
     or exists (select 1 from public.media_delivery_target('61300000-0000-4000-8001-000000000005'))
     or exists (select 1 from public.media_delivery_target('61300000-0000-4000-8001-0000000000ff')) then
    raise exception 'FAIL: a non-public capture resolves for a non-owner';
  end if;
  -- Credit is explicit: a visible profile names its username only.
  if (select username from public.capture_profile_credit('61300000-0000-4000-8001-000000000006')) is distinct from 'visible_surfer'
     or exists (select 1 from public.capture_profile_credit('61300000-0000-4000-8001-000000000001')) then
    raise exception 'FAIL: public credit is wrong';
  end if;
  if exists (select 1 from public.public_profile('visible_surfer') p
      where to_jsonb(p)::text ~* '61300000-0000-4000-8000-00000000000[14]') then
    raise exception 'FAIL: the public profile exposes an account id';
  end if;
  -- Owner-only functions return nothing to anyone else.
end;
$$;

grant execute on function public.bh_assert_hidden_attribution() to anon, authenticated;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select public.bh_assert_hidden_attribution();

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"61300000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select public.bh_assert_hidden_attribution();
do $$ begin
  if exists (select 1 from public.own_media()) or exists (select 1 from public.own_media_upload('61300000-0000-4000-8001-000000000001')) then
    raise exception 'FAIL: a non-owner reads another account''s rows through the owner functions';
  end if;
  if (select is_owner from public.media_viewer_state('61300000-0000-4000-8001-000000000001')) is distinct from false
     or (select hidden_reason from public.media_viewer_state('61300000-0000-4000-8001-000000000001')) is not null
     or exists (select 1 from public.media_viewer_state('61300000-0000-4000-8001-000000000004')) then
    raise exception 'FAIL: viewer state leaks to a non-owner';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- The owner and a moderator.
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"61300000-0000-4000-8000-000000000001","role":"authenticated"}', true);
do $$
declare
  t record;
begin
  if (select count(*) from public.own_media()) <> 6 or (select count(*) from public.own_media(2)) <> 2 then
    raise exception 'FAIL: the owner cannot list their own captures';
  end if;
  if (select storage_path from public.own_media_upload('61300000-0000-4000-8001-000000000003'))
     is distinct from '61300000-0000-4000-8000-000000000001/61300000-0000-4000-8001-000000000003.jpg' then
    raise exception 'FAIL: the owner cannot resume their own upload';
  end if;
  if (select is_owner from public.media_viewer_state('61300000-0000-4000-8001-000000000003')) is distinct from true then
    raise exception 'FAIL: the owner is not recognized';
  end if;
  if (select hidden_reason from public.media_viewer_state('61300000-0000-4000-8001-000000000004')) is distinct from 'Synthetic reason' then
    raise exception 'FAIL: the owner cannot read the moderation reason';
  end if;
  -- A published capture is delivered from its rendition even to its owner.
  select * into t from public.media_delivery_target('61300000-0000-4000-8001-000000000001');
  if t.audience <> 'public' or t.private_path is not null or t.content_type <> 'image/webp' then
    raise exception 'FAIL: the owner is served the original of a published capture: %', to_jsonb(t);
  end if;
  -- An owner's draft is theirs to preview, from the stored file.
  select * into t from public.media_delivery_target('61300000-0000-4000-8001-000000000003');
  if t.audience <> 'owner' or t.content_type <> 'image/jpeg' or t.byte_length <> 3000
     or t.private_path <> '61300000-0000-4000-8000-000000000001/61300000-0000-4000-8001-000000000003.jpg' then
    raise exception 'FAIL: the owner cannot preview their draft';
  end if;
  -- Hidden items are for moderators only.
  if exists (select 1 from public.media_delivery_target('61300000-0000-4000-8001-000000000004'))
     or exists (select 1 from public.media_delivery_target('61300000-0000-4000-8001-000000000005')) then
    raise exception 'FAIL: the owner resolves hidden or deleting media';
  end if;
  if (select state from public.media_delivery_target('61300000-0000-4000-8001-000000000007')) <> 'preparing' then
    raise exception 'FAIL: the owner of a legacy capture is not told it is preparing';
  end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"61300000-0000-4000-8000-000000000003","role":"authenticated"}', true);
do $$
declare
  t record;
begin
  select * into t from public.media_delivery_target('61300000-0000-4000-8001-000000000004');
  if t.audience <> 'moderator' or t.private_path is distinct from '61300000-0000-4000-8000-000000000001/61300000-0000-4000-8001-000000000004.jpg' then
    raise exception 'FAIL: the moderator cannot review hidden media: %', to_jsonb(t);
  end if;
  select * into t from public.media_delivery_target('61300000-0000-4000-8001-000000000001');
  if t.audience <> 'public' or t.private_path is not null then
    raise exception 'FAIL: the moderator is served the original of a published capture';
  end if;
  if exists (select 1 from public.media_delivery_target('61300000-0000-4000-8001-000000000005')) then
    raise exception 'FAIL: the moderator resolves media being deleted';
  end if;
  if (select hidden_reason from public.media_viewer_state('61300000-0000-4000-8001-000000000004')) is distinct from 'Synthetic reason' then
    raise exception 'FAIL: the moderator cannot read the reason';
  end if;
  begin perform owner_id from public.media limit 1;
    raise exception 'FAIL: moderators read owner_id by column'; exception when insufficient_privilege then null; end;
end $$;

-- ---------------------------------------------------------------------------
-- The server-only reader: renditions of published captures only.
-- ---------------------------------------------------------------------------
set local role beachhero_media_reader;
select set_config('request.jwt.claims', '{"role":"beachhero_media_reader"}', true);
select set_config('storage.operation', 'object.get_authenticated', true);
do $$
declare
  names text[];
begin
  if (select storage_path from public.published_media_rendition('61300000-0000-4000-8001-000000000001'))
       is distinct from '61300000-0000-4000-8000-000000000001/rendition-61300000-0000-4000-8003-000000000001.webp'
     or exists (select 1 from public.published_media_rendition('61300000-0000-4000-8001-000000000007'))
     or exists (select 1 from public.published_media_rendition('61300000-0000-4000-8001-000000000004'))
     or exists (select 1 from public.published_media_rendition('61300000-0000-4000-8001-000000000005')) then
    raise exception 'FAIL: the reader lookup does not follow publication';
  end if;
  select array_agg(name order by name) into names from storage.objects where bucket_id = 'media';
  if names is distinct from array[
      '61300000-0000-4000-8000-000000000001/rendition-61300000-0000-4000-8003-000000000001.webp',
      '61300000-0000-4000-8000-000000000001/rendition-61300000-0000-4000-8003-000000000002.mp4',
      '61300000-0000-4000-8000-000000000004/rendition-61300000-0000-4000-8003-000000000006.webp'
    ] then
    raise exception 'FAIL: the reader sees something other than published renditions: %', names;
  end if;
  begin perform owner_id from public.media limit 1;
    raise exception 'FAIL: the reader reads owner_id'; exception when insufficient_privilege then null; end;
end $$;

-- A hide or a deletion ends reader delivery at once, and only the next
-- request's lookup is needed to see it.
reset role;
update public.media set status = 'hidden', hidden_at = now(), hidden_reason = 'Synthetic hide'
  where id = '61300000-0000-4000-8001-000000000001';
update public.media set deleting_at = now() where id = '61300000-0000-4000-8001-000000000002';
set local role beachhero_media_reader;
select set_config('request.jwt.claims', '{"role":"beachhero_media_reader"}', true);
select set_config('storage.operation', 'object.get_authenticated', true);
do $$ begin
  if exists (select 1 from public.published_media_rendition('61300000-0000-4000-8001-000000000001'))
     or exists (select 1 from public.published_media_rendition('61300000-0000-4000-8001-000000000002'))
     or exists (select 1 from storage.objects where bucket_id = 'media' and name like '%rendition-61300000-0000-4000-8003-00000000000_.%'
       and name not like '%000000000006%') then
    raise exception 'FAIL: a hide or deletion did not end reader delivery';
  end if;
end $$;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  if exists (select 1 from public.media_delivery_target('61300000-0000-4000-8001-000000000001'))
     or exists (select 1 from public.media_delivery_target('61300000-0000-4000-8001-000000000002')) then
    raise exception 'FAIL: hidden or deleting media still resolves for guests';
  end if;
end $$;

select 'read-side delivery policy: all checks passed' as result;
rollback;
