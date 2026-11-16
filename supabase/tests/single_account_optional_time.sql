-- HERO-45 synthetic SQL acceptance fixture: single normal account + optional
-- capture time. Coordinator-run only; NOT RUN by the author.
--
-- What this exercises (real schema objects, no stubs):
--   * RLS policy media_assets_owner_insert / storage policy
--     media_private_photographer_write via public.can_manage_own_media()
--   * public.finalize_media_upload(uuid), public.publish_owned_media(uuid)
--   * trigger media_assets_capture_local_date_consistent (optional time)
--   * public.public_media_eligible(uuid), view public.media_public_gallery
--   * checks 45-61 (extension): policy surf_drops_owner_all, linked-Drop
--     predicate of publish_owned_media (unknown time in-date publishes; known
--     in-window publishes; known out-of-window, known == capture_end_at and
--     unknown other-date are denied), trigger surf_drops_capture_lock_guard,
--     policy profiles_update_own (own = 1 row; foreign = real 0-row UPDATE),
--     public.owner_media_publications receipts. Check numbers 45-61 are
--     interleaved by persona section; 1-44 are unchanged.
--
-- LIMITS (read before trusting a pass):
--   * Role simulation only: `set local role` + request.jwt.* GUCs. This is NOT a
--     real Supabase JWT, PostgREST, Storage API or HTTP request.
--   * storage.objects rows are synthetic METADATA (size/mimetype); no bytes are
--     uploaded and no byte/duration verification is proven.
--   * Works amid existing rows: unique random synthetic namespace, collision
--     checked; no table-empty assumptions, no deletes of pre-existing data, no
--     guard/trigger disabling. Everything is discarded by the final ROLLBACK.
--
-- Required migrations (apply in order, inside the same outer transaction, after
-- 20261103210000): 20261110110000, 20261111140000, 20261112100000,
-- 20261114010100, 20261114010200. See the ignored execution contract for the
-- inner begin/commit markers that must be stripped when composing.
--
-- Top-level markers below are exactly one `begin;` line and one `rollback;` line.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
do $$
declare
  planned constant int := 61;
  checks int := 0;

  owner_a uuid;          -- ordinary role-less account (positive path)
  other_b uuid;          -- second ordinary role-less account (foreign owner)
  anon_c uuid;           -- Supabase anonymous-auth account (is_anonymous claim)
  noprof_d uuid;         -- signed-in account whose profile row is missing
  synth uuid[];

  beach uuid;
  tz text;
  cap_date constant date := date '2026-11-13';
  known_at timestamptz;

  m_null uuid := gen_random_uuid();     -- A: unknown time, full publish path
  m_known uuid := gen_random_uuid();    -- A: known time control
  m_ready uuid := gen_random_uuid();    -- A: finalized, deliberately unpublished
  m_upl uuid := gen_random_uuid();      -- A: uploading reservation only
  m_anon uuid := gen_random_uuid();     -- C: trusted-created reservation
  all_media uuid[];

  p_null text; p_known text; p_ready text; p_upl text; p_anon text;

  -- Linked Surf Drop extension (checks 45-61). Window is [08:00, 11:00) on
  -- cap_date, beach-local; known_at (09:00) is inside it.
  drop_a uuid := gen_random_uuid();     -- A: own ready Drop
  d_null uuid := gen_random_uuid();     -- linked, unknown time, date matches  -> publishes
  d_in uuid := gen_random_uuid();       -- linked, known time inside window    -> publishes
  d_out uuid := gen_random_uuid();      -- linked, known 11:30 same date       -> denied
  d_edge uuid := gen_random_uuid();     -- linked, known == capture_end_at     -> denied (half-open)
  d_date uuid := gen_random_uuid();     -- linked, unknown time, other date    -> denied
  drop_media uuid[];
  drop_start timestamptz; drop_end timestamptz;
  pre_drops bigint;
  b_profile_before jsonb;
  dr public.surf_drops%rowtype;
  upl_before jsonb;                     -- check 38: m_upl snapshot (owner view)

  pre_users bigint; pre_objects bigint; pre_media bigint;
  st text; msg text; n bigint; r public.media_assets%rowtype; res uuid;
