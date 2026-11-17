-- Negative security tests for HERO-5 PR #4 review findings.
-- Run after migrations + seed (and ideally after rls_access fixtures, or standalone).
--
--   PGPASSWORD=postgres psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/tests/rls_security_negatives.sql

create extension if not exists pgcrypto;

do $$
declare
  surfer_a uuid := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1';
  surfer_b uuid := 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbb2';
  photo_p uuid := 'cccccccc-cccc-cccc-cccc-ccccccccccc3';
  photo_q uuid := 'cccccccc-cccc-cccc-cccc-ccccccccccc9';
  mod_m uuid := 'dddddddd-dddd-dddd-dddd-ddddddddddd4';
  beach_id uuid;
  session_a uuid := 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeee1';
  search_a uuid := 'ffffffff-ffff-ffff-ffff-fffffffffff1';
  private_media uuid := '99999999-9999-9999-9999-999999999901';
  public_media uuid := '99999999-9999-9999-9999-999999999902';
  v_claim_id uuid;
  v_retirement_snapshot jsonb;
  v_claim_candidate uuid := gen_random_uuid();
  v_claim_drop uuid := gen_random_uuid();
  v_token_id uuid := '66666666-6666-6666-6666-666666666601';
  v_candidate_id uuid := '88888888-8888-8888-8888-888888888801';
  forged_candidate uuid := '88888888-8888-8888-8888-888888888802';
  long_session uuid := 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeee9';
  beach_tz text;
  session_start timestamptz;
  session_end timestamptz;
  session_local_date date;
  long_start timestamptz;
  long_end timestamptz;
  long_local_date date;
  cnt integer;
  raised boolean;
