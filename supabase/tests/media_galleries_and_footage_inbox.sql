-- HERO-15: public gallery privacy + footage inbox + revocation / republish semantics.
create extension if not exists pgcrypto;

do $$
declare
  photo_a uuid := gen_random_uuid();
  photo_b uuid := gen_random_uuid();
  surfer_a uuid := gen_random_uuid();
  surfer_b uuid := gen_random_uuid();
  beach_id uuid;
  public_media uuid := gen_random_uuid();
  private_visible uuid := gen_random_uuid();
  private_pending uuid := gen_random_uuid();
  private_other uuid := gen_random_uuid();
  search_a uuid := gen_random_uuid();
  search_b uuid := gen_random_uuid();
  candidate_visible uuid := gen_random_uuid();
  candidate_pending uuid := gen_random_uuid();
  candidate_other uuid := gen_random_uuid();
  gallery_count integer;
  inbox_count integer;
  preview_flag boolean;
  col_exists boolean;
  storage_count integer;
  report_id uuid;
  raised boolean;
  replacement_path text;
begin
  select id into beach_id from public.beaches where slug = 'rincon' limit 1;
  if beach_id is null then
    raise exception 'TEST: seed beach rincon required';
  end if;

  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at
  )
  values
    (photo_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero15-photo-a@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Hero15 Photographer A"}'::jsonb, now(), now()),
    (photo_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero15-photo-b@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Hero15 Photographer B"}'::jsonb, now(), now()),
    (surfer_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero15-surfer-a@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Hero15 Surfer A"}'::jsonb, now(), now()),
    (surfer_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero15-surfer-b@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Hero15 Surfer B"}'::jsonb, now(), now());

  update public.profiles set display_name = 'Hero15 Photographer A' where id = photo_a;
  update public.profiles set display_name = 'Hero15 Photographer B' where id = photo_b;
  update public.profiles
  set display_name = 'Hero15 Surfer A', matching_opt_in = true
  where id = surfer_a;
  update public.profiles
  set display_name = 'Hero15 Surfer B', matching_opt_in = true
  where id = surfer_b;

  insert into public.user_roles (user_id, role) values
    (photo_a, 'photographer'),
    (photo_b, 'photographer'),
    (surfer_a, 'surfer'),
    (surfer_b, 'surfer')
  on conflict do nothing;

  insert into public.footage_search_requests (
    id, surfer_id, beach_id, source, purpose, local_surf_date,
    approx_start_at, approx_end_at, consent_at, status
  ) values
    (
      search_a, surfer_a, beach_id, 'self_reported', 'media_discovery', current_date,
      now() - interval '4 hours', now() - interval '3 hours', now(), 'submitted'
    ),
    (
      search_b, surfer_b, beach_id, 'self_reported', 'media_discovery', current_date,
      now() - interval '4 hours', now() - interval '3 hours', now(), 'submitted'
    );

  -- Storage objects must exist before public gallery approval (reapproval guard).
  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values
    ('media-public', photo_a::text || '/2026/hero15-public.jpg', photo_a, photo_a::text, 'v1'),
    ('media-private', photo_a::text || '/2026/hero15-private-visible.jpg', photo_a, photo_a::text, 'v1'),
    ('media-private', photo_a::text || '/2026/hero15-private-pending.jpg', photo_a, photo_a::text, 'v1'),
    ('media-private', photo_a::text || '/2026/hero15-private-other.jpg', photo_a, photo_a::text, 'v1');

  insert into public.media_assets (
    id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    visibility, moderation_status, status, capture_local_date,
    declared_byte_size, content_type
  ) values
    (
      public_media, photo_a, beach_id, 'photo', 'media-public',
      photo_a::text || '/2026/hero15-public.jpg',
      'public', 'approved', 'ready', current_date, 128, 'image/jpeg'
    ),
    (
      private_visible, photo_a, beach_id, 'photo', 'media-private',
      photo_a::text || '/2026/hero15-private-visible.jpg',
      'private', 'pending', 'ready', current_date, 128, 'image/jpeg'
    ),
    (
      private_pending, photo_a, beach_id, 'photo', 'media-private',
      photo_a::text || '/2026/hero15-private-pending.jpg',
      'private', 'pending', 'ready', current_date, 128, 'image/jpeg'
    ),
    (
      private_other, photo_a, beach_id, 'photo', 'media-private',
      photo_a::text || '/2026/hero15-private-other.jpg',
      'private', 'pending', 'ready', current_date, 128, 'image/jpeg'
    );

  insert into public.footage_candidates (
    id, surfer_id, media_asset_id, search_request_id, authorization_status, match_basis
  ) values
    (candidate_visible, surfer_a, private_visible, search_a, 'visible_to_surfer', 'manual_test'),
    (candidate_pending, surfer_a, private_pending, search_a, 'pending_auth', 'manual_test'),
    (candidate_other, surfer_b, private_other, search_b, 'visible_to_surfer', 'manual_test');

  -- Public view must not expose internal columns
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'media_public_gallery'
      and column_name in ('photographer_id', 'storage_path', 'storage_bucket', 'uploaded_at')
  ) into col_exists;
  if col_exists then
    raise exception 'media_public_gallery must not expose photographer_id/storage paths/uploaded_at';
  end if;

  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'footage_inbox'
      and column_name in (
        'media_asset_id', 'preview_storage_path', 'preview_storage_bucket',
        'match_basis', 'search_request_id', 'surf_session_id', 'photographer_id', 'surfer_id'
      )
  ) into col_exists;
  if col_exists then
    raise exception 'footage_inbox must not expose internal linkage or storage fields';
  end if;

  if has_function_privilege(
    'anon',
    'public.resolve_public_gallery_storage(uuid)',
    'execute'
  ) then
    raise exception 'anon must not execute resolve_public_gallery_storage';
  end if;
  if has_function_privilege(
    'authenticated',
    'public.resolve_public_gallery_storage(uuid)',
    'execute'
  ) then
    raise exception 'authenticated must not execute resolve_public_gallery_storage';
  end if;
  if has_function_privilege(
    'authenticated',
    'public.resolve_footage_preview_media(uuid)',
    'execute'
  ) then
    raise exception 'authenticated must not execute resolve_footage_preview_media';
  end if;
  if has_function_privilege(
    'anon',
    'public.resolve_footage_preview_media(uuid)',
    'execute'
  ) then
    raise exception 'anon must not execute resolve_footage_preview_media';
  end if;

  -- -------- anon --------
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  set local role anon;

  select count(*) into gallery_count
  from public.media_public_gallery
  where beach_slug = 'rincon' and id = public_media;
  if gallery_count <> 1 then
    raise exception 'anon must see approved public gallery media';
  end if;

  select count(*) into gallery_count
  from public.media_public_gallery
  where id in (private_visible, private_pending, private_other);
  if gallery_count <> 0 then
    raise exception 'anon must not see private media in gallery';
  end if;

  begin
    select count(*) into inbox_count from public.footage_inbox;
  exception
    when insufficient_privilege then
      inbox_count := -1;
  end;
  if inbox_count not in (0, -1) then
    raise exception 'anon must not read footage_inbox rows';
  end if;

  raised := false;
  begin
    perform 1 from public.resolve_public_gallery_storage(public_media);
  exception
    when insufficient_privilege then
      raised := true;
  end;
  if not raised then
    raise exception 'anon must not execute resolve_public_gallery_storage';
  end if;

  -- -------- authenticated non-owner still cannot see private gallery leaks --------
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', photo_b::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  select count(*) into gallery_count
  from public.media_public_gallery where id = private_visible;
  if gallery_count <> 0 then
    raise exception 'private media must stay out of gallery for other photographers';
  end if;

  raised := false;
  begin
    perform 1 from public.resolve_public_gallery_storage(public_media);
  exception
    when insufficient_privilege then
      raised := true;
  end;
  if not raised then
    raise exception 'authenticated must not execute resolve_public_gallery_storage';
  end if;

  -- -------- surfer A --------
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);

  select count(*) into inbox_count from public.footage_inbox;
  if inbox_count <> 2 then
    raise exception 'surfer A must see own pending + visible candidates (got %)', inbox_count;
  end if;

  select preview_available into preview_flag
  from public.footage_inbox
  where candidate_id = candidate_pending;
  if coalesce(preview_flag, false) then
    raise exception 'pending_auth must not advertise preview_available';
  end if;

  select preview_available into preview_flag
  from public.footage_inbox
  where candidate_id = candidate_visible;
  if not coalesce(preview_flag, false) then
    raise exception 'visible_to_surfer must set preview_available';
  end if;

  raised := false;
  begin
    perform 1 from public.resolve_footage_preview_media(candidate_visible);
  exception
    when insufficient_privilege then
      raised := true;
  end;
  if not raised then
    raise exception 'authenticated must not execute resolve_footage_preview_media';
  end if;

  select count(*) into inbox_count
  from public.footage_inbox
  where candidate_id = candidate_other;
  if inbox_count <> 0 then
    raise exception 'surfer A must not see surfer B candidates';
  end if;

  select id into report_id
  from public.submit_media_report(public_media, 'inappropriate', 'hero15 public report');
  if report_id is null then
    raise exception 'submit_media_report should return a report row for public media';
  end if;

  -- -------- surfer B cross-account --------
  perform set_config('request.jwt.claim.sub', surfer_b::text, true);
  select count(*) into inbox_count
  from public.footage_inbox
  where candidate_id = candidate_visible;
  if inbox_count <> 0 then
    raise exception 'cross-surfer must not see another surfer inbox candidate';
  end if;

  select count(*) into inbox_count from public.footage_inbox;
  if inbox_count <> 1 then
    raise exception 'surfer B must see only own candidate';
  end if;

  -- Withdraw authorization for surfer B
  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  update public.footage_candidates
  set authorization_status = 'withdrawn'
  where id = candidate_other;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', surfer_b::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  select preview_available into preview_flag
  from public.footage_inbox
  where candidate_id = candidate_other;
  if coalesce(preview_flag, true) then
    raise exception 'withdrawn candidate must not advertise preview_available';
  end if;

  raised := false;
  begin
    perform public.submit_media_report(private_other, 'privacy', 'should fail');
  exception
    when others then
      raised := true;
      if position('media not found' in sqlerrm) = 0 then
        raise exception 'unauthorized report should say media not found, got: %', sqlerrm;
      end if;
  end;
  if not raised then
    raise exception 'unauthorized report must fail';
  end if;

  -- -------- public removal: no SQL rename (HERO-19); gallery eligibility drops --------
  -- Inspect Storage as postgres: authenticated media_assets RLS no longer
  -- satisfies storage.objects EXISTS checks for non-owners.
  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  select count(*) into storage_count
  from storage.objects
  where bucket_id = 'media-public'
    and name = photo_a::text || '/2026/hero15-public.jpg';
  if storage_count <> 1 then
    raise exception 'public storage object should exist before takedown';
  end if;

  update public.media_assets
  set moderation_status = 'removed'
  where id = public_media;

  -- HERO-19: media_assets_public_takedown is a no-op (no SQL rename).
  select count(*) into storage_count
  from storage.objects
  where bucket_id = 'media-public'
    and name = photo_a::text || '/2026/hero15-public.jpg';
  if storage_count <> 1 then
    raise exception 'takedown must keep the media-public Storage object path (no SQL rename)';
  end if;

  select count(*) into storage_count
  from storage.objects
  where bucket_id = 'media-public'
    and name like (photo_a::text || '/2026/hero15-public.jpg.revoked-%');
  if storage_count <> 0 then
    raise exception 'takedown must not create a .revoked-* Storage rename marker';
  end if;

  set local role anon;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  select count(*) into gallery_count
  from public.media_public_gallery where id = public_media;
  if gallery_count <> 0 then
    raise exception 'removed media must leave public gallery';
  end if;

  -- -------- republish: missing Storage object must fail; replacement must succeed --------
  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  -- Point at a non-existent key so reapproval guard can be exercised without SQL rename.
  update public.media_assets
  set storage_path = photo_a::text || '/2026/hero15-public-missing.jpg'
  where id = public_media;

  raised := false;
  begin
    update public.media_assets
    set moderation_status = 'approved'
    where id = public_media;
  exception
    when others then
      raised := true;
      if position('cannot approve public gallery media without an existing Storage object' in sqlerrm) = 0 then
        raise exception 'reapproval without object should mention missing Storage object, got: %', sqlerrm;
      end if;
  end;
  if not raised then
    raise exception 'reapproval without Storage object must fail';
  end if;

  select count(*) into gallery_count
  from public.media_public_gallery where id = public_media;
  if gallery_count <> 0 then
    raise exception 'failed reapproval must not restore gallery membership';
  end if;

  replacement_path := photo_a::text || '/2026/hero15-public-reupload.jpg';
  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values ('media-public', replacement_path, photo_a, photo_a::text, 'v2');

  update public.media_assets
  set storage_path = replacement_path,
      moderation_status = 'approved'
  where id = public_media;

  select count(*) into gallery_count
  from public.media_public_gallery where id = public_media;
  if gallery_count <> 1 then
    raise exception 'reapproval with replacement Storage object must succeed';
  end if;

  raise notice 'HERO-15 media galleries + footage inbox checks passed';
end;
$$;
