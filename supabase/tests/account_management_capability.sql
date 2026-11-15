-- HERO-45 audit findings 3/4 SQL regression fixture: owner destructive and
-- withdraw routes enforce public.can_manage_own_media().
-- Coordinator-run only; NOT RUN by the author. No RED/GREEN runtime result is
-- claimed; source-predicted failures are recorded by the offline test
-- apps/web/scripts/account-management-capability.test.mjs.
--
-- Routes exercised (real schema objects, no stubs):
--   media DELETE   policy media_assets_owner_delete (+ _capability restrictive)
--   Drop DELETE    policy surf_drops_owner_all USING (+ surf_drops_owner_delete_capability)
--   withdraw RPC   public.withdraw_owned_media_publication(uuid)
--   Storage UPDATE policy media_private_photographer_update (+ media_private_owner_update_capability)
--   Storage DELETE policy media_private_photographer_delete (+ media_private_owner_delete_capability)
--
-- Personas: owner_a (ordinary role-less, positive), other_b (foreign), anon_c
-- (anonymous-auth principal WITH profile), noprof_d (signed in, profile
-- missing: orphan Storage only, media/drop rows cascade with the profile),
-- mod_m (moderator; preservation only, not an endorsement of moderator scope).
--
-- No false zero-row positive: every capability denial is preceded by a
-- probe_ok control that repeats the SAME statement on the SAME row with only
-- the capability input changed (is_anonymous=false / profile present), counts
-- exactly one affected row, then aborts its subtransaction. Foreign zero-row
-- denials are followed by the owner deleting the same row (count 1).
--
-- LIMITS: role simulation only (`set local role` + request.jwt.* GUCs), not a
-- real Supabase JWT, PostgREST, Storage API or HTTP request. storage.objects
-- rows are synthetic metadata; no bytes. Assumes subtransaction abort restores
-- SET LOCAL role/GUCs (identity is re-asserted after each probe anyway).
-- Assumption: if the installed Storage schema has a direct-DELETE guard keyed
-- on storage.allow_delete_query, setting it transaction-locally permits the
-- SQL-level DELETE so RLS decides; any other error fails loudly (not absorbed).
--
-- Required migrations: full chain through 20261114020100.
-- Top-level markers below are exactly one `begin;` line and one `rollback;` line.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
do $$
declare
  planned constant int := 52;
  checks int := 0;

  owner_a uuid := gen_random_uuid();
  other_b uuid := gen_random_uuid();
  anon_c uuid := gen_random_uuid();
  noprof_d uuid := gen_random_uuid();
  mod_m uuid := gen_random_uuid();
  synth uuid[];

  beach uuid;
  tz text;
  d_start timestamptz;
  cap_date constant date := date '2026-11-13';

  a_upl uuid := gen_random_uuid();    -- A uploading reservation (deletable)
  a_pub uuid := gen_random_uuid();    -- A ready + active receipt (immutable-ready)
  b_upl uuid := gen_random_uuid();    -- B uploading reservation (moderator preservation)
  c_upl uuid := gen_random_uuid();    -- C uploading reservation
  c_pub uuid := gen_random_uuid();    -- C ready + active receipt
  all_media uuid[];
  drop_a uuid := gen_random_uuid();
  drop_c uuid := gen_random_uuid();
  all_drops uuid[];

  o_a_orphan text; o_a_pub text; o_b_orphan text; o_c_orphan text; o_c_pub text; o_d_orphan text;
  all_objects text[];
  a_pub_obj uuid; c_pub_obj uuid;

  st text; msg text; n bigint; res uuid; probe_ok boolean;
