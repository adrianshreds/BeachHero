-- HERO-19 Part A: media takedown enforcement + retention/purge.
-- Rolls back its own fixtures via top-level begin/rollback when run alone.
-- When wrapped by an outer transaction for shared-DB verification, strip these.

begin;

create extension if not exists pgcrypto;

do $$
declare
  photo uuid := gen_random_uuid();
  surfer uuid := gen_random_uuid();
  mod_user uuid := gen_random_uuid();
  self_mod uuid := gen_random_uuid();
  beach uuid;
  public_media uuid := gen_random_uuid();
  private_media uuid := gen_random_uuid();
  self_media uuid := gen_random_uuid();
  candidate uuid := gen_random_uuid();
  search_id uuid := gen_random_uuid();
  report_id uuid := gen_random_uuid();
  public_path text;
  private_path text;
  self_path text;
  recorded_path text;
  event_id uuid;
  purge_event_id uuid;
  cnt integer;
  status_now public.moderation_status;
  gallery_count integer;
  preview_flag boolean;
  raised boolean;
  purge_count integer;
  audit_reason text;
  audit_has_content boolean;
  anon_can_read boolean;
begin
  select id into beach from public.beaches where slug = 'rincon' limit 1;
  if beach is null then
    raise exception 'seed beach rincon missing';
  end if;

  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at
  ) values
    (photo, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero19-td-photo@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"TD Photo"}'::jsonb, now(), now()),
    (surfer, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero19-td-surfer@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"TD Surfer"}'::jsonb, now(), now()),
    (mod_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero19-td-mod@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"TD Mod"}'::jsonb, now(), now()),
    (self_mod, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero19-td-selfmod@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"TD SelfMod"}'::jsonb, now(), now());

  insert into public.user_roles (user_id, role) values
    (photo, 'photographer'),
    (surfer, 'surfer'),
    (mod_user, 'moderator'),
    (self_mod, 'moderator'),
    (self_mod, 'photographer')
  on conflict do nothing;

  update public.profiles set matching_opt_in = true where id = surfer;

  public_path := photo::text || '/2026/hero19-public.jpg';
  private_path := photo::text || '/2026/hero19-private.jpg';
  self_path := self_mod::text || '/2026/hero19-self.jpg';

  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values
    ('media-public', public_path, photo, photo::text, 'v1'),
    ('media-private', private_path, photo, photo::text, 'v1'),
    ('media-private', self_path, self_mod, self_mod::text, 'v1');

  insert into public.media_assets (
    id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    visibility, moderation_status, status, capture_local_date,
    declared_byte_size, content_type
  ) values
    (public_media, photo, beach, 'photo', 'media-public', public_path,
     'public', 'approved', 'ready', '2026-08-01', 128, 'image/jpeg'),
    (private_media, photo, beach, 'photo', 'media-private', private_path,
     'private', 'pending', 'ready', '2026-08-01', 128, 'image/jpeg'),
    (self_media, self_mod, beach, 'photo', 'media-private', self_path,
     'private', 'pending', 'ready', '2026-08-01', 128, 'image/jpeg');

  insert into public.footage_search_requests (
    id, surfer_id, beach_id, source, purpose, local_surf_date,
    approx_start_at, approx_end_at, consent_at, status
  ) values (
    search_id, surfer, beach, 'self_reported', 'media_discovery', '2026-08-01',
    '2026-08-01T15:00:00Z', '2026-08-01T17:00:00Z', now(), 'submitted'
  );

  insert into public.footage_candidates (
    id, surfer_id, media_asset_id, search_request_id, authorization_status, match_basis
  ) values (
    candidate, surfer, private_media, search_id, 'visible_to_surfer', 'manual_test'
  );

  insert into public.moderation_reports (
    id, reporter_id, target_table, target_id, reason, details, status
  ) values (
    report_id, surfer, 'media_assets', public_media, 'inappropriate', 'hero19 takedown', 'open'
  );

  -- -------- non-moderator cannot take down --------
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', surfer::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  raised := false;
  begin
    perform public.take_down_media_asset(public_media, 'nope');
  exception
    when others then
      raised := true;
      if position('moderator role required' in sqlerrm) = 0 then
        raise exception 'expected moderator role required, got: %', sqlerrm;
      end if;
  end;
  if not raised then
    raise exception 'non-moderator must not take down media';
  end if;

  -- -------- self-review blocked --------
  perform set_config('request.jwt.claim.sub', self_mod::text, true);
  raised := false;
  begin
    perform public.take_down_media_asset(self_media, 'self');
  exception
    when others then
      raised := true;
      if position('cannot take down their own media' in sqlerrm) = 0 then
        raise exception 'expected self-takedown denial, got: %', sqlerrm;
      end if;
  end;
  if not raised then
    raise exception 'moderator must not take down their own upload';
  end if;

  -- -------- direct status→removed blocked for moderators --------
  perform set_config('request.jwt.claim.sub', mod_user::text, true);
  raised := false;
  begin
    update public.media_assets
    set moderation_status = 'removed'
    where id = public_media;
  exception
    when others then
      raised := true;
      if position('take_down_media_asset' in sqlerrm) = 0 then
        raise exception 'expected RPC-only takedown guard, got: %', sqlerrm;
      end if;
  end;
  if not raised then
    raise exception 'direct moderator removed update must fail';
  end if;

  -- -------- audited public takedown (no SQL Storage rename) --------
  perform public.take_down_media_asset(public_media, 'public abuse', report_id);

  select moderation_status into status_now
  from public.media_assets where id = public_media;
  if status_now is distinct from 'removed' then
    raise exception 'takedown must set moderation_status=removed';
  end if;

  select count(*) into gallery_count
  from public.media_public_gallery where id = public_media;
  if gallery_count <> 0 then
    raise exception 'taken-down media must leave public gallery';
  end if;

  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  -- Original Storage metadata key must remain (no SQL rename).
  select count(*) into cnt
  from storage.objects
  where bucket_id = 'media-public' and name = public_path;
  if cnt <> 1 then
    raise exception 'takedown must keep the original Storage path (no SQL rename)';
  end if;

  select count(*) into cnt
  from storage.objects
  where bucket_id = 'media-public'
    and name like (public_path || '.revoked-%');
  if cnt <> 0 then
    raise exception 'takedown must not create a .revoked-* Storage rename marker';
  end if;

  -- Anon Storage RLS must deny the public object once removed.
  set local role anon;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  select exists (
    select 1
    from storage.objects
    where bucket_id = 'media-public' and name = public_path
  ) into anon_can_read;
  if anon_can_read then
    raise exception 'anon Storage RLS must deny taken-down public object';
  end if;

  -- Owner Storage RLS must deny taken-down public object (no SELECT / signed URLs).
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', photo::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  select exists (
    select 1
    from storage.objects
    where bucket_id = 'media-public' and name = public_path
  ) into anon_can_read;
  if anon_can_read then
    raise exception 'owner Storage RLS must deny taken-down public object';
  end if;

  -- Moderator Storage RLS must also deny (review uses the takedown record).
  perform set_config('request.jwt.claim.sub', mod_user::text, true);
  select exists (
    select 1
    from storage.objects
    where bucket_id = 'media-public' and name = public_path
  ) into anon_can_read;
  if anon_can_read then
    raise exception 'moderator Storage RLS must deny taken-down public object';
  end if;

  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  select e.id, e.reason, e.previous_storage_path
  into event_id, audit_reason, recorded_path
  from public.media_takedown_events e
  where e.media_asset_id = public_media
    and e.reinstated_at is null
    and e.purged_at is null;
  if event_id is null then
    raise exception 'takedown must create an active audit event';
  end if;
  if audit_reason is distinct from 'public abuse' then
    raise exception 'audit reason mismatch';
  end if;
  if recorded_path is distinct from public_path then
    raise exception 'takedown event must record the real original Storage path';
  end if;

  if (
    select e.quarantine_status
    from public.media_takedown_events e
    where e.id = event_id
  ) is distinct from 'pending' then
    raise exception 'takedown must leave quarantine_status=pending';
  end if;

  -- Audit row must not contain content-like fields / payload.
  select exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'media_takedown_events'
      and column_name in (
        'bytes', 'content', 'body', 'payload', 'image', 'checksum_sha256', 'content_type'
      )
  ) into audit_has_content;
  if audit_has_content then
    raise exception 'media_takedown_events must not store content columns';
  end if;

  select count(*) into cnt
  from public.moderation_actions
  where target_table = 'media_assets'
    and target_id = public_media
    and action_type = 'media_takedown';
  if cnt <> 1 then
    raise exception 'takedown must write exactly one moderation_actions audit row';
  end if;

  -- -------- private media takedown blocks footage preview --------
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', surfer::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  select preview_available into preview_flag
  from public.footage_inbox where candidate_id = candidate;
  if preview_flag is not true then
    raise exception 'pre-takedown authorized preview should be available';
  end if;

  perform set_config('request.jwt.claim.sub', mod_user::text, true);
  perform public.take_down_media_asset(private_media, 'private privacy');

  perform set_config('request.jwt.claim.sub', surfer::text, true);
  select preview_available into preview_flag
  from public.footage_inbox where candidate_id = candidate;
  if coalesce(preview_flag, true) then
    raise exception 'taken-down private media must clear preview_available';
  end if;

  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  select count(*) into cnt
  from storage.objects
  where bucket_id = 'media-private' and name = private_path;
  if cnt <> 1 then
    raise exception 'private takedown must keep the original Storage path (no SQL rename)';
  end if;

  -- Owner cannot SELECT taken-down private object.
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', photo::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  select exists (
    select 1
    from storage.objects
    where bucket_id = 'media-private' and name = private_path
  ) into anon_can_read;
  if anon_can_read then
    raise exception 'owner Storage RLS must deny taken-down private object';
  end if;

  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  -- -------- reinstate within window (begin → complete; no Storage before authz) --------
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', mod_user::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform public.begin_media_reinstatement(public_media, 'false positive');

  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  if (
    select e.reinstate_status
    from public.media_takedown_events e
    where e.media_asset_id = public_media
      and e.reinstated_at is null
      and e.purged_at is null
  ) is distinct from 'restoring' then
    raise exception 'begin_media_reinstatement must set reinstate_status=restoring';
  end if;

  -- Deterministic quarantine key recorded at takedown (before any Storage step).
  if (
    select e.quarantine_storage_path
    from public.media_takedown_events e
    where e.id = event_id
  ) is distinct from public.media_quarantine_object_path(event_id, public_path) then
    raise exception 'takedown must record deterministic quarantine path before Storage';
  end if;

  perform public.complete_media_reinstatement(event_id);

  select moderation_status into status_now
  from public.media_assets where id = public_media;
  if status_now is distinct from 'approved' then
    raise exception 'reinstate must restore previous moderation_status';
  end if;

  set local role anon;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  select count(*) into gallery_count
  from public.media_public_gallery where id = public_media;
  if gallery_count <> 1 then
    raise exception 'reinstate must restore public gallery membership';
  end if;

  -- Public media is delivered only through the app (gallery view + proxy):
  -- anon cannot read media_assets rows, so direct media-public Storage reads
  -- stay denied even after reinstatement. Gallery membership (above) is the
  -- restored public access path.
  select exists (
    select 1
    from storage.objects
    where bucket_id = 'media-public' and name = public_path
  ) into anon_can_read;
  if anon_can_read then
    raise exception 'anon must not read media-public objects directly (app-proxied delivery only)';
  end if;

  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  select count(*) into cnt
  from storage.objects
  where bucket_id = 'media-public' and name = public_path;
  if cnt <> 1 then
    raise exception 'reinstate must leave the original Storage path in place';
  end if;

  -- -------- reinstate denied after purge (SQL lists + completes only) --------
  -- Physical Storage API delete is covered by apps/web media-takedown integration.
  -- Take down again, backdate deadline, list → complete exact event, reinstate fails.
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', mod_user::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform public.take_down_media_asset(public_media, 'purge path');

  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  update public.media_takedown_events
  set
    taken_down_at = now() - interval '40 days',
    reinstate_deadline_at = now() - interval '10 days'
  where media_asset_id = public_media
    and reinstated_at is null
    and purged_at is null;

  select e.id, coalesce(e.revoked_storage_path, e.previous_storage_path)
  into purge_event_id, recorded_path
  from public.media_takedown_events e
  where e.media_asset_id = public_media
    and e.reinstated_at is null
    and e.purged_at is null;
  if purge_event_id is null or recorded_path is null then
    raise exception 'expired takedown must retain the real Storage object identity for purge';
  end if;
  if recorded_path is distinct from public_path then
    raise exception 'purge listing must use the original Storage path';
  end if;

  select count(*) into purge_count
  from public.list_revoked_media_due_for_purge(50) due
  where due.event_id = purge_event_id
    and due.storage_path = recorded_path;
  if purge_count < 1 then
    raise exception 'purge must remove expired revoked Storage objects';
  end if;

  -- Simulate ops Storage API success by completing the exact listed event id.
  -- SQL must not DELETE storage.objects (would orphan backend bytes).
  select public.complete_revoked_media_purge(array[purge_event_id]) into cnt;
  if cnt < 1 then
    raise exception 'complete_revoked_media_purge must finalize the exact deleted event';
  end if;

  select count(*) into cnt
  from public.media_takedown_events
  where media_asset_id = public_media
    and purged_at is not null
    and previous_storage_path is null
    and revoked_storage_path is null;
  if cnt < 1 then
    raise exception 'purge must keep minimal audit row without retained paths';
  end if;

  -- Listed set no longer includes the completed event (idempotent list).
  select count(*) into purge_count
  from public.list_revoked_media_due_for_purge(50) due
  where due.event_id = purge_event_id;
  if purge_count <> 0 then
    raise exception 'completed purge events must leave the due-for-purge list';
  end if;

  -- Active / non-purged content must remain (self_media still present)
  select count(*) into cnt
  from storage.objects
  where bucket_id = 'media-private' and name = self_path;
  if cnt <> 1 then
    raise exception 'purge must never delete active/non-revoked content';
  end if;

  -- No SQL helper may delete storage.objects for purge (Storage API only).
  if to_regprocedure('public.purge_expired_revoked_media_storage(integer)') is not null then
    raise exception 'purge must delete revoked Storage bytes/metadata via Storage API only';
  end if;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', mod_user::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  raised := false;
  begin
    perform public.begin_media_reinstatement(public_media, 'too late');
  exception
    when others then
      raised := true;
      if position('cannot reinstate after purge' in sqlerrm) = 0
         and position('no active takedown event' in sqlerrm) = 0
         and position('reinstatement window has expired' in sqlerrm) = 0 then
        raise exception 'expected post-purge reinstate denial, got: %', sqlerrm;
      end if;
  end;
  if not raised then
    raise exception 'reinstatement must be denied after purge';
  end if;

  -- -------- ACL: service-only RPCs revoked from anon/authenticated --------
  if has_function_privilege('anon', 'public.record_media_quarantine(uuid, text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.record_media_quarantine(uuid, text, text)', 'execute') then
    raise exception 'record_media_quarantine must revoke EXECUTE from anon/authenticated';
  end if;
  if has_function_privilege('anon', 'public.complete_media_reinstatement(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.complete_media_reinstatement(uuid)', 'execute') then
    raise exception 'complete_media_reinstatement must revoke EXECUTE from anon/authenticated';
  end if;
  if has_function_privilege('anon', 'public.list_revoked_media_due_for_purge(integer)', 'execute')
     or has_function_privilege('authenticated', 'public.list_revoked_media_due_for_purge(integer)', 'execute') then
    raise exception 'list_revoked_media_due_for_purge must revoke EXECUTE from anon/authenticated';
  end if;
  if has_function_privilege('anon', 'public.discover_legacy_revoked_object_cleanups(integer)', 'execute')
     or has_function_privilege('authenticated', 'public.discover_legacy_revoked_object_cleanups(integer)', 'execute') then
    raise exception 'discover_legacy_revoked_object_cleanups must revoke EXECUTE from anon/authenticated';
  end if;
  if not has_function_privilege('authenticated', 'public.begin_media_reinstatement(uuid, text)', 'execute') then
    raise exception 'begin_media_reinstatement must grant EXECUTE to authenticated';
  end if;
  if has_function_privilege('anon', 'public.begin_media_reinstatement(uuid, text)', 'execute') then
    raise exception 'begin_media_reinstatement must revoke EXECUTE from anon';
  end if;

  -- -------- client cannot call purge RPCs --------
  raised := false;
  begin
    perform public.list_revoked_media_due_for_purge(10);
  exception
    when others then
      raised := true;
  end;
  if not raised then
    raise exception 'authenticated clients must not list purge candidates';
  end if;

  raised := false;
  begin
    perform public.complete_revoked_media_purge(array[purge_event_id]);
  exception
    when others then
      raised := true;
  end;
  if not raised then
    raise exception 'authenticated clients must not purge revoked media';
  end if;

  -- -------- anon cannot read takedown events --------
  set local role anon;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  begin
    select count(*) into cnt from public.media_takedown_events;
  exception when insufficient_privilege then
    cnt := 0;
  end;
  if cnt <> 0 then
    raise exception 'anon must not read media_takedown_events';
  end if;
  reset role;

  -- -------- moderators never see internal Storage locations --------
  if has_column_privilege('authenticated', 'public.media_takedown_events', 'previous_storage_path', 'SELECT')
     or has_column_privilege('authenticated', 'public.media_takedown_events', 'revoked_storage_path', 'SELECT')
     or has_column_privilege('authenticated', 'public.media_takedown_events', 'previous_storage_bucket', 'SELECT')
     or has_column_privilege('authenticated', 'public.media_takedown_events', 'revoked_storage_bucket', 'SELECT')
     or has_column_privilege('authenticated', 'public.media_takedown_events', 'quarantine_storage_path', 'SELECT')
     or has_column_privilege('authenticated', 'public.media_takedown_events', 'quarantine_storage_bucket', 'SELECT') then
    raise exception 'authenticated must not read takedown Storage locations';
  end if;

  raise notice 'HERO-19 takedown + retention checks passed';
