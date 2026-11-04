-- HERO-17: independent attribution, audited transitions and private evidence.
-- Run after local migrations + seed with psql -v ON_ERROR_STOP=1 -f this file.
-- Each fixture rolls back, so the suite is repeatable without a database reset.
begin;

do $$
declare
  surfer uuid := gen_random_uuid();
  photographer uuid := gen_random_uuid();
  moderator uuid := gen_random_uuid();
  stranger uuid := gen_random_uuid();
  v_beach uuid;
  v_drop uuid := gen_random_uuid();
  v_media uuid := gen_random_uuid();
  v_search uuid := gen_random_uuid();
  v_candidate uuid := gen_random_uuid();
  v_claim uuid;
  v_again uuid;
  uid uuid;
  cnt integer;
  denied boolean;
  rpc text;
  tbl text;
  privilege text;
begin
  foreach rpc in array array[
    'public.request_identity_claim(uuid,text)',
    'public.transition_identity_claim(uuid,text,text,text)'
  ] loop
    if has_function_privilege('anon', rpc, 'execute') then
      raise exception 'HERO17: anonymous callers must not execute %', rpc;
    end if;
    if not has_function_privilege('authenticated', rpc, 'execute') then
      raise exception 'HERO17: authenticated RPC missing: %', rpc;
    end if;
  end loop;

  foreach tbl in array array['identity_claims', 'identity_claim_events'] loop
    foreach privilege in array array['INSERT', 'UPDATE', 'DELETE'] loop
      if has_table_privilege('authenticated', 'public.' || tbl, privilege) then
        raise exception 'HERO17: authenticated raw % on % must be revoked', privilege, tbl;
      end if;
    end loop;
    if not exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = tbl and c.relrowsecurity and c.relforcerowsecurity
    ) then
      raise exception 'HERO17: forced RLS required for %', tbl;
    end if;
  end loop;

  select id into v_beach from public.beaches where slug = 'rincon';
  if v_beach is null then raise exception 'seed beach rincon required'; end if;
  foreach uid in array array[surfer, photographer, moderator, stranger] loop
    insert into auth.users (
      id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at
    ) values (
      uid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
      'hero17-' || uid::text || '@example.test', crypt('not-used', gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
    );
  end loop;
  insert into public.user_roles (user_id, role) values
    (surfer, 'surfer'), (surfer, 'moderator'),
    (photographer, 'photographer'), (photographer, 'moderator'),
    (moderator, 'moderator'), (stranger, 'surfer');
  update public.profiles set matching_opt_in = true where id = surfer;
  insert into public.surf_drops (
    id, photographer_id, beach_id, title, capture_start_at, capture_end_at, capture_local_date, status
  ) values (v_drop, photographer, v_beach, 'HERO17 SQL fixture',
    '2028-07-10 16:00:00+00', '2028-07-10 18:00:00+00', '2028-07-10', 'ready');
  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values ('media-private', photographer::text || '/2028/' || v_media::text || '.jpg', photographer, photographer::text, 'v1');
  insert into public.media_assets (
    id, photographer_id, beach_id, surf_drop_id, media_type, storage_bucket, storage_path,
    visibility, moderation_status, status, capture_local_date, declared_byte_size, content_type
  ) values (v_media, photographer, v_beach, v_drop, 'photo', 'media-private',
    photographer::text || '/2028/' || v_media::text || '.jpg', 'private', 'pending', 'ready', '2028-07-10', 128, 'image/jpeg');
  insert into public.footage_search_requests (
    id, surfer_id, beach_id, source, purpose, local_surf_date, approx_start_at, approx_end_at, consent_at, status
  ) values (v_search, surfer, v_beach, 'self_reported', 'media_discovery', '2028-07-10',
    '2028-07-10 16:00:00+00', '2028-07-10 18:00:00+00', now(), 'submitted');
  insert into public.footage_candidates (
    id, surfer_id, media_asset_id, search_request_id, authorization_status, authorized_at, match_basis
  ) values (v_candidate, surfer, v_media, v_search, 'visible_to_surfer', now(), 'manual_test');

  if exists (select 1 from public.identity_claims where media_asset_id = v_media)
     or exists (select 1 from public.beachhero_connection_ledger where surfer_id = surfer) then
    raise exception 'HERO17: discovery without a claim must not verify identity or award points';
  end if;

  perform set_config('request.jwt.claim.sub', surfer::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;
  v_claim := public.request_identity_claim(v_candidate, 'Blue board, red leash');
  v_again := public.request_identity_claim(v_candidate, 'Retry');
  if v_again <> v_claim then raise exception 'HERO17: duplicate request must return canonical claim'; end if;
  select count(*) into cnt from public.identity_claim_events where claim_id = v_claim;
  if cnt <> 1 then raise exception 'HERO17: duplicate request must not duplicate audit'; end if;
  denied := false;
  begin
    perform public.transition_identity_claim(v_claim, 'approve', 'I am a moderator too', 'recognized_details');
  exception when others then denied := true;
  end;
  if not denied then raise exception 'HERO17: surfer moderator must not self-approve'; end if;

  perform set_config('request.jwt.claim.sub', photographer::text, true);
  denied := false;
  begin
    perform public.transition_identity_claim(v_claim, 'approve', 'Referral link only', null);
  exception when others then denied := true;
  end;
  if not denied then raise exception 'HERO17: independent verification method is mandatory'; end if;
  perform public.transition_identity_claim(v_claim, 'approve', 'Recognized board markings in original capture', 'recognized_details');
  select count(*) into cnt from public.beachhero_connection_ledger where claim_id = v_claim and status = 'active';
  if cnt <> 1 then raise exception 'HERO17: verified approval must create one point'; end if;

  perform set_config('request.jwt.claim.sub', surfer::text, true);
  perform public.transition_identity_claim(v_claim, 'dispute', 'Attribution appears mistaken', null);
  select count(*) into cnt from public.beachhero_connection_ledger where claim_id = v_claim and status = 'active';
  if cnt <> 0 then raise exception 'HERO17: disputed claim must remove active credit'; end if;
  foreach uid in array array[surfer, photographer] loop
    perform set_config('request.jwt.claim.sub', uid::text, true);
    denied := false;
    begin
      perform public.transition_identity_claim(v_claim, 'resolve_approved', 'Participant moderator', 'recognized_details');
    exception when others then denied := true;
    end;
    if not denied then raise exception 'HERO17: participants cannot moderate their own dispute'; end if;
  end loop;
  perform set_config('request.jwt.claim.sub', moderator::text, true);
  perform public.transition_identity_claim(v_claim, 'resolve_approved', 'Independently confirmed with original photographer', 'direct_confirmation');
  perform set_config('request.jwt.claim.sub', photographer::text, true);
  perform public.transition_identity_claim(v_claim, 'revoke', 'Subsequent capture disproves identification', null);
  select count(*) into cnt from public.beachhero_connection_ledger where claim_id = v_claim and status = 'active';
  if cnt <> 0 then raise exception 'HERO17: revoked claim must remove credit'; end if;
  denied := false;
  begin
    perform public.transition_identity_claim(v_claim, 'approve', 'Try to revive', 'recognized_details');
  exception when others then denied := true;
  end;
  if not denied then raise exception 'HERO17: revocation must be terminal'; end if;

  perform set_config('request.jwt.claim.sub', stranger::text, true);
  select count(*) into cnt from public.identity_claims where id = v_claim;
  if cnt <> 0 then raise exception 'HERO17: stranger must not read identity claims'; end if;
  select count(*) into cnt from public.identity_claim_events where claim_id = v_claim;
  if cnt <> 0 then raise exception 'HERO17: stranger must not read private audit evidence'; end if;
  denied := false;
  begin
    perform public.transition_identity_claim(v_claim, 'dispute', 'Cross-account probe', null);
  exception when others then denied := true;
  end;
  if not denied then raise exception 'HERO17: stranger must not transition another claim'; end if;

  reset role;
  if exists (select 1 from public.surfhero_monthly_standings where surfer_id = surfer)
     or exists (select 1 from public.surf_sessions where surfer_id = surfer) then
    raise exception 'HERO17: identity claims must not change SurfHero hours or sessions';
  end if;
  raise notice 'HERO-17 identity claims security checks passed';
end $$;
rollback;