begin
  -- ---------------------------------------------------------------- setup ---
  -- Trusted migration/test session: no end-user JWT while preparing fixtures.
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  perform set_config('request.jwt.claims', '{}', true);

  select b.id, b.timezone into beach, tz
  from public.beaches b where b.is_public and b.timezone is not null
  order by b.id limit 1;
  if beach is null then raise exception 'precondition: a public beach with timezone is required'; end if;
  if not exists (select 1 from storage.buckets where id = 'media-private') then
    raise exception 'precondition: storage bucket media-private is required';
  end if;
  checks := checks + 1;                                                    -- 1
  known_at := (cap_date + time '09:00') at time zone tz;

  -- Collision-checked synthetic namespace (fresh random UUIDs, re-checked).
  owner_a := gen_random_uuid(); other_b := gen_random_uuid();
  anon_c := gen_random_uuid(); noprof_d := gen_random_uuid();
  synth := array[owner_a, other_b, anon_c, noprof_d];
  all_media := array[m_null, m_known, m_ready, m_upl, m_anon];
  if exists (select 1 from auth.users where id = any(synth) or email like 'hero45-sa-%@example.test')
     or exists (select 1 from public.profiles where id = any(synth))
     or exists (select 1 from public.media_assets where id = any(all_media))
     or exists (select 1 from storage.objects where split_part(name, '/', 1) = any(synth::text[])) then
    raise exception 'synthetic namespace collision; rerun';
  end if;
  checks := checks + 1;                                                    -- 2

  select count(*) into pre_users from auth.users;
  select count(*) into pre_objects from storage.objects;
  select count(*) into pre_media from public.media_assets;

  insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  select u, 'authenticated', 'authenticated', 'hero45-sa-' || u || '@example.test', '{}', '{}', now(), now()
  from unnest(synth) as u;
  -- Profile rows come from the real on_auth_user_created trigger. Remove only
  -- the synthetic D profile to model a signed-in account without a profile.
  delete from public.profiles where id = noprof_d;

  if (select count(*) from public.profiles where id = any(array[owner_a, other_b, anon_c])) <> 3
     or exists (select 1 from public.profiles where id = noprof_d) then
    raise exception 'profile trigger precondition failed';
  end if;
  checks := checks + 1;                                                    -- 3
  if exists (select 1 from public.user_roles where user_id = any(synth)) then
    raise exception 'synthetic accounts must start role-less';
  end if;
  checks := checks + 1;                                                    -- 4

  -- Drop extension namespace + snapshots (trusted session, after profile trigger).
  drop_media := array[d_null, d_in, d_out, d_edge, d_date];
  drop_start := known_at - interval '1 hour';
  drop_end := known_at + interval '2 hours';
  if exists (select 1 from public.surf_drops where id = drop_a or photographer_id = any(synth))
     or exists (select 1 from public.media_assets where id = any(drop_media) or id = drop_a)
     or exists (select 1 from public.owner_media_publications where media_id = any(drop_media))
     or (drop_start at time zone tz)::date <> cap_date or (drop_end at time zone tz)::date <> cap_date then
    raise exception 'drop extension namespace collision or window off beach-local date; rerun';
  end if;
  select count(*) into pre_drops from public.surf_drops;
  select to_jsonb(p) into b_profile_before from public.profiles p where id = other_b;
  if b_profile_before is null then raise exception 'B profile snapshot missing'; end if;
  checks := checks + 1;                                                    -- 45

  p_null := owner_a || '/2026/' || m_null || '.jpg';
  p_known := owner_a || '/2026/' || m_known || '.jpg';
  p_ready := owner_a || '/2026/' || m_ready || '.jpg';
  p_upl := owner_a || '/2026/' || m_upl || '.jpg';
  p_anon := anon_c || '/2026/' || m_anon || '.jpg';

  -- C's reservation is created on the trusted path so the capability gate (not
  -- ownership) is what later denies C.
  insert into public.media_assets (id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    status, capture_local_date, declared_byte_size, content_type)
  values (m_anon, anon_c, beach, 'photo', 'media-private', p_anon, 'uploading', cap_date, 1024, 'image/jpeg');

  -- ------------------------------------------- A: ordinary role-less owner ---
  perform set_config('request.jwt.claim.sub', owner_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', owner_a, 'role', 'authenticated',
    'aud', 'authenticated', 'is_anonymous', false)::text, true);
  execute 'set local role authenticated';
  if current_user <> 'authenticated' or auth.uid() is distinct from owner_a
     or (auth.jwt() ->> 'is_anonymous') is distinct from 'false' then
    raise exception 'A identity simulation mismatch';
  end if;
  checks := checks + 1;                                                    -- 5
  if not public.can_manage_own_media() then raise exception 'A lacks own-media capability'; end if;
  checks := checks + 1;                                                    -- 6
  if public.is_moderator() or public.has_role('photographer') or public.has_role('surfer') then
    raise exception 'A unexpectedly holds a role';
  end if;
  checks := checks + 1;                                                    -- 7

  -- Reserve exactly like prepareMediaUploadAction, with a TRUE NULL time and
  -- visibility omitted (default).
  insert into public.media_assets (id, photographer_id, beach_id, surf_drop_id, media_type, storage_bucket,
    storage_path, moderation_status, status, capture_taken_at, capture_local_date, declared_byte_size, content_type)
  values (m_null, owner_a, beach, null, 'photo', 'media-private', p_null, 'pending', 'uploading',
    null, cap_date, 1024, 'image/jpeg');
  checks := checks + 1;                                                    -- 8
  select * into r from public.media_assets where id = m_null;
  if r.visibility <> 'private' or r.moderation_status <> 'pending' or r.status <> 'uploading'
     or r.storage_bucket <> 'media-private' or r.capture_taken_at is not null
     or r.capture_local_date <> cap_date or r.photographer_id <> owner_a then
    raise exception 'reservation defaults wrong: %', row_to_json(r);
  end if;
  checks := checks + 1;                                                    -- 9
  if public.public_media_eligible(m_null) then raise exception 'reservation already public'; end if;
  checks := checks + 1;                                                    -- 10

  -- Storage metadata row through the real storage RLS policy (no bytes).
  insert into storage.objects (bucket_id, name, owner, owner_id, metadata)
  values ('media-private', p_null, owner_a, owner_a::text, '{"size":1024,"mimetype":"image/jpeg"}');
  checks := checks + 1;                                                    -- 11

  r := public.finalize_media_upload(m_null);
  if r.status <> 'ready' or r.capture_taken_at is not null or r.moderation_status <> 'pending'
     or r.visibility <> 'private' then
    raise exception 'finalize result wrong: %', row_to_json(r);
  end if;
  checks := checks + 1;                                                    -- 12
  if public.public_media_eligible(m_null) then raise exception 'finalize alone published media'; end if;
  checks := checks + 1;                                                    -- 13

  res := public.publish_owned_media(m_null);
  if res is distinct from m_null or not public.public_media_eligible(m_null) then
    raise exception 'explicit owner publication of unknown-time media failed';
  end if;
  checks := checks + 1;                                                    -- 14
  if public.publish_owned_media(m_null) is distinct from m_null then raise exception 'publication retry not idempotent'; end if;
  checks := checks + 1;                                                    -- 15

  -- Known-time control: same path with an instant on the beach-local date.
  insert into public.media_assets (id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    moderation_status, status, capture_taken_at, capture_local_date, declared_byte_size, content_type)
  values (m_known, owner_a, beach, 'photo', 'media-private', p_known, 'pending', 'uploading',
    known_at, cap_date, 2048, 'image/jpeg');
  insert into storage.objects (bucket_id, name, owner, owner_id, metadata)
  values ('media-private', p_known, owner_a, owner_a::text, '{"size":2048,"mimetype":"image/jpeg"}');
  r := public.finalize_media_upload(m_known);
  res := public.publish_owned_media(m_known);
  if r.capture_taken_at is distinct from known_at or res is distinct from m_known
     or not public.public_media_eligible(m_known) then
    raise exception 'known-time control failed';
  end if;
  checks := checks + 1;                                                    -- 16

  -- Known time on a different beach-local date is rejected.
  st := null;
  begin
    insert into public.media_assets (id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
      moderation_status, status, capture_taken_at, capture_local_date, declared_byte_size, content_type)
    values (gen_random_uuid(), owner_a, beach, 'photo', 'media-private', owner_a || '/2026/' || gen_random_uuid() || '.jpg',
      'pending', 'uploading', known_at + interval '1 day', cap_date, 1024, 'image/jpeg');
  exception when others then st := sqlstate; msg := sqlerrm; end;
  if st is distinct from 'P0001' or msg <> 'capture time must fall on the beach-local capture date' then
    raise exception 'mismatched known time not rejected: % %', st, msg;
  end if;
  checks := checks + 1;                                                    -- 17

  -- Missing capture date is invalid even with unknown time.
  st := null;
  begin
    insert into public.media_assets (id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
      moderation_status, status, capture_taken_at, capture_local_date, declared_byte_size, content_type)
    values (gen_random_uuid(), owner_a, beach, 'photo', 'media-private', owner_a || '/2026/' || gen_random_uuid() || '.jpg',
      'pending', 'uploading', null, null, 1024, 'image/jpeg');
  exception when others then st := sqlstate; msg := sqlerrm; end;
  if st is distinct from '23502' then raise exception 'missing capture date accepted: % %', st, msg; end if;
  checks := checks + 1;                                                    -- 18

  -- Finalized-but-unpublished and uploading-only rows for foreign-owner tests.
  insert into public.media_assets (id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    moderation_status, status, capture_local_date, declared_byte_size, content_type)
  values (m_ready, owner_a, beach, 'photo', 'media-private', p_ready, 'pending', 'uploading', cap_date, 1024, 'image/jpeg'),
         (m_upl, owner_a, beach, 'photo', 'media-private', p_upl, 'pending', 'uploading', cap_date, 1024, 'image/jpeg');
  insert into storage.objects (bucket_id, name, owner, owner_id, metadata)
  values ('media-private', p_ready, owner_a, owner_a::text, '{"size":1024,"mimetype":"image/jpeg"}');
  perform public.finalize_media_upload(m_ready);
  checks := checks + 1;                                                    -- 19
  select to_jsonb(m) into upl_before from public.media_assets m where id = m_upl;
  if upl_before is null or upl_before ->> 'status' <> 'uploading' then
    raise exception 'm_upl snapshot precondition failed: %', upl_before;
  end if;

  -- No moderator (or any role) self-grant.
  st := null;
  begin
    insert into public.user_roles (user_id, role) values (owner_a, 'moderator');
  exception when others then st := sqlstate; end;
  if st is distinct from '42501' then raise exception 'moderator self-grant not denied: %', st; end if;
  checks := checks + 1;                                                    -- 20
  if public.is_moderator() then raise exception 'A became moderator'; end if;
  checks := checks + 1;                                                    -- 21

  -- ---------------------------------- A: profile update (exact owner claims) ---
  if current_user <> 'authenticated' or auth.uid() is distinct from owner_a
     or (auth.jwt() ->> 'sub') is distinct from owner_a::text
     or (auth.jwt() ->> 'role') is distinct from 'authenticated'
     or (auth.jwt() ->> 'is_anonymous') is distinct from 'false' then
    raise exception 'A claims drifted before profile update';
  end if;
  update public.profiles set display_name = 'HERO45 synthetic owner' where id = owner_a;
  get diagnostics n = row_count;
  if n <> 1 or (select display_name from public.profiles where id = owner_a) is distinct from 'HERO45 synthetic owner' then
    raise exception 'own profile update affected % rows', n;
  end if;
  checks := checks + 1;                                                    -- 46
  update public.profiles set display_name = 'HERO45 hijack' where id = other_b;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'A updated % foreign profile rows', n; end if;
  checks := checks + 1;                                                    -- 47

  -- ------------------------------------------ A: linked Surf Drop controls ---
  -- Real RLS path (surf_drops_owner_all via can_manage_own_media); role-less.
  insert into public.surf_drops (id, photographer_id, beach_id, title, capture_start_at, capture_end_at,
    capture_local_date, status)
  values (drop_a, owner_a, beach, 'HERO45 synthetic drop', drop_start, drop_end, cap_date, 'ready');
  select * into dr from public.surf_drops where id = drop_a;
  if not found or dr.photographer_id <> owner_a or dr.capture_locked_at is not null
     or dr.capture_start_at <> drop_start or dr.capture_end_at <> drop_end then
    raise exception 'own drop insert wrong: %', row_to_json(dr);
  end if;
  checks := checks + 1;                                                    -- 48

  insert into public.media_assets (id, photographer_id, beach_id, surf_drop_id, media_type, storage_bucket,
    storage_path, moderation_status, status, capture_taken_at, capture_local_date, declared_byte_size, content_type)
  values
    (d_null, owner_a, beach, drop_a, 'photo', 'media-private', owner_a || '/2026/' || d_null || '.jpg', 'pending', 'uploading', null, cap_date, 1024, 'image/jpeg'),
    (d_in, owner_a, beach, drop_a, 'photo', 'media-private', owner_a || '/2026/' || d_in || '.jpg', 'pending', 'uploading', known_at, cap_date, 1024, 'image/jpeg'),
    (d_out, owner_a, beach, drop_a, 'photo', 'media-private', owner_a || '/2026/' || d_out || '.jpg', 'pending', 'uploading', drop_end + interval '30 minutes', cap_date, 1024, 'image/jpeg'),
    (d_edge, owner_a, beach, drop_a, 'photo', 'media-private', owner_a || '/2026/' || d_edge || '.jpg', 'pending', 'uploading', drop_end, cap_date, 1024, 'image/jpeg'),
    (d_date, owner_a, beach, drop_a, 'photo', 'media-private', owner_a || '/2026/' || d_date || '.jpg', 'pending', 'uploading', null, cap_date + 1, 1024, 'image/jpeg');
  insert into storage.objects (bucket_id, name, owner, owner_id, metadata)
  select 'media-private', owner_a || '/2026/' || x || '.jpg', owner_a, owner_a::text, '{"size":1024,"mimetype":"image/jpeg"}'
  from unnest(drop_media) as x;
  perform public.finalize_media_upload(x) from unnest(drop_media) as x;
  if (select count(*) from public.media_assets where id = any(drop_media) and status = 'ready') <> 5
     or exists (select 1 from unnest(drop_media) x where public.public_media_eligible(x))
     or (select capture_locked_at from public.surf_drops where id = drop_a) is not null then
    raise exception 'linked finalize published media or locked the drop';
  end if;
  checks := checks + 1;                                                    -- 49

  res := public.publish_owned_media(d_null);
  if res is distinct from d_null or not public.public_media_eligible(d_null)
     or (select capture_taken_at from public.media_assets where id = d_null) is not null
     or (select capture_locked_at from public.surf_drops where id = drop_a) is null then
    raise exception 'linked unknown-time in-date publication failed';
  end if;
  checks := checks + 1;                                                    -- 50
  res := public.publish_owned_media(d_in);
  if res is distinct from d_in or not public.public_media_eligible(d_in)
     or (select capture_taken_at from public.media_assets where id = d_in) is distinct from known_at then
    raise exception 'linked known in-window publication failed';
  end if;
  checks := checks + 1;                                                    -- 51
  st := null;
  begin perform public.publish_owned_media(d_out); exception when others then st := sqlstate; msg := sqlerrm; end;
  if st is distinct from 'P0001' or msg <> 'linked drop capture facts do not match media'
     or public.public_media_eligible(d_out) then
    raise exception 'linked known out-of-window published: % %', st, msg;
  end if;
  checks := checks + 1;                                                    -- 52
  st := null;
  begin perform public.publish_owned_media(d_edge); exception when others then st := sqlstate; msg := sqlerrm; end;
  if st is distinct from 'P0001' or msg <> 'linked drop capture facts do not match media'
     or public.public_media_eligible(d_edge) then
    raise exception 'linked known time at exclusive window end published: % %', st, msg;
  end if;
  checks := checks + 1;                                                    -- 53
  st := null;
  begin perform public.publish_owned_media(d_date); exception when others then st := sqlstate; msg := sqlerrm; end;
  if st is distinct from 'P0001' or msg <> 'linked drop capture facts do not match media'
     or public.public_media_eligible(d_date) then
    raise exception 'linked unknown-time other-date published: % %', st, msg;
  end if;
  checks := checks + 1;                                                    -- 54
  -- Owner cannot widen the now-locked window to admit the out-of-window rows.
  st := null;
  begin
    update public.surf_drops set capture_end_at = drop_end + interval '1 hour' where id = drop_a;
  exception when others then st := sqlstate; msg := sqlerrm; end;
  if st is distinct from 'P0001'
     or msg <> 'surf drop capture provenance is locked while linked media is under review or published' then
    raise exception 'locked drop window widened: % %', st, msg;
  end if;
  checks := checks + 1;                                                    -- 55

  -- ------------------------------------------------ B: foreign ordinary owner ---
  perform set_config('request.jwt.claim.sub', other_b::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', other_b, 'role', 'authenticated',
    'aud', 'authenticated', 'is_anonymous', false)::text, true);
  if current_user <> 'authenticated' or auth.uid() is distinct from other_b
     or not public.can_manage_own_media() then
    raise exception 'B identity simulation mismatch';
  end if;
  checks := checks + 1;                                                    -- 22
  if exists (select 1 from public.media_assets where id in (m_ready, m_upl)) then
    raise exception 'B can read A private media';
  end if;
  checks := checks + 1;                                                    -- 23
  update public.media_assets set capture_local_date = cap_date + 1 where id in (m_ready, m_upl);
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'B updated % A rows', n; end if;
  checks := checks + 1;                                                    -- 24
  st := null;
  begin perform public.finalize_media_upload(m_upl); exception when others then st := sqlstate; msg := sqlerrm; end;
  if st is distinct from 'P0001' or msg <> 'media not found for your account' then
    raise exception 'B finalized A media: % %', st, msg;
  end if;
  checks := checks + 1;                                                    -- 25
  st := null;
  begin perform public.publish_owned_media(m_ready); exception when others then st := sqlstate; msg := sqlerrm; end;
  if st is distinct from 'P0001' or msg <> 'media not found for your account' then
    raise exception 'B published A media: % %', st, msg;
  end if;
  checks := checks + 1;                                                    -- 26
  st := null;
  begin
    insert into public.media_assets (id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
      moderation_status, status, capture_local_date, declared_byte_size, content_type)
    values (gen_random_uuid(), owner_a, beach, 'photo', 'media-private', owner_a || '/2026/' || gen_random_uuid() || '.jpg',
      'pending', 'uploading', cap_date, 1024, 'image/jpeg');
  exception when others then st := sqlstate; end;
  if st is distinct from '42501' then raise exception 'B inserted media owned by A: %', st; end if;
  checks := checks + 1;                                                    -- 27
  st := null;
  begin
    insert into storage.objects (bucket_id, name, owner, owner_id, metadata)
    values ('media-private', owner_a || '/2026/' || gen_random_uuid() || '.jpg', other_b, other_b::text,
      '{"size":1024,"mimetype":"image/jpeg"}');
  exception when others then st := sqlstate; end;
  if st is distinct from '42501' then raise exception 'B wrote into A storage folder: %', st; end if;
  checks := checks + 1;                                                    -- 28
  if (auth.jwt() ->> 'sub') is distinct from other_b::text
     or (auth.jwt() ->> 'is_anonymous') is distinct from 'false' then
    raise exception 'B claims drifted before profile update';
  end if;
  update public.profiles set display_name = 'HERO45 hijack' where id = owner_a;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'B updated % rows of A profile', n; end if;
  checks := checks + 1;                                                    -- 56
  update public.surf_drops set title = 'HERO45 hijack', capture_end_at = drop_end + interval '1 hour' where id = drop_a;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'B updated % rows of A drop', n; end if;
  checks := checks + 1;                                                    -- 57

  -- ---------------------------------- C: anonymous Supabase session (claim) ---
  perform set_config('request.jwt.claim.sub', anon_c::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', anon_c, 'role', 'authenticated',
    'aud', 'authenticated', 'is_anonymous', true)::text, true);
  if current_user <> 'authenticated' or auth.uid() is distinct from anon_c
     or (auth.jwt() ->> 'is_anonymous') is distinct from 'true' then
    raise exception 'C identity simulation mismatch';
  end if;
  checks := checks + 1;                                                    -- 29
  if public.can_manage_own_media() then raise exception 'anonymous session has own-media capability'; end if;
  checks := checks + 1;                                                    -- 30
  st := null;
  begin
    insert into public.media_assets (id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
      moderation_status, status, capture_local_date, declared_byte_size, content_type)
    values (gen_random_uuid(), anon_c, beach, 'photo', 'media-private', anon_c || '/2026/' || gen_random_uuid() || '.jpg',
      'pending', 'uploading', cap_date, 1024, 'image/jpeg');
  exception when others then st := sqlstate; end;
  if st is distinct from '42501' then raise exception 'anonymous reservation accepted: %', st; end if;
  checks := checks + 1;                                                    -- 31
  st := null;
  begin
    insert into storage.objects (bucket_id, name, owner, owner_id, metadata)
    values ('media-private', p_anon, anon_c, anon_c::text, '{"size":1024,"mimetype":"image/jpeg"}');
  exception when others then st := sqlstate; end;
  if st is distinct from '42501' then raise exception 'anonymous storage write accepted: %', st; end if;
  checks := checks + 1;                                                    -- 32
  st := null;
  begin perform public.finalize_media_upload(m_anon); exception when others then st := sqlstate; msg := sqlerrm; end;
  if st is distinct from 'P0001' or msg <> 'only photographers may finalize uploads' then
    raise exception 'anonymous finalize not denied by capability: % %', st, msg;
  end if;
  checks := checks + 1;                                                    -- 33
  st := null;
  begin perform public.publish_owned_media(m_anon); exception when others then st := sqlstate; msg := sqlerrm; end;
  if st is distinct from 'P0001' or msg <> 'photographer authentication required' then
    raise exception 'anonymous publish not denied by capability: % %', st, msg;
  end if;
  checks := checks + 1;                                                    -- 34

  -- ------------------------------------------- D: signed in, profile missing ---
  perform set_config('request.jwt.claim.sub', noprof_d::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', noprof_d, 'role', 'authenticated',
    'aud', 'authenticated', 'is_anonymous', false)::text, true);
  if auth.uid() is distinct from noprof_d or public.can_manage_own_media() then
    raise exception 'profile-less account has own-media capability';
  end if;
  checks := checks + 1;                                                    -- 35
  st := null;
  begin
    insert into public.media_assets (id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
      moderation_status, status, capture_local_date, declared_byte_size, content_type)
    values (gen_random_uuid(), noprof_d, beach, 'photo', 'media-private', noprof_d || '/2026/' || gen_random_uuid() || '.jpg',
      'pending', 'uploading', cap_date, 1024, 'image/jpeg');
  exception when others then st := sqlstate; end;
  if st is distinct from '42501' then raise exception 'profile-less reservation accepted: %', st; end if;
  checks := checks + 1;                                                    -- 36

  -- -------------------------------------------------------- anon SQL role ---
  execute 'set local role anon';
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  if current_user <> 'anon' or auth.uid() is not null then raise exception 'anon identity simulation mismatch'; end if;
  checks := checks + 1;                                                    -- 37
  st := null;
  -- The installed ACL was observed to grant anon EXECUTE on finalize (cause not
  -- established; the migration source only grants authenticated). Pin that observed state so
  -- an ACL change fails loudly instead of being absorbed, then require the
  -- body's own pre-write denial exactly (no generic-error acceptance).
  if not has_function_privilege('anon', 'public.finalize_media_upload(uuid)', 'EXECUTE') then
    raise exception 'check 38 precondition: installed ACL no longer grants anon EXECUTE on finalize; re-derive expectation';
  end if;
  st := null; msg := null;
  begin perform public.finalize_media_upload(m_upl); exception when others then st := sqlstate; msg := sqlerrm; end;
  if st is distinct from 'P0001' or msg is distinct from 'authentication required' then
    raise exception 'anon finalize not denied by body auth gate: % %', st, msg;
  end if;
  -- Trusted read-back (anon cannot read private rows), then restore anon exactly.
  execute 'reset role';
  perform set_config('request.jwt.claim.role', '', true);
  perform set_config('request.jwt.claims', '{}', true);
  if (select to_jsonb(m) from public.media_assets m where id = m_upl) is distinct from upl_before
     or exists (select 1 from storage.objects where bucket_id = 'media-private' and name = p_upl) then
    raise exception 'anon finalize changed synthetic m_upl state';
  end if;
  execute 'set local role anon';
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  if current_user <> 'anon' or auth.uid() is not null then raise exception 'anon identity restore mismatch'; end if;
  checks := checks + 1;                                                    -- 38
  st := null;
  begin perform public.publish_owned_media(m_ready); exception when others then st := sqlstate; end;
  if st is distinct from '42501' then raise exception 'anon publish executed: %', st; end if;
  checks := checks + 1;                                                    -- 39
  st := null;
  begin
    insert into public.media_assets (id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
      moderation_status, status, capture_local_date, declared_byte_size, content_type)
    values (gen_random_uuid(), owner_a, beach, 'photo', 'media-private', owner_a || '/2026/' || gen_random_uuid() || '.jpg',
      'pending', 'uploading', cap_date, 1024, 'image/jpeg');
  exception when others then st := sqlstate; end;
  if st is distinct from '42501' then raise exception 'anon reservation accepted: %', st; end if;
  checks := checks + 1;                                                    -- 40
  -- Anonymous beach/date discovery sees exactly the explicitly published rows.
  if (select array_agg(g.id order by g.id) from public.media_public_gallery g where g.id = any(all_media))
     is distinct from (select array_agg(x order by x) from unnest(array[m_null, m_known]) x)
     or not exists (select 1 from public.media_public_gallery g
                    where g.id = m_null and g.beach_id = beach and g.capture_local_date = cap_date) then
    raise exception 'anonymous gallery disagrees with explicit publication';
  end if;
  checks := checks + 1;                                                    -- 41
  if (select array_agg(g.id order by g.id) from public.media_public_gallery g where g.id = any(drop_media))
     is distinct from (select array_agg(x order by x) from unnest(array[d_null, d_in]) x)
     or not exists (select 1 from public.media_public_gallery g
                    where g.id = d_null and g.beach_id = beach and g.capture_local_date = cap_date) then
    raise exception 'anonymous gallery disagrees with linked-drop publication controls';
  end if;
  checks := checks + 1;                                                    -- 58
  -- Drop media are synthetic too; widen the namespace AFTER check 41's exact
  -- gallery comparison so check 44's pre-existing-row count stays exact.
  all_media := all_media || drop_media;

  -- ------------------------------------------------- trusted verification ---
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  perform set_config('request.jwt.claims', '{}', true);
  select * into r from public.media_assets where id = m_null;
  if r.capture_taken_at is not null or r.status <> 'ready' or r.visibility <> 'private'
     or r.moderation_status <> 'pending' or r.photographer_id <> owner_a then
    raise exception 'published unknown-time row changed unexpectedly: %', row_to_json(r);
  end if;
  checks := checks + 1;                                                    -- 42
  if exists (select 1 from public.user_roles where user_id = any(synth))
     or (select status from public.media_assets where id = m_upl) <> 'uploading'
     or public.public_media_eligible(m_ready) or (select status from public.media_assets where id = m_anon) <> 'uploading' then
    raise exception 'role grant or foreign/anonymous side effect detected';
  end if;
  checks := checks + 1;                                                    -- 43
  if (select count(*) from auth.users where not (id = any(synth))) <> pre_users
     or (select count(*) from storage.objects where not (split_part(name, '/', 1) = any(synth::text[]))) <> pre_objects
     or (select count(*) from public.media_assets where not (id = any(all_media))) <> pre_media then
    raise exception 'pre-existing rows changed';
  end if;
  checks := checks + 1;                                                    -- 44

  -- Drop/profile extension, trusted read-back.
  if (select display_name from public.profiles where id = owner_a) is distinct from 'HERO45 synthetic owner'
     or (select to_jsonb(p) from public.profiles p where id = other_b) is distinct from b_profile_before
     or exists (select 1 from public.profiles where id = noprof_d) then
    raise exception 'profile update side effects wrong';
  end if;
  checks := checks + 1;                                                    -- 59
  select * into dr from public.surf_drops where id = drop_a;
  if dr.photographer_id <> owner_a or dr.title <> 'HERO45 synthetic drop' or dr.capture_locked_at is null
     or dr.capture_start_at <> drop_start or dr.capture_end_at <> drop_end or dr.capture_local_date <> cap_date
     or exists (select 1 from public.owner_media_publications where media_id in (d_out, d_edge, d_date))
     or (select count(*) from public.owner_media_publications
         where media_id in (d_null, d_in) and withdrawn_at is null and not blocked) <> 2
     or exists (select 1 from public.media_assets where id = any(drop_media)
                and (status <> 'ready' or visibility <> 'private' or moderation_status <> 'pending')) then
    raise exception 'linked drop / publication receipt state wrong: %', row_to_json(dr);
  end if;
  checks := checks + 1;                                                    -- 60
  if (select count(*) from public.surf_drops where id <> drop_a) <> pre_drops
     or (select count(*) from public.media_assets where not (id = any(all_media))) <> pre_media then
    raise exception 'pre-existing drops or media changed by drop extension';
  end if;
  checks := checks + 1;                                                    -- 61

  if checks <> planned then raise exception 'assertion plan mismatch: % of %', checks, planned; end if;
  raise notice 'HERO-45 single-account optional-time fixture: % of % checks passed (role simulation; metadata-only storage); transaction will rollback', checks, planned;
end $$;
rollback;
