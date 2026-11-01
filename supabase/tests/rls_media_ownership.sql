-- HERO-9: photographers cannot access each other's private uploads / drops / storage.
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
  private_path text;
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

  private_path := photo_p::text || '/2026/hero9-private-' || gen_random_uuid()::text || '.jpg';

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
    capture_local_date
  ) values (
    media_p, photo_p, v_beach_id, drop_p, 'photo',
    'media-private', private_path, 'private', 'pending', 'ready', '2026-06-01'
  );

  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values ('media-private', private_path, photo_p, photo_p::text, 'v1');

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

  -- Other photographer denied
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

  update public.media_assets set status = 'removed' where id = media_p;
  get diagnostics cnt = row_count;
  if cnt <> 0 then
    raise exception 'other photographer must not update foreign media_assets';
  end if;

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

  reset role;
  raise notice 'HERO-9 media ownership RLS checks passed';
end;
$$;
