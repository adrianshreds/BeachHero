-- Object-file flows: the delete and hide flows get object ids, never paths, and
-- only for the right actor. Synthetic fixtures; one transaction, rolled back.
begin;

insert into auth.users (id, aud, role, email) values
  ('62100000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'files-owner@example.test'),
  ('62100000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'files-other@example.test'),
  ('62100000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'files-moderator@example.test');
update public.profiles set is_moderator = true where id = '62100000-0000-4000-8000-000000000003';

-- A: published clip with a public copy, being deleted. B: published photo to hide. C: untouched.
insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at, deleting_at) values
  ('62100000-0000-4000-8001-00000000000a', '62100000-0000-4000-8000-000000000001', 'dominical', date '2026-11-20', 'clip', 'video/mp4',
   '62100000-0000-4000-8000-000000000001/62100000-0000-4000-8001-00000000000a.mp4', 'published', now(), now()),
  ('62100000-0000-4000-8001-00000000000b', '62100000-0000-4000-8000-000000000001', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
   '62100000-0000-4000-8000-000000000001/62100000-0000-4000-8001-00000000000b.jpg', 'published', now(), null),
  ('62100000-0000-4000-8001-00000000000c', '62100000-0000-4000-8000-000000000001', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
   '62100000-0000-4000-8000-000000000001/62100000-0000-4000-8001-00000000000c.jpg', 'published', now(), null);
insert into storage.objects (id, bucket_id, name, owner, metadata) values
  ('62100000-0000-4000-8002-00000000000a', 'media', '62100000-0000-4000-8000-000000000001/62100000-0000-4000-8001-00000000000a.mp4',
   '62100000-0000-4000-8000-000000000001', '{"size": 2000, "mimetype": "video/mp4", "eTag": "\"o-a\""}'),
  ('62100000-0000-4000-8003-00000000000a', 'media', '62100000-0000-4000-8000-000000000001/rendition-62100000-0000-4000-8001-00000000000a.mp4',
   '62100000-0000-4000-8000-000000000001', '{"size": 200, "mimetype": "video/mp4", "eTag": "\"r-a\""}'),
  ('62100000-0000-4000-8002-00000000000b', 'media', '62100000-0000-4000-8000-000000000001/62100000-0000-4000-8001-00000000000b.jpg',
   '62100000-0000-4000-8000-000000000001', '{"size": 1000, "mimetype": "image/jpeg", "eTag": "\"o-b\""}'),
  ('62100000-0000-4000-8003-00000000000b', 'media', '62100000-0000-4000-8000-000000000001/rendition-62100000-0000-4000-8001-00000000000b.webp',
   '62100000-0000-4000-8000-000000000001', '{"size": 100, "mimetype": "image/webp", "eTag": "\"r-b\""}');
insert into beachhero_private.media_renditions (media_id, storage_path, content_type, object_id, revision, byte_size) values
  ('62100000-0000-4000-8001-00000000000a', '62100000-0000-4000-8000-000000000001/rendition-62100000-0000-4000-8001-00000000000a.mp4',
   'video/mp4', '62100000-0000-4000-8003-00000000000a', '62100000-0000-4000-8003-00000000000a', 200),
  ('62100000-0000-4000-8001-00000000000b', '62100000-0000-4000-8000-000000000001/rendition-62100000-0000-4000-8001-00000000000b.webp',
   'image/webp', '62100000-0000-4000-8003-00000000000b', '62100000-0000-4000-8003-00000000000b', 100);

-- ---- delete: owner sees exactly the two file ids; others see nothing and cannot release files.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"62100000-0000-4000-8000-000000000001","role":"authenticated"}', true);
do $$
declare
  v_ids text;
begin
  select string_agg(kind || ':' || object_id, ',' order by kind) into v_ids
    from public.media_files_for_deletion('62100000-0000-4000-8001-00000000000a');
  if v_ids is distinct from 'original:62100000-0000-4000-8002-00000000000a,rendition:62100000-0000-4000-8003-00000000000a' then
    raise exception 'FAIL: unexpected files for deletion: %', v_ids;
  end if;
  if exists (select 1 from public.media_files_for_deletion('62100000-0000-4000-8001-00000000000b')) then
    raise exception 'FAIL: files listed for an item that is not being deleted';
  end if;
  begin
    perform public.confirm_media_file_removed('62100000-0000-4000-8001-00000000000b', '62100000-0000-4000-8002-00000000000b');
    raise exception 'FAIL: released a file of an item that is not being deleted';
  exception when no_data_found then null; end;
end $$;

select set_config('request.jwt.claims', '{"sub":"62100000-0000-4000-8000-000000000002","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.media_files_for_deletion('62100000-0000-4000-8001-00000000000a')) then
    raise exception 'FAIL: another account can list files of a deleting item';
  end if;
  begin
    perform public.confirm_media_file_removed('62100000-0000-4000-8001-00000000000a', '62100000-0000-4000-8002-00000000000a');
    raise exception 'FAIL: another account released a file';
  exception when no_data_found then null; end;
  begin
    perform public.hidden_media_files('62100000-0000-4000-8001-00000000000b');
    raise exception 'FAIL: a visitor listed files to quarantine';
  exception when insufficient_privilege then null; end;
end $$;

-- ---- delete: release each file once, then the item can finish.
select set_config('request.jwt.claims', '{"sub":"62100000-0000-4000-8000-000000000001","role":"authenticated"}', true);
do $$
begin
  if public.confirm_media_file_removed('62100000-0000-4000-8001-00000000000a', '62100000-0000-4000-8002-00000000000a') <> 'removed'
     or public.confirm_media_file_removed('62100000-0000-4000-8001-00000000000a', '62100000-0000-4000-8002-00000000000a') <> 'absent' then
    raise exception 'FAIL: releasing the original is not idempotent';
  end if;
  begin
    perform public.finish_media_deletion('62100000-0000-4000-8001-00000000000a');
    raise exception 'FAIL: finished a deletion while a file is still registered';
  exception when object_not_in_prerequisite_state then null; end;
  if public.confirm_media_file_removed('62100000-0000-4000-8001-00000000000a', '62100000-0000-4000-8003-00000000000a') <> 'removed'
     or public.finish_media_deletion('62100000-0000-4000-8001-00000000000a') <> 'deleted' then
    raise exception 'FAIL: deletion did not finish after both files were released';
  end if;
end $$;

-- ---- hide: only a moderator, only after the item is hidden; the row takes its quarantine name.
select set_config('request.jwt.claims', '{"sub":"62100000-0000-4000-8000-000000000003","role":"authenticated"}', true);
do $$
declare
  v_ids text;
begin
  if exists (select 1 from public.hidden_media_files('62100000-0000-4000-8001-00000000000c')) then
    raise exception 'FAIL: files listed for an item that is not hidden';
  end if;
  if public.hide_media('62100000-0000-4000-8001-00000000000b', 'Synthetic reason') <> 'hidden' then
    raise exception 'FAIL: hide did not hide';
  end if;
  select string_agg(kind || ':' || object_id, ',' order by kind) into v_ids
    from public.hidden_media_files('62100000-0000-4000-8001-00000000000b');
  if v_ids is distinct from 'original:62100000-0000-4000-8002-00000000000b,rendition:62100000-0000-4000-8003-00000000000b' then
    raise exception 'FAIL: unexpected files to quarantine: %', v_ids;
  end if;
  if public.finish_hidden_media_relocation('62100000-0000-4000-8001-00000000000b') <> 'revoked'
     or public.finish_hidden_media_relocation('62100000-0000-4000-8001-00000000000b') <> 'already_revoked' then
    raise exception 'FAIL: relocation did not finish idempotently';
  end if;
end $$;
reset role;
do $$
begin
  if (select storage_path from public.media where id = '62100000-0000-4000-8001-00000000000b')
       is distinct from '62100000-0000-4000-8000-000000000001/62100000-0000-4000-8001-00000000000b.hidden.jpg'
     or not exists (select 1 from storage.objects where id = '62100000-0000-4000-8002-00000000000b'
       and name = '62100000-0000-4000-8000-000000000001/62100000-0000-4000-8001-00000000000b.hidden.jpg') then
    raise exception 'FAIL: the hidden original was not renamed to its quarantine name';
  end if;
end $$;
select 'object file flows: all checks passed' as result;

rollback;
