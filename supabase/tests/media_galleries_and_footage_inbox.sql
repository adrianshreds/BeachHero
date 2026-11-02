-- HERO-15: public gallery view + private footage inbox authorization.
-- Executable via CI: psql … -f supabase/tests/media_galleries_and_footage_inbox.sql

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
  path_leaked text;
  report_id uuid;
  raised boolean;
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
  update public.profiles set display_name = 'Hero15 Surfer A' where id = surfer_a;
  update public.profiles set display_name = 'Hero15 Surfer B' where id = surfer_b;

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

  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values
    ('media-public', photo_a::text || '/2026/hero15-public.jpg', photo_a, photo_a::text, 'v1'),
    ('media-private', photo_a::text || '/2026/hero15-private-visible.jpg', photo_a, photo_a::text, 'v1'),
    ('media-private', photo_a::text || '/2026/hero15-private-pending.jpg', photo_a, photo_a::text, 'v1'),
    ('media-private', photo_a::text || '/2026/hero15-private-other.jpg', photo_a, photo_a::text, 'v1');

  insert into public.footage_candidates (
    id, surfer_id, media_asset_id, search_request_id, authorization_status, match_basis
  ) values
    (candidate_visible, surfer_a, private_visible, search_a, 'visible_to_surfer', 'manual_test'),
    (candidate_pending, surfer_a, private_pending, search_a, 'pending_auth', 'manual_test'),
    (candidate_other, surfer_b, private_other, search_b, 'visible_to_surfer', 'manual_test');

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

  -- -------- surfer A --------
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  select count(*) into inbox_count from public.footage_inbox;
  if inbox_count <> 2 then
    raise exception 'surfer A must see own pending + visible candidates (got %)', inbox_count;
  end if;

  select preview_available, preview_storage_path
  into preview_flag, path_leaked
  from public.footage_inbox
  where candidate_id = candidate_pending;
  if coalesce(preview_flag, false) or path_leaked is not null then
    raise exception 'pending_auth must not expose storage path';
  end if;

  select preview_available, preview_storage_path
  into preview_flag, path_leaked
  from public.footage_inbox
  where candidate_id = candidate_visible;
  if not coalesce(preview_flag, false) or path_leaked is null then
    raise exception 'visible_to_surfer must expose preview path metadata';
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

  -- -------- surfer B --------
  perform set_config('request.jwt.claim.sub', surfer_b::text, true);

  select count(*) into inbox_count from public.footage_inbox;
  if inbox_count <> 1 then
    raise exception 'surfer B must see only own candidate';
  end if;

  -- Trusted reviewer withdraws authorization (clear end-user JWT so
  -- is_service_or_postgres() recognizes the postgres session).
  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  update public.footage_candidates
  set authorization_status = 'withdrawn'
  where id = candidate_other;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', surfer_b::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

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

  -- -------- photographer B: no private gallery leak --------
  perform set_config('request.jwt.claim.sub', photo_b::text, true);
  select count(*) into gallery_count
  from public.media_public_gallery where id = private_visible;
  if gallery_count <> 0 then
    raise exception 'private media must stay out of gallery for other photographers';
  end if;

  -- -------- moderation removal leaves gallery --------
  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  update public.media_assets
  set moderation_status = 'removed'
  where id = public_media;

  set local role anon;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  select count(*) into gallery_count
  from public.media_public_gallery where id = public_media;
  if gallery_count <> 0 then
    raise exception 'removed media must leave public gallery';
  end if;

  raise notice 'HERO-15 media galleries + footage inbox checks passed';
end;
$$;
