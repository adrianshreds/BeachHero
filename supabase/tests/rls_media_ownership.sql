-- HERO-9: photographers cannot access each other's private uploads / drops / storage.
-- Also covers unauthorized UPDATE/DELETE and prepare→ready without Storage object.
--
--   PGPASSWORD=postgres psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/tests/rls_media_ownership.sql

create extension if not exists pgcrypto;

do $$
declare
  photo_p uuid := 'a9a9a9a9-a9a9-a9a9-a9a9-a9a9a9a9a901';
  photo_q uuid := 'a9a9a9a9-a9a9-a9a9-a9a9-a9a9a9a9a902';
  v_beach_id uuid;
  drop_p uuid := 'a9a9a9a9-a9a9-a9a9-a9a9-a9a9a9a9a911';
  media_p uuid := 'a9a9a9a9-a9a9-a9a9-a9a9-a9a9a9a9a921';
  media_uploading uuid := 'a9a9a9a9-a9a9-a9a9-a9a9-a9a9a9a9a922';
  private_path text;
  uploading_path text;
  cnt integer;
  raised boolean;
begin
  select id into v_beach_id from public.beaches where slug = 'rincon';
  if v_beach_id is null then
    raise exception 'seed beach rincon missing';
  end if;

  delete from public.media_assets where photographer_id in (photo_p, photo_q);
  delete from public.surf_drops where photographer_id in (photo_p, photo_q);
  delete from public.user_roles where user_id in (photo_p, photo_q);
  delete from auth.users where id in (photo_p, photo_q);

  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at
  ) values
    (photo_p, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero9-p@example.test', crypt('x', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Hero9 P"}'::jsonb, now(), now()),
    (photo_q, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero9-q@example.test', crypt('x', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Hero9 Q"}'::jsonb, now(), now());

  insert into public.user_roles (user_id, role) values
    (photo_p, 'photographer'),
    (photo_q, 'photographer')
  on conflict do nothing;

  -- HERO-19: SQL fixtures are treated as pilot-confirmed adults.
  update public.profiles
  set adult_confirmed_at = now()
  where id in (photo_p, photo_q)
    and adult_confirmed_at is null;

  private_path := photo_p::text || '/2026/hero9-private-' || gen_random_uuid()::text || '.jpg';
  uploading_path := photo_p::text || '/2026/hero9-uploading-' || gen_random_uuid()::text || '.jpg';

  insert into public.surf_drops (
    id, photographer_id, beach_id, title,
    capture_start_at, capture_end_at, capture_local_date, default_visibility, status
  ) values (
    drop_p, photo_p, v_beach_id, 'Hero9 private drop',
    '2026-06-01T14:00:00Z', '2026-06-01T17:00:00Z', '2026-06-01', 'private', 'ready'
  );

  insert into public.media_assets (
    id, photographer_id, beach_id, surf_drop_id, media_type,
    storage_bucket, storage_path, visibility, moderation_status, status,
    capture_local_date, declared_byte_size, content_type
  ) values
    (
      media_p, photo_p, v_beach_id, drop_p, 'photo',
      'media-private', private_path, 'private', 'pending', 'ready', '2026-06-01',
      1024, 'image/jpeg'
    ),
    (
      media_uploading, photo_p, v_beach_id, drop_p, 'photo',
      'media-private', uploading_path, 'private', 'pending', 'uploading', '2026-06-01',
      2048, 'image/jpeg'
    );

  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values ('media-private', private_path, photo_p, photo_p::text, 'v1');
  -- Intentionally no storage.objects row for media_uploading (prepare without upload).

  -- Owner can read own private media + drop + storage object
  perform set_config('request.jwt.claim.sub', photo_p::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  select count(*) into cnt from public.media_assets where id = media_p;
  if cnt <> 1 then
    raise exception 'owner photographer must select own private media_assets';
  end if;

  select count(*) into cnt from public.surf_drops where id = drop_p;
  if cnt <> 1 then
    raise exception 'owner photographer must select own surf_drops';
  end if;

  select count(*) into cnt
  from storage.objects
  where bucket_id = 'media-private' and name = private_path;
  if cnt <> 1 then
    raise exception 'owner photographer must select own media-private object';
  end if;

  -- Other photographer denied SELECT
  reset role;
  perform set_config('request.jwt.claim.sub', photo_q::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  select count(*) into cnt from public.media_assets where id = media_p;
  if cnt <> 0 then
    raise exception 'other photographer must not select private media_assets';
  end if;

  select count(*) into cnt from public.surf_drops where id = drop_p;
  if cnt <> 0 then
    raise exception 'other photographer must not select private surf_drops';
  end if;

  select count(*) into cnt
  from storage.objects
  where bucket_id = 'media-private' and name = private_path;
  if cnt <> 0 then
    raise exception 'other photographer must not select foreign media-private object';
  end if;

  -- Unauthorized UPDATE of foreign media / drop
  update public.media_assets set status = 'removed' where id = media_p;
  get diagnostics cnt = row_count;
  if cnt <> 0 then
    raise exception 'other photographer must not update foreign media_assets';
  end if;

  update public.surf_drops set title = 'hijacked' where id = drop_p;
  get diagnostics cnt = row_count;
  if cnt <> 0 then
    raise exception 'other photographer must not update foreign surf_drops';
  end if;

  -- Unauthorized DELETE of foreign media / drop
  delete from public.media_assets where id = media_p;
  get diagnostics cnt = row_count;
  if cnt <> 0 then
    raise exception 'other photographer must not delete foreign media_assets';
  end if;

  delete from public.surf_drops where id = drop_p;
  get diagnostics cnt = row_count;
  if cnt <> 0 then
    raise exception 'other photographer must not delete foreign surf_drops';
  end if;

  -- Unauthorized Storage UPDATE / DELETE
  update storage.objects
  set metadata = '{"evil":true}'::jsonb
  where bucket_id = 'media-private' and name = private_path;
  get diagnostics cnt = row_count;
  if cnt <> 0 then
    raise exception 'other photographer must not update foreign media-private object';
  end if;

  begin
    delete from storage.objects
    where bucket_id = 'media-private' and name = private_path;
  exception when others then
    null;
  end;

  reset role;
  select count(*) into cnt
  from storage.objects
  where bucket_id = 'media-private' and name = private_path;
  if cnt <> 1 then
    raise exception 'other photographer must not delete foreign media-private object';
  end if;

  -- Unauthorized Storage write into another user's folder
  perform set_config('request.jwt.claim.sub', photo_q::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  raised := false;
  begin
    insert into storage.objects (bucket_id, name, owner, owner_id, version)
    values (
      'media-private',
      photo_p::text || '/2026/evil-' || gen_random_uuid()::text || '.jpg',
      photo_q,
      photo_q::text,
      'v1'
    );
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'photographer must not write into another user storage folder';
  end if;

  -- Lifecycle: uploading reservation without Storage object must not become ready.
  reset role;
  select count(*) into cnt
  from storage.objects
  where bucket_id = 'media-private' and name = uploading_path;
  if cnt <> 0 then
    raise exception 'uploading reservation must not have a Storage object before upload';
  end if;

  select count(*) into cnt
  from public.media_assets
  where id = media_uploading and status = 'uploading';
  if cnt <> 1 then
    raise exception 'prepare-without-upload fixture must remain uploading';
  end if;

  -- Owner cannot INSERT ready media
  perform set_config('request.jwt.claim.sub', photo_p::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  raised := false;
  begin
    insert into public.media_assets (
      id, photographer_id, beach_id, media_type,
      storage_bucket, storage_path, visibility, moderation_status, status,
      capture_local_date, declared_byte_size, content_type
    ) values (
      'a9a9a9a9-a9a9-a9a9-a9a9-a9a9a9a9a931', photo_p, v_beach_id, 'photo',
      'media-private', photo_p::text || '/2026/ready-insert.jpg',
      'private', 'pending', 'ready', '2026-06-01', 100, 'image/jpeg'
    );
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'photographer must not insert media_assets with status ready';
  end if;

  -- Owner cannot UPDATE uploading → ready directly
  raised := false;
  begin
    update public.media_assets
    set status = 'ready'
    where id = media_uploading;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'photographer must not update uploading media to ready without finalize RPC';
  end if;

  -- Owner cannot mutate prepared reservation metadata
  raised := false;
  begin
    update public.media_assets
    set declared_byte_size = 999999,
        content_type = 'image/png',
        storage_path = photo_p::text || '/2026/mutated.jpg'
    where id = media_uploading;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'photographer must not mutate prepared upload metadata';
  end if;

  -- finalize_media_upload without Storage object fails
  raised := false;
  begin
    perform public.finalize_media_upload(media_uploading);
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'finalize_media_upload must fail when Storage object is missing';
  end if;

  -- Legitimate path: insert matching Storage metadata, then finalize succeeds
  reset role;
  insert into storage.objects (bucket_id, name, owner, owner_id, version, metadata)
  values (
    'media-private',
    uploading_path,
    photo_p,
    photo_p::text,
    'v1',
    jsonb_build_object('size', 2048, 'mimetype', 'image/jpeg')
  );

  perform set_config('request.jwt.claim.sub', photo_p::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  perform public.finalize_media_upload(media_uploading);

  select count(*) into cnt
  from public.media_assets
  where id = media_uploading and status = 'ready';
  if cnt <> 1 then
    raise exception 'finalize_media_upload must mark media ready after Storage verification';
  end if;

  -- Finalized Storage object cannot be overwritten by owner
  update storage.objects
  set metadata = '{"size":1,"mimetype":"image/jpeg","overwrite":true}'::jsonb
  where bucket_id = 'media-private' and name = uploading_path;
  get diagnostics cnt = row_count;
  if cnt <> 0 then
    raise exception 'photographer must not overwrite finalized media-private object';
  end if;

  reset role;
  raise notice 'HERO-9 media ownership RLS checks passed';
end;
$$;