begin
  select id, timezone into beach_id, beach_tz from public.beaches where slug = 'rincon';
  if beach_id is null then
    raise exception 'seed beach rincon missing — run seed.sql first';
  end if;

  session_start := now() - interval '2 hours';
  session_end := now() - interval '1 hour';
  session_local_date := (session_start at time zone beach_tz)::date;
  long_start := now() - interval '48 hours';
  long_end := now() - interval '28 hours';
  long_local_date := (long_start at time zone beach_tz)::date;

  -- Ensure fixture users/roles/media exist (idempotent with rls_access.sql)
  delete from auth.users where id in (surfer_a, surfer_b, photo_p, photo_q, mod_m);

  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at
  )
  values
    (surfer_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'surfer-a@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Surfer A"}'::jsonb, now(), now()),
    (surfer_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'surfer-b@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Surfer B"}'::jsonb, now(), now()),
    (photo_p, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'photo-p@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Photo P"}'::jsonb, now(), now()),
    (photo_q, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'photo-q@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Photo Q"}'::jsonb, now(), now()),
    (mod_m, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'mod-m@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Mod M"}'::jsonb, now(), now());

  insert into public.user_roles (user_id, role) values
    (surfer_a, 'surfer'),
    (surfer_b, 'surfer'),
    (photo_p, 'photographer'),
    (photo_q, 'photographer'),
    (mod_m, 'moderator')
  on conflict do nothing;

  update public.profiles set matching_opt_in = true where id = surfer_a;

  insert into public.surf_sessions (
    id, surfer_id, beach_id, source, purpose, local_surf_date, start_at, end_at, status
  ) values (
    session_a, surfer_a, beach_id, 'self_reported', 'surf_hours', session_local_date,
    session_start, session_end, 'submitted'
  )
  on conflict (id) do nothing;

  insert into public.footage_search_requests (
    id, surfer_id, beach_id, source, purpose, local_surf_date,
    approx_start_at, approx_end_at, consent_at, status
  ) values (
    search_a, surfer_a, beach_id, 'self_reported', 'media_discovery', current_date,
    now() - interval '3 hours', now() - interval '2 hours', now(), 'submitted'
  )
  on conflict (id) do nothing;

  insert into public.media_assets (
    id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    visibility, moderation_status, status, capture_local_date, capture_taken_at
  ) values
    (
      private_media, photo_p, beach_id, 'photo', 'media-private',
      photo_p::text || '/2026/private-neg.jpg', 'private', 'pending', 'ready', current_date, null
    ),
    (
      public_media, photo_p, beach_id, 'photo', 'media-public',
      photo_p::text || '/2026/public-neg.jpg', 'public', 'approved', 'ready', ((now() - interval '150 minutes') at time zone beach_tz)::date, now() - interval '150 minutes'
    )
  on conflict (id) do nothing;

  insert into public.footage_candidates (
    id, surfer_id, media_asset_id, search_request_id, authorization_status, match_basis
  ) values (
    v_candidate_id, surfer_a, private_media, search_a, 'pending_auth', 'beach_time_overlap'
  )
  on conflict (id) do nothing;

  -- Independent claim fixture; preserve the pending private candidate below.
  insert into public.surf_drops (
    id, photographer_id, beach_id, title, capture_start_at, capture_end_at, capture_local_date, status
  ) values (
    v_claim_drop, photo_p, beach_id, 'Claim verification fixture',
    now() - interval '3 hours', now() - interval '2 hours', ((now() - interval '150 minutes') at time zone beach_tz)::date, 'ready'
  );
  update public.media_assets set surf_drop_id = v_claim_drop where id = public_media;
  insert into public.footage_candidates (
    id, surfer_id, media_asset_id, search_request_id, authorization_status, authorized_at, match_basis
  ) values (v_claim_candidate, surfer_a, public_media, search_a, 'visible_to_surfer', now(), 'manual_test');

  insert into public.referral_tokens (
    id, token_hash, photographer_id, beach_id, prefill_local_date, status, expires_at
  ) values (
    v_token_id, encode(digest('fixture-token-secret', 'sha256'), 'hex'),
    photo_p, beach_id, current_date, 'active', now() + interval '7 days'
  )
  on conflict (id) do nothing;

  -- ========================================================================
  -- 1. Retired claims deny RPC/raw writes; no new identity/audit/point rows
  -- ========================================================================
  v_claim_id := gen_random_uuid(); -- No manufactured post-retirement claim.
  select jsonb_build_array(
    (select coalesce(jsonb_agg(to_jsonb(c) order by c.id),'[]'::jsonb) from public.identity_claims c),
    (select coalesce(jsonb_agg(to_jsonb(e) order by e.id),'[]'::jsonb) from public.identity_claim_events e),
    (select coalesce(jsonb_agg(to_jsonb(l) order by l.id),'[]'::jsonb) from public.beachhero_connection_ledger l)
  ) into v_retirement_snapshot;
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  raised := false;
  begin
    perform public.request_identity_claim(v_claim_candidate, 'that is me');
  exception when insufficient_privilege then
    raised := true;
  end;
  if not raised then
    raise exception 'NEG: retired claim request RPC must be denied';
  end if;

  raised := false;
  begin
    update public.identity_claims
    set status = 'approved', decided_at = now()
    where id = v_claim_id;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'NEG: surfer must not approve own identity claim';
  end if;

  raised := false;
  begin
    update public.identity_claims
    set photographer_id = surfer_a
    where id = v_claim_id;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'NEG: surfer must not rebind claim photographer_id';
  end if;

  -- Wrong photographer on insert
  raised := false;
  begin
    insert into public.identity_claims (
      surfer_id, photographer_id, media_asset_id, status
    ) values (
      surfer_a, photo_q, private_media, 'requested'
    );
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'NEG: claim photographer_id must match media owner';
  end if;

  -- Even the owning photographer cannot use the retired transition RPC.
  reset role;
  perform set_config('request.jwt.claim.sub', photo_p::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  raised := false;
  begin
    perform public.transition_identity_claim(
      v_claim_id, 'approve', 'Synthetic stale submission', 'recognized_details'
    );
  exception when insufficient_privilege then
    raised := true;
  end;
  if not raised then
    raise exception 'NEG: retired transition RPC must be denied';
  end if;
  reset role;
  if v_retirement_snapshot is distinct from jsonb_build_array(
    (select coalesce(jsonb_agg(to_jsonb(c) order by c.id),'[]'::jsonb) from public.identity_claims c),
    (select coalesce(jsonb_agg(to_jsonb(e) order by e.id),'[]'::jsonb) from public.identity_claim_events e),
    (select coalesce(jsonb_agg(to_jsonb(l) order by l.id),'[]'::jsonb) from public.beachhero_connection_ledger l)
  ) then
    raise exception 'NEG: retired submissions must preserve claims/events/ledger';
  end if;

  -- ========================================================================
  -- 2. Surfer cannot forge / authorize private footage candidates
  -- ========================================================================
  reset role;
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  raised := false;
  begin
    insert into public.footage_candidates (
      id, surfer_id, media_asset_id, search_request_id, authorization_status
    ) values (
      forged_candidate, surfer_a, private_media, search_a, 'visible_to_surfer'
    );
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'NEG: surfer must not insert footage candidates';
  end if;

  update public.footage_candidates
  set authorization_status = 'visible_to_surfer'
  where id = v_candidate_id;
  -- RLS hides the row from the surfer for UPDATE; confirm still pending as postgres.
  reset role;
  select count(*) into cnt
  from public.footage_candidates
  where id = v_candidate_id and authorization_status = 'pending_auth';
  if cnt <> 1 then
    raise exception 'NEG: surfer must not self-authorize pending candidates';
  end if;

  -- Photographer may authorize via opaque RPC
  reset role;
  perform set_config('request.jwt.claim.sub', photo_p::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  perform public.authorize_footage_candidate(v_candidate_id);

  -- Authorized surfer still must not read Storage paths / provenance via media_assets
  reset role;
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  select count(*) into cnt
  from public.media_assets
  where id = private_media;
  if cnt <> 0 then
    raise exception 'NEG: authorized surfer must not SELECT media_assets Storage paths';
  end if;

  raised := false;
  begin
    perform public.footage_candidate_share_allowed(surfer_a, search_a);
  exception when insufficient_privilege then
    raised := true;
  when others then
    -- PostgREST-style denial or permission errors also count
    if sqlstate = '42501' or position('permission' in lower(sqlerrm)) > 0 then
      raised := true;
    else
      raise;
    end if;
  end;
  if not raised then
    raise exception 'NEG: authenticated must not execute footage_candidate_share_allowed';
  end if;

  select count(*) into cnt
  from public.footage_inbox i
  where i.candidate_id = v_candidate_id and i.preview_available is true;
  if cnt <> 1 then
    raise exception 'NEG: authorize must still unlock footage_inbox preview_available';
  end if;

  -- Other photographer cannot authorize/revoke
  reset role;
  perform set_config('request.jwt.claim.sub', photo_q::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  raised := false;
  begin
    perform public.revoke_footage_candidate_share(v_candidate_id);
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'NEG: non-owner photographer must not change candidate authorization';
  end if;
  reset role;
  select count(*) into cnt
  from public.footage_candidates
  where id = v_candidate_id and authorization_status = 'visible_to_surfer';
  if cnt <> 1 then
    raise exception 'NEG: non-owner photographer must not change candidate authorization';
  end if;

  -- ========================================================================
  -- 3. Surfer cannot mark session eligible / spoof native_geofence
  -- ========================================================================
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  raised := false;
  begin
    update public.surf_sessions
    set status = 'eligible', reviewed_by = surfer_a, reviewed_at = now()
    where id = session_a;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'NEG: surfer must not self-mark session eligible or set review fields';
  end if;

  raised := false;
  begin
    insert into public.surf_sessions (
      surfer_id, beach_id, source, purpose, local_surf_date, start_at, end_at, status
    ) values (
      surfer_a, beach_id, 'native_geofence', 'surf_hours',
      ((now() - interval '5 hours') at time zone beach_tz)::date,
      now() - interval '5 hours', now() - interval '4 hours', 'submitted'
    );
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'NEG: browser clients must not insert native_geofence sessions';
  end if;

  -- Long session accepted but forced to needs_review (no 18h hard reject).
  -- Use a non-overlapping window vs session_a.
  delete from public.surf_sessions where id = long_session;
  insert into public.surf_sessions (
    id, surfer_id, beach_id, source, purpose, local_surf_date, start_at, end_at, status
  ) values (
    long_session, surfer_a, beach_id, 'self_reported', 'surf_hours',
    long_local_date, long_start, long_end, 'submitted'
  );

  select count(*) into cnt
  from public.surf_sessions
  where id = long_session and status = 'needs_review' and duration_anomaly = true;
  if cnt <> 1 then
    raise exception 'NEG: >18h session must be accepted as needs_review with anomaly flag';
  end if;

  -- ========================================================================
  -- 4. Raw ledger + referral hashes not enumerable
  -- ========================================================================
  reset role;
  perform set_config('request.jwt.claim.sub', surfer_b::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  raised := false;
  begin
    select count(*) into cnt from public.beachhero_connection_ledger;
  exception when insufficient_privilege then
    raised := true;
  end;
  if not raised then
    raise exception 'NEG: authenticated historical ledger SELECT must be revoked';
  end if;

  select count(*) into cnt from public.referral_tokens;
  if cnt <> 0 then
    raise exception 'NEG: authenticated users must not enumerate referral_tokens / hashes';
  end if;

  -- Resolve by exact hash only (safe prefill fields)
  select count(*) into cnt
  from public.resolve_referral_token(encode(digest('fixture-token-secret', 'sha256'), 'hex'));
  if cnt <> 1 then
    raise exception 'NEG: resolve_referral_token should return prefill for valid hash';
  end if;

  select count(*) into cnt
  from public.resolve_referral_token(encode(digest('wrong-token', 'sha256'), 'hex'));
  if cnt <> 0 then
    raise exception 'NEG: resolve_referral_token must not leak on wrong hash';
  end if;

  -- ========================================================================
  -- 5. Photographer cannot self-approve media / upload straight to media-public
  -- ========================================================================
  reset role;
  perform set_config('request.jwt.claim.sub', photo_p::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  raised := false;
  begin
    update public.media_assets
    set moderation_status = 'approved', visibility = 'public', storage_bucket = 'media-public'
    where id = private_media;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'NEG: photographer must not self-approve or publish media to media-public';
  end if;

  raised := false;
  begin
    insert into public.media_assets (
      photographer_id, beach_id, media_type, storage_bucket, storage_path,
      visibility, moderation_status, status, capture_local_date
    ) values (
      photo_p, beach_id, 'photo', 'media-public', photo_p::text || '/2026/bypass.jpg',
      'public', 'approved', 'ready', current_date
    );
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'NEG: photographer must not insert approved media-public rows';
  end if;

  -- Storage: unauthenticated cannot read unapproved public-bucket object path
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  set local role anon;

  -- Ensure no anonymous read of raw ledger (HERO-18: anon SELECT privilege revoked;
  -- an empty RLS result is also acceptable on older schemas).
  begin
    select count(*) into cnt from public.beachhero_connection_ledger;
  exception when insufficient_privilege then
    cnt := 0;
  end;
  if cnt <> 0 then
    raise exception 'NEG: anon must not read raw BeachHero ledger';
  end if;

  reset role;
  raise notice 'HERO-5 RLS security negatives passed';
end $$;
