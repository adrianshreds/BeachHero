-- HERO-10: Surf Drop capture provenance lock for reviewed/public linked media.
--
--   PGPASSWORD=postgres psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/tests/rls_surf_drop_capture_lock.sql

create extension if not exists pgcrypto;

do $$
declare
  photo_p uuid := 'b9b9b9b9-b9b9-b9b9-b9b9-b9b9b9b9b901';
  v_beach_id uuid;
  drop_open uuid := 'b9b9b9b9-b9b9-b9b9-b9b9-b9b9b9b9b911';
  drop_locked uuid := 'b9b9b9b9-b9b9-b9b9-b9b9-b9b9b9b9b912';
  media_private uuid := 'b9b9b9b9-b9b9-b9b9-b9b9-b9b9b9b9b921';
  media_public uuid := 'b9b9b9b9-b9b9-b9b9-b9b9-b9b9b9b9b922';
  cnt integer;
  raised boolean;
begin
  select id into v_beach_id from public.beaches where slug = 'rincon';
  if v_beach_id is null then
    raise exception 'seed beach rincon missing';
  end if;

  delete from public.media_assets where photographer_id = photo_p;
  delete from public.surf_drops where photographer_id = photo_p;
  delete from public.user_roles where user_id = photo_p;
  delete from auth.users where id = photo_p;

  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at
  ) values (
    photo_p, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    'hero10-drop@example.test', crypt('x', gen_salt('bf')), now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"display_name":"Hero10 Drop"}'::jsonb, now(), now()
  );

  insert into public.user_roles (user_id, role) values (photo_p, 'photographer')
  on conflict do nothing;

  -- HERO-19: SQL fixtures are treated as pilot-confirmed adults.
  update public.profiles
  set adult_confirmed_at = now()
  where id in (photo_p)
    and adult_confirmed_at is null;

  insert into public.surf_drops (
    id, photographer_id, beach_id, title,
    capture_start_at, capture_end_at, capture_local_date, default_visibility, status
  ) values
    (
      drop_open, photo_p, v_beach_id, 'Open drop',
      '2026-07-01T14:00:00Z', '2026-07-01T17:00:00Z', '2026-07-01', 'private', 'ready'
    ),
    (
      drop_locked, photo_p, v_beach_id, 'Locked drop',
      '2026-07-02T14:00:00Z', '2026-07-02T17:00:00Z', '2026-07-02', 'private', 'ready'
    );

  -- Trusted fixture: private pending media on open drop; public pending on locked drop.
  insert into public.media_assets (
    id, photographer_id, beach_id, surf_drop_id, media_type,
    storage_bucket, storage_path, visibility, moderation_status, status,
    capture_local_date, declared_byte_size, content_type
  ) values
    (
      media_private, photo_p, v_beach_id, drop_open, 'photo',
      'media-private', photo_p::text || '/2026/open.jpg',
      'private', 'pending', 'ready', '2026-07-01', 100, 'image/jpeg'
    ),
    (
      media_public, photo_p, v_beach_id, drop_locked, 'photo',
      'media-private', photo_p::text || '/2026/locked.jpg',
      'public', 'pending', 'ready', '2026-07-02', 100, 'image/jpeg'
    );

  perform set_config('request.jwt.claim.sub', photo_p::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  -- Open drop: capture window can still change; title edits allowed.
  update public.surf_drops
  set
    title = 'Open drop retitled',
    capture_local_date = '2026-07-01',
    capture_start_at = '2026-07-01T15:00:00Z',
    capture_end_at = '2026-07-01T18:00:00Z'
  where id = drop_open;
  get diagnostics cnt = row_count;
  if cnt <> 1 then
    raise exception 'photographer should update unlocked Surf Drop capture window';
  end if;

  -- Sticky lock must already be stamped from the public-review fixture insert.
  if not exists (
    select 1 from public.surf_drops
    where id = drop_locked and capture_locked_at is not null
  ) then
    raise exception 'public-review media must stamp surf_drops.capture_locked_at';
  end if;

  -- Locked drop: title/default visibility OK; capture mutations must fail.
  update public.surf_drops
  set title = 'Locked drop retitled'
  where id = drop_locked;
  get diagnostics cnt = row_count;
  if cnt <> 1 then
    raise exception 'photographer should still update title on locked Surf Drop';
  end if;

  raised := false;
  begin
    update public.surf_drops
    set capture_local_date = '2026-07-03'
    where id = drop_locked;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'photographer must not change locked Surf Drop capture_local_date';
  end if;

  raised := false;
  begin
    update public.surf_drops
    set
      capture_start_at = '2026-07-02T12:00:00Z',
      capture_end_at = '2026-07-02T20:00:00Z'
    where id = drop_locked;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'photographer must not change locked Surf Drop capture window';
  end if;

  if not public.surf_drop_capture_is_locked(drop_locked) then
    raise exception 'surf_drop_capture_is_locked should be true for public linked media';
  end if;
  if public.surf_drop_capture_is_locked(drop_open) then
    raise exception 'surf_drop_capture_is_locked should be false for private pending media';
  end if;

  -- Ready/public media cannot be detached or have capture rewritten.
  raised := false;
  begin
    update public.media_assets
    set surf_drop_id = null
    where id = media_public;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'photographer must not detach ready public media from Surf Drop';
  end if;

  raised := false;
  begin
    update public.media_assets
    set capture_taken_at = '2026-07-02T10:00:00Z',
        capture_local_date = '2026-07-04'
    where id = media_public;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'photographer must not rewrite capture times on ready public media';
  end if;

  -- Hard-delete of ready/reviewed media is denied; uploading cleanup remains allowed.
  raised := false;
  begin
    delete from public.media_assets where id = media_public;
  exception when others then
    raised := true;
  end;
  get diagnostics cnt = row_count;
  if not raised and cnt <> 0 then
    raise exception 'photographer must not hard-delete ready public media';
  end if;

  insert into public.media_assets (
    id, photographer_id, beach_id, media_type,
    storage_bucket, storage_path, visibility, moderation_status, status,
    capture_local_date, declared_byte_size, content_type
  ) values (
    'b9b9b9b9-b9b9-b9b9-b9b9-b9b9b9b9b931', photo_p, v_beach_id, 'photo',
    'media-private', photo_p::text || '/2026/uploading-cleanup.jpg',
    'private', 'pending', 'uploading', '2026-07-01', 50, 'image/jpeg'
  );

  delete from public.media_assets
  where id = 'b9b9b9b9-b9b9-b9b9-b9b9-b9b9b9b9b931';
  get diagnostics cnt = row_count;
  if cnt <> 1 then
    raise exception 'photographer should delete incomplete uploading media reservation';
  end if;

  -- Drop remains locked after failed delete/detach attempts.
  raised := false;
  begin
    update public.surf_drops
    set capture_local_date = '2026-07-05'
    where id = drop_locked;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'Surf Drop must stay locked after media detach/delete bypass attempts';
  end if;

  -- Public → private must not clear the sticky capture lock.
  update public.media_assets
  set visibility = 'private'
  where id = media_public;
  get diagnostics cnt = row_count;
  if cnt <> 1 then
    raise exception 'photographer should be able to return pending media to private';
  end if;

  if not public.surf_drop_capture_is_locked(drop_locked) then
    raise exception 'Surf Drop must stay locked after public-to-private media toggle';
  end if;

  raised := false;
  begin
    update public.surf_drops
    set
      capture_start_at = '2026-07-02T09:00:00Z',
      capture_end_at = '2026-07-02T21:00:00Z'
    where id = drop_locked;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'photographer must not change capture window after public-to-private bypass';
  end if;

  update public.surf_drops
  set title = 'Locked drop still editable'
  where id = drop_locked;
  get diagnostics cnt = row_count;
  if cnt <> 1 then
    raise exception 'photographer should still update title after sticky capture lock';
  end if;

  reset role;
  raise notice 'HERO-10 Surf Drop capture lock checks passed';
end;
$$;
