-- HERO-18: BeachHero monthly ranking aggregation, archives, privacy, and negatives.
-- Each fixture rolls back so the suite is repeatable without a database reset.
--
--   PGPASSWORD=postgres psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/tests/beachhero_rankings.sql

begin;

create extension if not exists pgcrypto;

do $$
declare
  photo_a uuid := gen_random_uuid();
  photo_b uuid := gen_random_uuid();
  photo_c uuid := gen_random_uuid();
  surfer_a uuid := gen_random_uuid();
  surfer_b uuid := gen_random_uuid();
  mod_a uuid := gen_random_uuid();
  rincon uuid;
  trestles uuid;
  month_aug date := date '2025-08-01';
  month_sep date := date '2025-09-01';
  cnt integer;
  points integer;
  rank_a integer;
  rank_b integer;
  tied boolean;
  raised boolean;
  archived_points integer;
  live_points integer;
  uid uuid;
  claim_dup uuid;
  claim_boundary uuid;
  media_dup uuid := gen_random_uuid();
  drop_dup uuid := gen_random_uuid();

  seed_ord integer;
  seed_photo uuid;
  seed_surfer uuid;
  seed_beach uuid;
  seed_date date;
  v_drop uuid;
  v_media uuid;
  v_claim uuid;
  start_at timestamptz;
  privilege text;
