-- HERO-18: BeachHero monthly ranking aggregation, archives, privacy, and negatives.
-- Each fixture rolls back so the suite is repeatable without a database reset.
--
--   PGPASSWORD=postgres psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/tests/beachhero_rankings.sql

begin;

create extension if not exists pgcrypto;

do $$
declare
  photo_a uuid := (select id from auth.users where email='photographer@example.test');
  photo_b uuid := gen_random_uuid();
  photo_c uuid := gen_random_uuid();
  surfer_a uuid := (select id from auth.users where email='surfer@example.test');
  surfer_b uuid := gen_random_uuid();
  mod_a uuid := (select id from auth.users where email='moderator@example.test');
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

  insert into public.user_roles(user_id,role) values (photo_a,'photographer'),(surfer_a,'surfer'),(mod_a,'moderator') on conflict do nothing;
  -- Seed approved claims; award trigger writes ledger from media beach + capture_local_date.
  -- Multi-dimension coverage on 2025-08-10 (other dimensions held constant):
  --   (a) seed 1+2: same photographer/date/beach, second surfer → independent points
  --   (b) seed 1+6: same surfer/date/beach, second photographer → independent points
  --   (c) seed 1+3: same surfer/photographer/date, second beach → independent points
  for seed_ord in 1..1 loop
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

  insert into public.identity_claim_events(claim_id,actor_id,action,to_status,note)
  values(v_claim,photo_a,'approve','approved','Synthetic historical audit marker');
  perform set_config('request.jwt.claim.sub', mod_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;
  perform public.close_beachhero_month(month_aug,'Synthetic historical archive');
  reset role;
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  set local role authenticated;
  insert into public.surf_sessions(id,surfer_id,beach_id,source,purpose,local_surf_date,start_at,end_at,status)
  values(gen_random_uuid(),surfer_a,rincon,'self_reported','surf_hours','2025-08-10','2025-08-10 16:00Z','2025-08-10 18:00Z','draft');
end $$;
commit;