end;
$$;

-- Second DO block: owner withdrawal + no-op public takedown trigger.
do $$
declare
  photo uuid := gen_random_uuid();
  beach uuid;
  withdraw_media uuid := gen_random_uuid();
  withdraw_path text;
  event_id uuid;
  event_type public.media_retention_event_type;
  status_now public.media_asset_status;
  raised boolean;
  cnt integer;
begin
  select id into beach from public.beaches where slug = 'rincon' limit 1;
  if beach is null then
    raise exception 'seed beach rincon missing';
  end if;

  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at
  ) values (
    photo, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    'hero19-td-owner-withdraw@example.test', crypt('not-used', gen_salt('bf')), now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"display_name":"TD Owner Withdraw"}'::jsonb, now(), now()
  );

  insert into public.user_roles (user_id, role) values (photo, 'photographer')
  on conflict do nothing;

  withdraw_path := photo::text || '/2026/hero19-owner-withdraw.jpg';
  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values ('media-private', withdraw_path, photo, photo::text, 'v1');

  insert into public.media_assets (
    id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    visibility, moderation_status, status, capture_local_date,
    declared_byte_size, content_type
  ) values (
    withdraw_media, photo, beach, 'photo', 'media-private', withdraw_path,
    'private', 'pending', 'ready', '2026-08-01', 128, 'image/jpeg'
  );

  -- Direct status→removed must fail (RPC only).
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', photo::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  raised := false;
  begin
    update public.media_assets
    set status = 'removed'
    where id = withdraw_media;
  exception
    when others then
      raised := true;
      if position('withdraw_own_media_asset' in sqlerrm) = 0 then
        raise exception 'expected RPC-only withdrawal guard, got: %', sqlerrm;
      end if;
  end;
  if not raised then
    raise exception 'direct owner status=removed update must fail';
  end if;

  perform public.withdraw_own_media_asset(withdraw_media, 'owner cleanup');

  select status into status_now from public.media_assets where id = withdraw_media;
  if status_now is distinct from 'removed' then
    raise exception 'owner withdrawal must set status=removed';
  end if;

  -- Takedown events are not owner-readable (RLS); inspect as postgres.
  set local role postgres;
  select e.id, e.event_type into event_id, event_type
  from public.media_takedown_events e
  where e.media_asset_id = withdraw_media
    and e.reinstated_at is null
    and e.purged_at is null;
  if event_id is null or event_type is distinct from 'owner_withdrawal' then
    raise exception 'owner withdrawal must create owner_withdrawal event';
  end if;
  set local role authenticated;

  -- Owner Storage RLS denies after status=removed.
  select exists (
    select 1 from storage.objects
    where bucket_id = 'media-private' and name = withdraw_path
  ) into raised;
  if raised then
    raise exception 'owner Storage RLS must deny withdrawn private object';
  end if;

  -- public takedown trigger must not SQL-rename on leave-gallery style updates.
  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  -- Fixture: approved public gallery row; change visibility via service (no rename).
  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values ('media-public', photo::text || '/2026/hero19-no-rename.jpg', photo, photo::text, 'v2');

  insert into public.media_assets (
    id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    visibility, moderation_status, status, capture_local_date,
    declared_byte_size, content_type
  ) values (
    gen_random_uuid(), photo, beach, 'photo', 'media-public',
    photo::text || '/2026/hero19-no-rename.jpg',
    'public', 'approved', 'ready', '2026-08-01', 64, 'image/jpeg'
  );

  update public.media_assets
  set visibility = 'private'
  where storage_path = photo::text || '/2026/hero19-no-rename.jpg';

  select count(*) into cnt
  from storage.objects
  where bucket_id = 'media-public'
    and name like (photo::text || '/2026/hero19-no-rename.jpg.revoked-%');
  if cnt <> 0 then
    raise exception 'public takedown trigger must not SQL-rename';
  end if;

  select count(*) into cnt
  from storage.objects
  where bucket_id = 'media-public'
    and name = photo::text || '/2026/hero19-no-rename.jpg';
  if cnt <> 1 then
    raise exception 'public takedown trigger must not SQL-rename (original must remain)';
  end if;

  raise notice 'HERO-19 owner withdrawal + no-rename checks passed';
end;
$$;

rollback;