begin
  -- ---------------------------------------------------------------- setup ---
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('storage.allow_delete_query', 'true', true);

  select b.id, b.timezone into beach, tz from public.beaches b
  where b.is_public and b.timezone is not null order by b.id limit 1;
  if beach is null then raise exception 'precondition: a public beach with timezone is required'; end if;
  d_start := (cap_date + time '08:00') at time zone tz;
  if not exists (select 1 from storage.buckets where id = 'media-private') then
    raise exception 'precondition: storage bucket media-private is required';
  end if;
  checks := checks + 1;                                                     -- 1

  synth := array[owner_a, other_b, anon_c, noprof_d, mod_m];
  all_media := array[a_upl, a_pub, b_upl, c_upl, c_pub];
  all_drops := array[drop_a, drop_c];
  o_a_orphan := owner_a || '/orphan-' || gen_random_uuid() || '.jpg';
  o_a_pub := owner_a || '/2026/' || a_pub || '.jpg';
  o_b_orphan := other_b || '/orphan-' || gen_random_uuid() || '.jpg';
  o_c_orphan := anon_c || '/orphan-' || gen_random_uuid() || '.jpg';
  o_c_pub := anon_c || '/2026/' || c_pub || '.jpg';
  o_d_orphan := noprof_d || '/orphan-' || gen_random_uuid() || '.jpg';
  all_objects := array[o_a_orphan, o_a_pub, o_b_orphan, o_c_orphan, o_c_pub, o_d_orphan];
  if exists (select 1 from auth.users where id = any(synth))
     or exists (select 1 from public.media_assets where id = any(all_media))
     or exists (select 1 from public.surf_drops where id = any(all_drops))
     or exists (select 1 from storage.objects where split_part(name, '/', 1) = any(synth::text[])) then
    raise exception 'synthetic namespace collision; rerun';
  end if;
  checks := checks + 1;                                                     -- 2

  -- Catalog: the four restrictive policies exist exactly as intended.
  if (select count(*) from pg_policies
      where policyname in ('media_assets_owner_delete_capability', 'surf_drops_owner_delete_capability',
                           'media_private_owner_update_capability', 'media_private_owner_delete_capability')
        and permissive = 'RESTRICTIVE' and roles @> array['anon', 'authenticated']::name[]
        and array_length(roles, 1) = 2) <> 4
     or exists (select 1 from pg_policies where policyname in ('media_assets_owner_delete_capability', 'surf_drops_owner_delete_capability',
                                   'media_private_owner_delete_capability') and cmd <> 'DELETE')
     or not exists (select 1 from pg_policies where policyname = 'media_private_owner_update_capability' and cmd = 'UPDATE') then
    raise exception 'restrictive capability policies missing or mis-scoped';
  end if;
  checks := checks + 1;                                                     -- 3
  -- Catalog: the permissive DELETE set on media_assets is unchanged and still uploading-only.
  if (select array_agg(policyname order by policyname) from pg_policies
      where schemaname = 'public' and tablename = 'media_assets' and permissive = 'PERMISSIVE' and cmd in ('DELETE', 'ALL'))
     is distinct from array['media_assets_owner_delete']::name[]
     or (select qual from pg_policies where policyname = 'media_assets_owner_delete') !~ 'uploading' then
    raise exception 'permissive media DELETE policy changed';
  end if;
  checks := checks + 1;                                                     -- 4
  if not has_function_privilege('authenticated', 'public.withdraw_owned_media_publication(uuid)', 'EXECUTE')
     or has_function_privilege('anon', 'public.withdraw_owned_media_publication(uuid)', 'EXECUTE') then
    raise exception 'withdraw RPC ACL changed';
  end if;
  checks := checks + 1;                                                     -- 5

  insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  select u, 'authenticated', 'authenticated', 'hero45-amc-' || u || '@example.test', '{}', '{}', now(), now()
  from unnest(synth) as u;
  delete from public.profiles where id = noprof_d;
  insert into public.user_roles (user_id, role) values (mod_m, 'moderator');
  if (select count(*) from public.profiles where id = any(array[owner_a, other_b, anon_c, mod_m])) <> 4
     or exists (select 1 from public.profiles where id = noprof_d)
     or exists (select 1 from public.user_roles where user_id = any(array[owner_a, other_b, anon_c, noprof_d])) then
    raise exception 'persona precondition failed';
  end if;
  checks := checks + 1;                                                     -- 6

  -- Trusted seeding (no end-user JWT). C's rows model trusted-created or
  -- pre-existing owned rows: the capability, not ownership, is what denies C.
  insert into public.media_assets (id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    moderation_status, status, capture_local_date, declared_byte_size, content_type)
  values
    (a_upl, owner_a, beach, 'photo', 'media-private', owner_a || '/2026/' || a_upl || '.jpg', 'pending', 'uploading', cap_date, 1024, 'image/jpeg'),
    (a_pub, owner_a, beach, 'photo', 'media-private', o_a_pub, 'pending', 'ready', cap_date, 1024, 'image/jpeg'),
    (b_upl, other_b, beach, 'photo', 'media-private', other_b || '/2026/' || b_upl || '.jpg', 'pending', 'uploading', cap_date, 1024, 'image/jpeg'),
    (c_upl, anon_c, beach, 'photo', 'media-private', anon_c || '/2026/' || c_upl || '.jpg', 'pending', 'uploading', cap_date, 1024, 'image/jpeg'),
    (c_pub, anon_c, beach, 'photo', 'media-private', o_c_pub, 'pending', 'ready', cap_date, 1024, 'image/jpeg');
  insert into public.surf_drops (id, photographer_id, beach_id, title, capture_start_at, capture_end_at, capture_local_date)
  values
    (drop_a, owner_a, beach, 'HERO45 amc drop A', d_start, d_start + interval '3 hours', cap_date),
    (drop_c, anon_c, beach, 'HERO45 amc drop C', d_start, d_start + interval '3 hours', cap_date);
  insert into storage.objects (bucket_id, name, owner, owner_id, metadata)
  select 'media-private', p, split_part(p, '/', 1)::uuid, split_part(p, '/', 1), '{"size":1024,"mimetype":"image/jpeg"}'
  from unnest(all_objects) as p;
  select id into a_pub_obj from storage.objects where bucket_id = 'media-private' and name = o_a_pub;
  select id into c_pub_obj from storage.objects where bucket_id = 'media-private' and name = o_c_pub;
  insert into public.owner_media_publications (media_id, object_id, published_at)
  values (a_pub, a_pub_obj, now()), (c_pub, c_pub_obj, now())
  on conflict (media_id) do update set object_id = excluded.object_id, published_at = excluded.published_at,
    withdrawn_at = null, blocked = false;
  if (select count(*) from public.owner_media_publications
      where media_id in (a_pub, c_pub) and withdrawn_at is null and not blocked) <> 2
     or (select count(*) from storage.objects where bucket_id = 'media-private' and name = any(all_objects)) <> 6
     or (select count(*) from public.surf_drops where id = any(all_drops) and capture_locked_at is null) <> 2 then
    raise exception 'seed precondition failed';
  end if;
  checks := checks + 1;                                                     -- 7

  -- ------------------------------------------------ B: foreign negatives ---
  perform set_config('request.jwt.claim.sub', other_b::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', other_b, 'role', 'authenticated',
    'aud', 'authenticated', 'is_anonymous', false)::text, true);
  execute 'set local role authenticated';
  if current_user <> 'authenticated' or auth.uid() is distinct from other_b
     or not public.can_manage_own_media() or public.is_moderator() then
    raise exception 'B identity simulation mismatch';
  end if;
  checks := checks + 1;                                                     -- 8
  delete from public.media_assets where id = a_upl;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'B deleted A reservation (% rows)', n; end if;
  checks := checks + 1;                                                     -- 9
  delete from public.surf_drops where id = drop_a;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'B deleted A drop (% rows)', n; end if;
  checks := checks + 1;                                                     -- 10
  update storage.objects set metadata = '{"size":1,"mimetype":"image/jpeg"}'
  where bucket_id = 'media-private' and name = o_a_orphan;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'B updated A private object (% rows)', n; end if;
  checks := checks + 1;                                                     -- 11
  delete from storage.objects where bucket_id = 'media-private' and name = o_a_orphan;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'B deleted A private object (% rows)', n; end if;
  checks := checks + 1;                                                     -- 12
  st := null;
  begin perform public.withdraw_owned_media_publication(a_pub); exception when others then st := sqlstate; msg := sqlerrm; end;
  if st is distinct from 'P0001' or msg <> 'media not found for your account' then
    raise exception 'B withdrawal of A media not denied: % %', st, msg;
  end if;
  checks := checks + 1;                                                     -- 13

  -- ------------------------------------- A: ordinary owner (role-less) -----
  perform set_config('request.jwt.claim.sub', owner_a::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', owner_a, 'role', 'authenticated',
    'aud', 'authenticated', 'is_anonymous', false)::text, true);
  if auth.uid() is distinct from owner_a or not public.can_manage_own_media()
     or public.is_moderator() or public.has_role('photographer') or public.has_role('surfer') then
    raise exception 'A identity simulation mismatch';
  end if;
  checks := checks + 1;                                                     -- 14
  -- Immutable-ready protections survive (capable owner, zero rows by state).
  delete from public.media_assets where id = a_pub;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'A hard-deleted ready media (% rows)', n; end if;
  checks := checks + 1;                                                     -- 15
  update storage.objects set metadata = '{"size":1,"mimetype":"image/jpeg"}'
  where bucket_id = 'media-private' and name = o_a_pub;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'A overwrote ready object (% rows)', n; end if;
  checks := checks + 1;                                                     -- 16
  delete from storage.objects where bucket_id = 'media-private' and name = o_a_pub;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'A deleted ready object (% rows)', n; end if;
  checks := checks + 1;                                                     -- 17
  -- Owner positives (same rows B could not touch).
  delete from public.media_assets where id = a_upl;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'A reservation cleanup affected % rows', n; end if;
  checks := checks + 1;                                                     -- 18
  delete from public.surf_drops where id = drop_a;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'A drop delete affected % rows', n; end if;
  checks := checks + 1;                                                     -- 19
  update storage.objects set metadata = '{"size":2048,"mimetype":"image/jpeg"}'
  where bucket_id = 'media-private' and name = o_a_orphan;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'A orphan update affected % rows', n; end if;
  checks := checks + 1;                                                     -- 20
  delete from storage.objects where bucket_id = 'media-private' and name = o_a_orphan;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'A orphan delete affected % rows', n; end if;
  checks := checks + 1;                                                     -- 21
  res := public.withdraw_owned_media_publication(a_pub);
  if res is distinct from a_pub then raise exception 'A withdrawal returned %', res; end if;
  checks := checks + 1;                                                     -- 22

  -- ------------------------------- C: anonymous-auth principal, profile ---
  perform set_config('request.jwt.claim.sub', anon_c::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', anon_c, 'role', 'authenticated',
    'aud', 'authenticated', 'is_anonymous', true)::text, true);
  if auth.uid() is distinct from anon_c or (auth.jwt() ->> 'is_anonymous') is distinct from 'true'
     or public.can_manage_own_media() or public.is_moderator()
     or not exists (select 1 from public.profiles where id = anon_c) then
    raise exception 'C identity simulation mismatch';
  end if;
  checks := checks + 1;                                                     -- 23

  -- media DELETE: control (capable claim, 1 row, aborted) then real denial.
  probe_ok := false;
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', anon_c, 'role', 'authenticated',
      'aud', 'authenticated', 'is_anonymous', false)::text, true);
    delete from public.media_assets where id = c_upl;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0099', message = n::text;
  exception when sqlstate 'P0099' then probe_ok := sqlerrm = '1';
  end;
  if not probe_ok then raise exception 'C media DELETE control did not affect exactly 1 row'; end if;
  checks := checks + 1;                                                     -- 24
  perform set_config('request.jwt.claims', json_build_object('sub', anon_c, 'role', 'authenticated',
    'aud', 'authenticated', 'is_anonymous', true)::text, true);
  if public.can_manage_own_media() then raise exception 'C claims not restored after probe'; end if;
  delete from public.media_assets where id = c_upl;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'anonymous C deleted own reservation (% rows)', n; end if;
  checks := checks + 1;                                                     -- 25

  -- Drop DELETE.
  probe_ok := false;
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', anon_c, 'role', 'authenticated',
      'aud', 'authenticated', 'is_anonymous', false)::text, true);
    delete from public.surf_drops where id = drop_c;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0099', message = n::text;
  exception when sqlstate 'P0099' then probe_ok := sqlerrm = '1';
  end;
  if not probe_ok then raise exception 'C Drop DELETE control did not affect exactly 1 row'; end if;
  checks := checks + 1;                                                     -- 26
  perform set_config('request.jwt.claims', json_build_object('sub', anon_c, 'role', 'authenticated',
    'aud', 'authenticated', 'is_anonymous', true)::text, true);
  if public.can_manage_own_media() then raise exception 'C claims not restored after probe'; end if;
  delete from public.surf_drops where id = drop_c;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'anonymous C deleted own drop (% rows)', n; end if;
  checks := checks + 1;                                                     -- 27

  -- Private Storage UPDATE (orphan object, no ready row).
  probe_ok := false;
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', anon_c, 'role', 'authenticated',
      'aud', 'authenticated', 'is_anonymous', false)::text, true);
    update storage.objects set metadata = '{"size":1,"mimetype":"image/jpeg"}'
    where bucket_id = 'media-private' and name = o_c_orphan;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0099', message = n::text;
  exception when sqlstate 'P0099' then probe_ok := sqlerrm = '1';
  end;
  if not probe_ok then raise exception 'C Storage UPDATE control did not affect exactly 1 row'; end if;
  checks := checks + 1;                                                     -- 28
  perform set_config('request.jwt.claims', json_build_object('sub', anon_c, 'role', 'authenticated',
    'aud', 'authenticated', 'is_anonymous', true)::text, true);
  if public.can_manage_own_media() then raise exception 'C claims not restored after probe'; end if;
  update storage.objects set metadata = '{"size":1,"mimetype":"image/jpeg"}'
  where bucket_id = 'media-private' and name = o_c_orphan;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'anonymous C overwrote own orphan (% rows)', n; end if;
  checks := checks + 1;                                                     -- 29

  -- Private Storage DELETE.
  probe_ok := false;
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', anon_c, 'role', 'authenticated',
      'aud', 'authenticated', 'is_anonymous', false)::text, true);
    delete from storage.objects where bucket_id = 'media-private' and name = o_c_orphan;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0099', message = n::text;
  exception when sqlstate 'P0099' then probe_ok := sqlerrm = '1';
  end;
  if not probe_ok then raise exception 'C Storage DELETE control did not affect exactly 1 row'; end if;
  checks := checks + 1;                                                     -- 30
  perform set_config('request.jwt.claims', json_build_object('sub', anon_c, 'role', 'authenticated',
    'aud', 'authenticated', 'is_anonymous', true)::text, true);
  if public.can_manage_own_media() then raise exception 'C claims not restored after probe'; end if;
  delete from storage.objects where bucket_id = 'media-private' and name = o_c_orphan;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'anonymous C deleted own orphan (% rows)', n; end if;
  checks := checks + 1;                                                     -- 31

  -- Withdraw RPC.
  probe_ok := false;
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', anon_c, 'role', 'authenticated',
      'aud', 'authenticated', 'is_anonymous', false)::text, true);
    res := public.withdraw_owned_media_publication(c_pub);
    select count(*) into n from public.owner_media_publications where media_id = c_pub and withdrawn_at is not null;
    raise exception using errcode = 'P0099', message = (case when res = c_pub then n else -1 end)::text;
  exception when sqlstate 'P0099' then probe_ok := sqlerrm = '1';
  end;
  if not probe_ok then raise exception 'C withdraw control did not withdraw exactly 1 receipt'; end if;
  checks := checks + 1;                                                     -- 32
  perform set_config('request.jwt.claims', json_build_object('sub', anon_c, 'role', 'authenticated',
    'aud', 'authenticated', 'is_anonymous', true)::text, true);
  if public.can_manage_own_media() then raise exception 'C claims not restored after probe'; end if;
  st := null;
  begin perform public.withdraw_owned_media_publication(c_pub); exception when others then st := sqlstate; msg := sqlerrm; end;
  if st is distinct from 'P0001' or msg <> 'authentication required' then
    raise exception 'anonymous C withdrawal not denied by capability: % %', st, msg;
  end if;
  checks := checks + 1;                                                     -- 33

  -- ------------------------------ D: signed in, profile missing (orphan) ---
  perform set_config('request.jwt.claim.sub', noprof_d::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', noprof_d, 'role', 'authenticated',
    'aud', 'authenticated', 'is_anonymous', false)::text, true);
  if auth.uid() is distinct from noprof_d or public.can_manage_own_media()
     or exists (select 1 from public.profiles where id = noprof_d) then
    raise exception 'D identity simulation mismatch';
  end if;
  checks := checks + 1;                                                     -- 34
  -- Controls: identical statement with ONLY a profile row added (trusted), aborted.
  probe_ok := false;
  begin
    execute 'reset role';
    insert into public.profiles (id) values (noprof_d);
    execute 'set local role authenticated';
    update storage.objects set metadata = '{"size":1,"mimetype":"image/jpeg"}'
    where bucket_id = 'media-private' and name = o_d_orphan;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0099', message = n::text;
  exception when sqlstate 'P0099' then probe_ok := sqlerrm = '1';
  end;
  if not probe_ok then raise exception 'D Storage UPDATE control did not affect exactly 1 row'; end if;
  checks := checks + 1;                                                     -- 35
  probe_ok := false;
  begin
    execute 'reset role';
    insert into public.profiles (id) values (noprof_d);
    execute 'set local role authenticated';
    delete from storage.objects where bucket_id = 'media-private' and name = o_d_orphan;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0099', message = n::text;
  exception when sqlstate 'P0099' then probe_ok := sqlerrm = '1';
  end;
  if not probe_ok then raise exception 'D Storage DELETE control did not affect exactly 1 row'; end if;
  checks := checks + 1;                                                     -- 36
  execute 'set local role authenticated';
  if current_user <> 'authenticated' or auth.uid() is distinct from noprof_d or public.can_manage_own_media()
     or exists (select 1 from public.profiles where id = noprof_d) then
    raise exception 'D state not restored after probes';
  end if;
  checks := checks + 1;                                                     -- 37
  update storage.objects set metadata = '{"size":1,"mimetype":"image/jpeg"}'
  where bucket_id = 'media-private' and name = o_d_orphan;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'profile-less D overwrote orphan (% rows)', n; end if;
  checks := checks + 1;                                                     -- 38
  delete from storage.objects where bucket_id = 'media-private' and name = o_d_orphan;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'profile-less D deleted orphan (% rows)', n; end if;
  checks := checks + 1;                                                     -- 39
  st := null;
  begin perform public.withdraw_owned_media_publication(a_pub); exception when others then st := sqlstate; msg := sqlerrm; end;
  if st is distinct from 'P0001' or msg <> 'authentication required' then
    raise exception 'profile-less D withdrawal not denied by capability gate first: % %', st, msg;
  end if;
  checks := checks + 1;                                                     -- 40

  -- ------------------------- M: moderator preservation (no change intended) ---
  perform set_config('request.jwt.claim.sub', mod_m::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', mod_m, 'role', 'authenticated',
    'aud', 'authenticated', 'is_anonymous', false)::text, true);
  if auth.uid() is distinct from mod_m or not public.is_moderator() then
    raise exception 'M identity simulation mismatch';
  end if;
  checks := checks + 1;                                                     -- 41
  -- Existing permissive moderator DELETE branches still apply.
  delete from public.media_assets where id = b_upl;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'moderator media DELETE changed (% rows)', n; end if;
  checks := checks + 1;                                                     -- 42
  -- No widening: private UPDATE never had a moderator branch.
  update storage.objects set metadata = '{"size":1,"mimetype":"image/jpeg"}'
  where bucket_id = 'media-private' and name = o_b_orphan;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'moderator gained foreign private UPDATE (% rows)', n; end if;
  checks := checks + 1;                                                     -- 43
  delete from storage.objects where bucket_id = 'media-private' and name = o_b_orphan;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'moderator private DELETE changed (% rows)', n; end if;
  checks := checks + 1;                                                     -- 44
  -- Moderator is not an owner for the withdraw RPC (unchanged).
  st := null;
  begin perform public.withdraw_owned_media_publication(c_pub); exception when others then st := sqlstate; msg := sqlerrm; end;
  if st is distinct from 'P0001' or msg <> 'media not found for your account' then
    raise exception 'moderator withdraw semantics changed: % %', st, msg;
  end if;
  checks := checks + 1;                                                     -- 45

  -- -------------------------------------------------------- anon SQL role ---
  execute 'set local role anon';
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  if current_user <> 'anon' or auth.uid() is not null then raise exception 'anon simulation mismatch'; end if;
  st := null;
  begin perform public.withdraw_owned_media_publication(c_pub); exception when others then st := sqlstate; end;
  if st is distinct from '42501' then raise exception 'anon role reached withdraw RPC: %', st; end if;
  checks := checks + 1;                                                     -- 46

  -- ------------------------------------------------- trusted read-back ---
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  perform set_config('request.jwt.claims', '{}', true);
  if exists (select 1 from public.media_assets where id in (a_upl, b_upl))
     or (select count(*) from public.media_assets where id in (a_pub, c_upl, c_pub)) <> 3
     or exists (select 1 from public.media_assets where id = a_pub and status <> 'ready') then
    raise exception 'media read-back wrong';
  end if;
  checks := checks + 1;                                                     -- 47
  if exists (select 1 from public.surf_drops where id = drop_a)
     or not exists (select 1 from public.surf_drops where id = drop_c) then
    raise exception 'drop read-back wrong';
  end if;
  checks := checks + 1;                                                     -- 48
  if exists (select 1 from storage.objects where bucket_id = 'media-private' and name in (o_a_orphan, o_b_orphan))
     or (select count(*) from storage.objects where bucket_id = 'media-private'
         and name in (o_a_pub, o_c_orphan, o_c_pub, o_d_orphan)
         and metadata = '{"size":1024,"mimetype":"image/jpeg"}'::jsonb) <> 4 then
    raise exception 'storage read-back wrong (denied objects changed or positives not applied)';
  end if;
  checks := checks + 1;                                                     -- 49
  if not exists (select 1 from public.owner_media_publications where media_id = a_pub and withdrawn_at is not null)
     or not exists (select 1 from public.owner_media_publications where media_id = c_pub and withdrawn_at is null and not blocked) then
    raise exception 'receipt read-back wrong';
  end if;
  checks := checks + 1;                                                     -- 50
  if exists (select 1 from public.profiles where id = noprof_d)
     or exists (select 1 from public.user_roles where user_id = any(array[owner_a, other_b, anon_c, noprof_d])) then
    raise exception 'probe side effects leaked (profile/roles)';
  end if;
  checks := checks + 1;                                                     -- 51
  if public.public_media_eligible(a_pub) then
    raise exception 'withdrawn private media unexpectedly public';
  end if;
  checks := checks + 1;                                                     -- 52

  if checks <> planned then raise exception 'assertion plan mismatch: % of %', checks, planned; end if;
  raise notice 'HERO-45 account-management capability fixture: % of % checks passed (role simulation; metadata-only storage); transaction will rollback', checks, planned;
end $$;
rollback;