begin
  select id into rincon from public.beaches where slug = 'rincon';
  select id into trestles from public.beaches where slug = 'trestles';
  if rincon is null or trestles is null then
    raise exception 'seed beaches missing';
  end if;

  foreach uid in array array[photo_a, photo_b, photo_c, surfer_a, surfer_b, mod_a] loop
    insert into auth.users (
      id, instance_id, aud, role, email, encrypted_password,
      email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
      created_at, updated_at
    ) values (
      uid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
      'hero18-' || uid::text || '@example.test', crypt('x', gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}'::jsonb,
      '{}'::jsonb, now(), now()
    );
  end loop;

  update public.profiles set display_name = 'Hero18 Photo A' where id = photo_a;
  update public.profiles set display_name = 'Hero18 Photo B' where id = photo_b;
  update public.profiles set display_name = 'Hero18 Photo C' where id = photo_c;

  insert into public.user_roles (user_id, role) values
    (photo_a, 'photographer'),
    (photo_b, 'photographer'),
    (photo_c, 'photographer'),
    (surfer_a, 'surfer'),
    (surfer_b, 'surfer'),
    (mod_a, 'moderator');

  -- Seed approved claims; award trigger writes ledger from media beach + capture_local_date.
  -- Multi-dimension coverage on 2025-08-10 (other dimensions held constant):
  --   (a) seed 1+2: same photographer/date/beach, second surfer → independent points
  --   (b) seed 1+6: same surfer/date/beach, second photographer → independent points
  --   (c) seed 1+3: same surfer/photographer/date, second beach → independent points
  for seed_ord in 1..9 loop
    case seed_ord
      when 1 then seed_photo := photo_a; seed_surfer := surfer_a; seed_beach := rincon; seed_date := date '2025-08-10';
      when 2 then seed_photo := photo_a; seed_surfer := surfer_b; seed_beach := rincon; seed_date := date '2025-08-10';
      when 3 then seed_photo := photo_a; seed_surfer := surfer_a; seed_beach := trestles; seed_date := date '2025-08-10';
      when 4 then seed_photo := photo_a; seed_surfer := surfer_a; seed_beach := rincon; seed_date := date '2025-08-31';
      when 5 then seed_photo := photo_a; seed_surfer := surfer_a; seed_beach := rincon; seed_date := date '2025-09-01';
      when 6 then seed_photo := photo_b; seed_surfer := surfer_a; seed_beach := rincon; seed_date := date '2025-08-10';
      when 7 then seed_photo := photo_b; seed_surfer := surfer_a; seed_beach := trestles; seed_date := date '2025-08-12';
      when 8 then seed_photo := photo_c; seed_surfer := surfer_a; seed_beach := rincon; seed_date := date '2025-08-13';
      else seed_photo := photo_c; seed_surfer := surfer_b; seed_beach := rincon; seed_date := date '2025-08-14';
    end case;

    v_drop := gen_random_uuid();
    v_media := gen_random_uuid();
    v_claim := gen_random_uuid();
    start_at := (seed_date::text || ' 16:00:00')::timestamp at time zone 'UTC';

    insert into public.surf_drops (
      id, photographer_id, beach_id, title,
      capture_start_at, capture_end_at, capture_local_date, status
    ) values (
      v_drop, seed_photo, seed_beach, 'HERO-18 ranking fixture',
      start_at, start_at + interval '2 hours', seed_date, 'ready'
    );
    insert into public.media_assets (
      id, photographer_id, beach_id, surf_drop_id, media_type,
      storage_bucket, storage_path, visibility, moderation_status, status,
      capture_local_date, declared_byte_size, content_type
    ) values (
      v_media, seed_photo, seed_beach, v_drop, 'photo',
      'media-private', seed_photo::text || '/hero18/' || v_media::text || '.jpg',
      'private', 'pending', 'ready', seed_date, 64, 'image/jpeg'
    );
    insert into public.identity_claims (
      id, surfer_id, photographer_id, media_asset_id, status,
      verification_method, verified_by, verified_at, photographer_note
    ) values (
      v_claim, seed_surfer, seed_photo, v_media, 'approved',
      'recognized_details', seed_photo, now(),
      'Independent recognition for HERO-18 ranking fixture.'
    );

    if seed_ord = 4 then
      claim_boundary := v_claim;
    end if;
  end loop;

  -- Duplicate same-day media for each multi-dimension tuple → no second point.
  -- Base tuple (photo_a / surfer_a / rincon / Aug 10):
  insert into public.surf_drops (
    id, photographer_id, beach_id, title,
    capture_start_at, capture_end_at, capture_local_date, status
  ) values (
    drop_dup, photo_a, rincon, 'HERO-18 duplicate media',
    timestamptz '2025-08-10 17:00:00Z', timestamptz '2025-08-10 18:00:00Z',
    date '2025-08-10', 'ready'
  );
  insert into public.media_assets (
    id, photographer_id, beach_id, surf_drop_id, media_type,
    storage_bucket, storage_path, visibility, moderation_status, status,
    capture_local_date, declared_byte_size, content_type
  ) values (
    media_dup, photo_a, rincon, drop_dup, 'photo',
    'media-private', photo_a::text || '/hero18/' || media_dup::text || '.jpg',
    'private', 'pending', 'ready', date '2025-08-10', 64, 'image/jpeg'
  );
  claim_dup := gen_random_uuid();
  insert into public.identity_claims (
    id, surfer_id, photographer_id, media_asset_id, status,
    verification_method, verified_by, verified_at, photographer_note
  ) values (
    claim_dup, surfer_a, photo_a, media_dup, 'approved',
    'recognized_details', photo_a, now(),
    'Duplicate same-day media must not double-score.'
  );

  select count(*) into cnt
  from public.beachhero_connection_ledger
  where photographer_id = photo_a
    and surfer_id = surfer_a
    and beach_id = rincon
    and capture_local_date = date '2025-08-10'
    and status = 'active';
  if cnt <> 1 then
    raise exception 'duplicate same-day media must not double-score (got % active)', cnt;
  end if;

  -- (a) second surfer independent + duplicate suppression
  select count(*) into cnt
  from public.beachhero_connection_ledger
  where photographer_id = photo_a
    and surfer_id = surfer_b
    and beach_id = rincon
    and capture_local_date = date '2025-08-10'
    and status = 'active';
  if cnt <> 1 then
    raise exception 'second surfer same photographer/date/beach must score independently (got %)', cnt;
  end if;

  v_drop := gen_random_uuid();
  v_media := gen_random_uuid();
  insert into public.surf_drops (
    id, photographer_id, beach_id, title,
    capture_start_at, capture_end_at, capture_local_date, status
  ) values (
    v_drop, photo_a, rincon, 'HERO-18 dim-a duplicate',
    timestamptz '2025-08-10 17:30:00Z', timestamptz '2025-08-10 18:30:00Z',
    date '2025-08-10', 'ready'
  );
  insert into public.media_assets (
    id, photographer_id, beach_id, surf_drop_id, media_type,
    storage_bucket, storage_path, visibility, moderation_status, status,
    capture_local_date, declared_byte_size, content_type
  ) values (
    v_media, photo_a, rincon, v_drop, 'photo',
    'media-private', photo_a::text || '/hero18/' || v_media::text || '.jpg',
    'private', 'pending', 'ready', date '2025-08-10', 64, 'image/jpeg'
  );
  insert into public.identity_claims (
    id, surfer_id, photographer_id, media_asset_id, status,
    verification_method, verified_by, verified_at, photographer_note
  ) values (
    gen_random_uuid(), surfer_b, photo_a, v_media, 'approved',
    'recognized_details', photo_a, now(),
    'Duplicate dim-a media must not double-score.'
  );
  select count(*) into cnt
  from public.beachhero_connection_ledger
  where photographer_id = photo_a
    and surfer_id = surfer_b
    and beach_id = rincon
    and capture_local_date = date '2025-08-10'
    and status = 'active';
  if cnt <> 1 then
    raise exception 'duplicate second-surfer same-day media must not double-score (got %)', cnt;
  end if;

  -- (b) second photographer independent + duplicate suppression
  select count(*) into cnt
  from public.beachhero_connection_ledger
  where photographer_id = photo_b
    and surfer_id = surfer_a
    and beach_id = rincon
    and capture_local_date = date '2025-08-10'
    and status = 'active';
  if cnt <> 1 then
    raise exception 'second photographer same surfer/date/beach must score independently (got %)', cnt;
  end if;
  select count(*) into cnt
  from public.beachhero_connection_ledger
  where photographer_id = photo_a
    and surfer_id = surfer_a
    and beach_id = rincon
    and capture_local_date = date '2025-08-10'
    and status = 'active';
  if cnt <> 1 then
    raise exception 'first photographer must retain independent point alongside second photographer (got %)', cnt;
  end if;

  v_drop := gen_random_uuid();
  v_media := gen_random_uuid();
  insert into public.surf_drops (
    id, photographer_id, beach_id, title,
    capture_start_at, capture_end_at, capture_local_date, status
  ) values (
    v_drop, photo_b, rincon, 'HERO-18 dim-b duplicate',
    timestamptz '2025-08-10 17:45:00Z', timestamptz '2025-08-10 18:45:00Z',
    date '2025-08-10', 'ready'
  );
  insert into public.media_assets (
    id, photographer_id, beach_id, surf_drop_id, media_type,
    storage_bucket, storage_path, visibility, moderation_status, status,
    capture_local_date, declared_byte_size, content_type
  ) values (
    v_media, photo_b, rincon, v_drop, 'photo',
    'media-private', photo_b::text || '/hero18/' || v_media::text || '.jpg',
    'private', 'pending', 'ready', date '2025-08-10', 64, 'image/jpeg'
  );
  insert into public.identity_claims (
    id, surfer_id, photographer_id, media_asset_id, status,
    verification_method, verified_by, verified_at, photographer_note
  ) values (
    gen_random_uuid(), surfer_a, photo_b, v_media, 'approved',
    'recognized_details', photo_b, now(),
    'Duplicate dim-b media must not double-score.'
  );
  select count(*) into cnt
  from public.beachhero_connection_ledger
  where photographer_id = photo_b
    and surfer_id = surfer_a
    and beach_id = rincon
    and capture_local_date = date '2025-08-10'
    and status = 'active';
  if cnt <> 1 then
    raise exception 'duplicate second-photographer same-day media must not double-score (got %)', cnt;
  end if;

  -- (c) second beach independent + duplicate suppression
  select count(*) into cnt
  from public.beachhero_connection_ledger
  where photographer_id = photo_a
    and surfer_id = surfer_a
    and beach_id = trestles
    and capture_local_date = date '2025-08-10'
    and status = 'active';
  if cnt <> 1 then
    raise exception 'second beach same surfer/photographer/date must score independently (got %)', cnt;
  end if;

  v_drop := gen_random_uuid();
  v_media := gen_random_uuid();
  insert into public.surf_drops (
    id, photographer_id, beach_id, title,
    capture_start_at, capture_end_at, capture_local_date, status
  ) values (
    v_drop, photo_a, trestles, 'HERO-18 dim-c duplicate',
    timestamptz '2025-08-10 18:00:00Z', timestamptz '2025-08-10 19:00:00Z',
    date '2025-08-10', 'ready'
  );
  insert into public.media_assets (
    id, photographer_id, beach_id, surf_drop_id, media_type,
    storage_bucket, storage_path, visibility, moderation_status, status,
    capture_local_date, declared_byte_size, content_type
  ) values (
    v_media, photo_a, trestles, v_drop, 'photo',
    'media-private', photo_a::text || '/hero18/' || v_media::text || '.jpg',
    'private', 'pending', 'ready', date '2025-08-10', 64, 'image/jpeg'
  );
  insert into public.identity_claims (
    id, surfer_id, photographer_id, media_asset_id, status,
    verification_method, verified_by, verified_at, photographer_note
  ) values (
    gen_random_uuid(), surfer_a, photo_a, v_media, 'approved',
    'recognized_details', photo_a, now(),
    'Duplicate dim-c media must not double-score.'
  );
  select count(*) into cnt
  from public.beachhero_connection_ledger
  where photographer_id = photo_a
    and surfer_id = surfer_a
    and beach_id = trestles
    and capture_local_date = date '2025-08-10'
    and status = 'active';
  if cnt <> 1 then
    raise exception 'duplicate second-beach same-day media must not double-score (got %)', cnt;
  end if;

  -- Photo A August: 4 points (10 rincon surfer_a, 10 rincon surfer_b, 10 trestles, 31 boundary).
  select connection_points into points
  from public.beachhero_public_rankings
  where month_start = month_aug and display_name = 'Hero18 Photo A';
  if points is distinct from 4 then
    raise exception 'Photo A August points expected 4, got %', points;
  end if;

  -- September boundary point is separate.
  select connection_points into points
  from public.beachhero_public_rankings
  where month_start = month_sep and display_name = 'Hero18 Photo A';
  if points is distinct from 1 then
    raise exception 'Photo A September boundary point expected 1, got %', points;
  end if;

  -- Photo B August: Aug 10 rincon (dim b) + Aug 12 trestles = 2.
  select connection_points into points
  from public.beachhero_public_rankings
  where month_start = month_aug and display_name = 'Hero18 Photo B';
  if points is distinct from 2 then
    raise exception 'Photo B August points expected 2 across beaches, got %', points;
  end if;

  -- Ties: B and C both 2 → same rank 2 (A is rank 1). Order within the tie is
  -- earliest award then photographer_id (random uuids here), so assert that
  -- exactly one of B/C is the tied follower rather than which one.
  select rank into rank_a
  from public.beachhero_public_rankings
  where month_start = month_aug and display_name = 'Hero18 Photo A';
  select rank into rank_b
  from public.beachhero_public_rankings
  where month_start = month_aug and display_name = 'Hero18 Photo C';
  if rank_a is distinct from 1 then
    raise exception 'Photo A should rank 1, got %', rank_a;
  end if;
  if rank_b is distinct from 2 or (
    select rank from public.beachhero_public_rankings
    where month_start = month_aug and display_name = 'Hero18 Photo B'
  ) is distinct from 2 then
    raise exception 'Photos B and C should share rank 2 (C rank=%)', rank_b;
  end if;
  select count(*) into cnt
  from public.beachhero_public_rankings
  where month_start = month_aug
    and display_name in ('Hero18 Photo B', 'Hero18 Photo C')
    and tied_with_previous;
  if cnt <> 1 then
    raise exception 'exactly one of the tied photographers should be marked tied_with_previous (got %)', cnt;
  end if;
  tied := true;

  -- Empty month stays empty.
  select count(*) into cnt
  from public.beachhero_public_rankings
  where month_start = date '2025-01-01';
  if cnt <> 0 then
    raise exception 'empty leaderboards must stay empty';
  end if;

  -- Public privacy: no photographer_id / surfer_id / claim / beach per-connection fields.
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name in (
        'beachhero_public_rankings',
        'beachhero_public_archives',
        'beachhero_public_winners',
        'beachhero_public_month_closures'
      )
      and column_name in (
        'photographer_id', 'surfer_id', 'claim_id', 'beach_id',
        'capture_local_date', 'earliest_awarded_at', 'email', 'closed_by', 'notes'
      )
  ) then
    raise exception 'public BeachHero views must not expose private identifiers or claim/session proof';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'beachhero_public_rankings'
      and column_name = 'sort_key'
  ) then
    raise exception 'public rankings must expose deterministic sort_key';
  end if;

  -- Table grants: authenticated/anon must not hold raw write privileges.
  foreach privilege in array array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] loop
    if has_table_privilege('authenticated', 'public.beachhero_connection_ledger', privilege) then
      raise exception 'authenticated raw % on beachhero_connection_ledger must be revoked', privilege;
    end if;
    if has_table_privilege('anon', 'public.beachhero_connection_ledger', privilege) then
      raise exception 'anon raw % on beachhero_connection_ledger must be revoked', privilege;
    end if;
  end loop;
  if has_table_privilege('anon', 'public.beachhero_connection_ledger', 'SELECT') then
    raise exception 'anon must not SELECT raw beachhero_connection_ledger';
  end if;
  if not has_table_privilege('authenticated', 'public.beachhero_connection_ledger', 'SELECT') then
    raise exception 'authenticated must retain SELECT on beachhero_connection_ledger';
  end if;
  if exists (
    select 1 from pg_policy
    where polrelid = 'public.beachhero_connection_ledger'::regclass
      and polname = 'beachhero_ledger_moderator_write'
  ) then
    raise exception 'beachhero_ledger_moderator_write must be dropped';
  end if;

  -- Ordinary (non-moderator) photographers must not forge ledger points.
  perform set_config('request.jwt.claim.sub', photo_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;
  raised := false;
  begin
    insert into public.beachhero_connection_ledger (
      surfer_id, photographer_id, beach_id, capture_local_date, claim_id, points, status
    ) values (
      surfer_a, photo_a, rincon, date '2025-08-20', claim_dup, 1, 'active'
    );
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'ordinary users must not insert ledger rows';
  end if;

  raised := false;
  begin
    update public.beachhero_connection_ledger
    set points = 99
    where photographer_id = photo_a and status = 'active';
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'ordinary users must not update ledger rows';
  end if;

  raised := false;
  begin
    delete from public.beachhero_connection_ledger
    where photographer_id = photo_a;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'ordinary users must not delete ledger rows';
  end if;
  reset role;

  -- Moderators (including dual-role photographer-moderators) also cannot raw-write.
  -- Grant photographer A moderator for this negative only; points remain trigger-driven.
  insert into public.user_roles (user_id, role) values (photo_a, 'moderator');
  perform set_config('request.jwt.claim.sub', photo_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;
  raised := false;
  begin
    insert into public.beachhero_connection_ledger (
      surfer_id, photographer_id, beach_id, capture_local_date, claim_id, points, status
    ) values (
      surfer_a, photo_a, rincon, date '2025-08-21', claim_dup, 1, 'active'
    );
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'moderators must not insert ledger rows';
  end if;

  raised := false;
  begin
    update public.beachhero_connection_ledger
    set points = 99
    where photographer_id = photo_a and status = 'active';
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'moderators must not update ledger rows';
  end if;

  raised := false;
  begin
    delete from public.beachhero_connection_ledger
    where photographer_id = photo_a;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'moderators must not delete ledger rows';
  end if;
  reset role;

  -- Pure moderator role likewise cannot raw-write.
  perform set_config('request.jwt.claim.sub', mod_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;
  raised := false;
  begin
    insert into public.beachhero_connection_ledger (
      surfer_id, photographer_id, beach_id, capture_local_date, claim_id, points, status
    ) values (
      surfer_a, photo_a, rincon, date '2025-08-22', claim_dup, 1, 'active'
    );
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'moderators must not insert ledger rows';
  end if;
  reset role;

  -- Drop the temporary dual-role so later non-moderator close checks stay valid.
  delete from public.user_roles
  where user_id = photo_a and role = 'moderator';

  -- Verification rollback via claim dispute → live points drop.
  update public.identity_claims
  set status = 'disputed',
      verification_method = null,
      verified_by = null,
      verified_at = null
  where id = claim_boundary;

  select connection_points into live_points
  from public.beachhero_public_rankings
  where month_start = month_aug and display_name = 'Hero18 Photo A';
  if live_points is distinct from 3 then
    raise exception 'verification rollback must drop live August points to 3, got %', live_points;
  end if;

  -- Re-approval restores the point (idempotent unique connection).
  update public.identity_claims
  set status = 'approved',
      verification_method = 'recognized_details',
      verified_by = photo_a,
      verified_at = now(),
      photographer_note = 'Re-approved after dispute for ranking restore.'
  where id = claim_boundary;

  select count(*) into cnt
  from public.beachhero_connection_ledger
  where photographer_id = photo_a
    and capture_local_date = date '2025-08-31'
    and status = 'active';
  if cnt <> 1 then
    raise exception 'retry idempotency: re-approval must leave exactly one active point (got %)', cnt;
  end if;

  select connection_points into live_points
  from public.beachhero_public_rankings
  where month_start = month_aug and display_name = 'Hero18 Photo A';
  if live_points is distinct from 4 then
    raise exception 're-approval must restore live August points to 4, got %', live_points;
  end if;

  -- Conflict of interest: a photographer-moderator with August points cannot
  -- close (freeze) August.
  insert into public.user_roles (user_id, role) values (photo_a, 'moderator');
  perform set_config('request.jwt.claim.sub', photo_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;
  raised := false;
  begin
    perform public.close_beachhero_month(month_aug, 'self-interested close');
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'a moderator with points in the month must not close it';
  end if;
  reset role;
  delete from public.user_roles
  where user_id = photo_a and role = 'moderator';
  if exists (select 1 from public.beachhero_month_closures where month_start = month_aug) then
    raise exception 'rejected self-interested close must not create a closure';
  end if;

  -- Close August archive (month has ended relative to 2026+).
  perform set_config('request.jwt.claim.sub', mod_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;
  perform public.close_beachhero_month(month_aug, 'HERO-18 archive test');
  reset role;

  select connection_points into archived_points
  from public.beachhero_month_archive_entries
  where month_start = month_aug and photographer_id = photo_a;
  if archived_points is distinct from 4 then
    raise exception 'archive should freeze Photo A at 4, got %', archived_points;
  end if;

  -- Late rollback after archive: live drops, archive stays frozen.
  -- Use the unique Aug 31 boundary claim (no same-day duplicate sibling) so
  -- reconcile cannot retarget onto another approved media for the same tuple.
  -- Aug 10 trestles shares the day with a dim-c duplicate and would stay active.
  update public.identity_claims
  set status = 'resolved',
      verification_method = null,
      verified_by = null,
      verified_at = null
  where id = claim_boundary;

  select connection_points into live_points
  from public.beachhero_public_rankings
  where month_start = month_aug and display_name = 'Hero18 Photo A';
  if live_points is distinct from 3 then
    raise exception 'late correction must update live standings to 3, got %', live_points;
  end if;

  select connection_points into points
  from public.beachhero_month_archive_entries
  where month_start = month_aug and photographer_id = photo_a;
  if points is distinct from archived_points then
    raise exception 'archived winners must stay frozen after late corrections';
  end if;

  select count(*) into cnt
  from public.beachhero_public_winners
  where month_start = month_aug and display_name = 'Hero18 Photo A';
  if cnt <> 1 then
    raise exception 'public winners must include archived rank-1 photographer';
  end if;

  -- Closing again is idempotent.
  perform set_config('request.jwt.claim.sub', mod_a::text, true);
  set local role authenticated;
  perform public.close_beachhero_month(month_aug, 'again');
  reset role;

  select count(*) into cnt
  from public.beachhero_month_closures
  where month_start = month_aug;
  if cnt <> 1 then
    raise exception 'month close must be idempotent';
  end if;

  -- Cannot close a future unfinished month.
  raised := false;
  perform set_config('request.jwt.claim.sub', mod_a::text, true);
  set local role authenticated;
  begin
    perform public.close_beachhero_month(date '2099-01-01', 'too early');
  exception when others then
    raised := true;
  end;
  reset role;
  if not raised then
    raise exception 'cannot archive a BeachHero month before it has ended (UTC)';
  end if;

  -- Non-moderators cannot close months.
  raised := false;
  perform set_config('request.jwt.claim.sub', photo_a::text, true);
  set local role authenticated;
  begin
    perform public.close_beachhero_month(month_sep, 'nope');
  exception when others then
    raised := true;
  end;
  reset role;
  if not raised then
    raise exception 'non-moderators must not close BeachHero months';
  end if;

  -- Anon must not read closure secrets or raw ledger detail.
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  set local role anon;
  raised := false;
  begin
    perform closed_by, notes from public.beachhero_month_closures limit 1;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'anon must not read beachhero_month_closures.closed_by/notes';
  end if;

  select count(*) into cnt
  from public.beachhero_public_month_closures
  where month_start = month_aug;
  if cnt <> 1 then
    raise exception 'anon must read safe public month closures';
  end if;

  raised := false;
  begin
    perform count(*) from public.beachhero_connection_ledger;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'anon must not read raw beachhero_connection_ledger detail';
  end if;
  reset role;

  -- Other authenticated photographer cannot read another photographer's ledger rows.
  perform set_config('request.jwt.claim.sub', photo_b::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;
  select count(*) into cnt
  from public.beachhero_connection_ledger
  where photographer_id = photo_a;
  if cnt <> 0 then
    raise exception 'other photographer must not read private ledger detail';
  end if;

  -- Own detail view is readable by the photographer (no surfer/claim columns).
  select count(*) into cnt
  from public.beachhero_own_connection_points
  where month_start = month_aug;
  if cnt < 1 then
    raise exception 'photographer must read own connection points';
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'beachhero_own_connection_points'
      and column_name in ('surfer_id', 'claim_id', 'photographer_id')
  ) then
    raise exception 'own points view must not expose surfer_id/claim_id/photographer_id';
  end if;

  raised := false;
  begin
    perform * from public.beachhero_ranked_standings(month_aug);
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'ordinary clients must not execute beachhero_ranked_standings';
  end if;
  reset role;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'beachhero_public_month_closures'
      and column_name in ('closed_by', 'notes')
  ) then
    raise exception 'beachhero_public_month_closures must not expose closed_by/notes';
  end if;

  raise notice 'HERO-18 BeachHero monthly ranking checks passed';
end $$;

rollback;
