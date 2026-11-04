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
  restore_token uuid;
  purge_token uuid;
  lease_token uuid;
  fn_sig text;
  fn_name text;
  auth_ok boolean;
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

  -- -------- reinstate requires quarantine done; lease serializes Storage --------
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', mod_user::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  raised := false;
  begin
    perform public.begin_media_reinstatement(public_media, 'too early');
  exception
    when others then
      raised := true;
      if position('quarantine must complete before reinstatement' in sqlerrm) = 0 then
        raise exception 'expected pending-quarantine begin denial, got: %', sqlerrm;
      end if;
  end;
  if not raised then
    raise exception 'begin_media_reinstatement must require quarantine_status=done';
  end if;

  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  -- Deterministic quarantine key recorded at takedown (before any Storage step).
  if (
    select e.quarantine_storage_path
    from public.media_takedown_events e
    where e.id = event_id
  ) is distinct from public.media_quarantine_object_path(event_id, public_path) then
    raise exception 'takedown must record deterministic quarantine path before Storage';
  end if;

  -- Quarantine-in-flight lease blocks begin and purge listing.
  perform public.claim_media_storage_op(event_id, 'quarantine', 300);

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', mod_user::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  -- Still pending; begin must fail for quarantine-not-done (lease also blocks).
  raised := false;
  begin
    perform public.begin_media_reinstatement(public_media, 'lease held');
  exception
    when others then
      raised := true;
  end;
  if not raised then
    raise exception 'quarantine in flight must block begin_media_reinstatement';
  end if;

  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  update public.media_takedown_events
  set
    taken_down_at = now() - interval '40 days',
    reinstate_deadline_at = now() - interval '10 days',
    storage_op = null,
    storage_lease_token = null,
    storage_lease_until = null
  where id = event_id;

  -- Re-claim quarantine lease and confirm purge listing skips unexpired lease.
  perform public.claim_media_storage_op(event_id, 'quarantine', 300);
  -- Copy the variable to avoid ambiguity with the listing's event_id column.
  perform set_config('hero19test.cur_event', event_id::text, true);
  select count(*) into purge_count
  from public.list_revoked_media_due_for_purge(50) due
  where due.event_id = current_setting('hero19test.cur_event')::uuid;
  if purge_count <> 0 then
    raise exception 'purge listing must skip events with an unexpired Storage lease';
  end if;

  -- Expire the quarantine lease while quarantine is still pending, and move
  -- back inside the reinstatement window.
  update public.media_takedown_events
  set
    storage_lease_until = clock_timestamp() - interval '1 second',
    taken_down_at = now() - interval '1 day',
    reinstate_deadline_at = now() + interval '20 days'
  where id = event_id;

  -- Stale (expired) lease can be reclaimed.
  perform public.claim_media_storage_op(event_id, 'quarantine', 60);

  -- Then simulate the quarantine finishing (release lease, mark done).
  update public.media_takedown_events
  set
    quarantine_status = 'done',
    storage_op = null,
    storage_lease_token = null,
    storage_lease_until = null
  where id = event_id;

  -- -------- reinstate within window (begin → claim restore → complete) --------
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

  restore_token := public.claim_media_storage_op(event_id, 'restore', 300);
  perform public.complete_media_reinstatement(event_id, restore_token);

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
    raise exception 'purge listing must include expired revoked events with Storage paths';
  end if;

  -- Active / non-revoked paths must never appear in the purge listing.
  select count(*) into purge_count
  from public.list_revoked_media_due_for_purge(50) due
  where due.storage_path = self_path
     or due.secondary_storage_path = self_path;
  if purge_count <> 0 then
    raise exception 'purge listing must never include active/non-revoked Storage paths';
  end if;

  -- Simulate ops Storage API success: claim purge lease then complete.
  -- SQL must not DELETE storage.objects (would orphan backend bytes).
  -- Mark quarantine done so listing targets the quarantine key (path still set).
  update public.media_takedown_events
  set quarantine_status = 'done'
  where id = purge_event_id
    and quarantine_status = 'pending';

  purge_token := public.claim_media_storage_op(purge_event_id, 'purge', 300);

  -- Purge lease blocks reinstatement begin (event is expired anyway).
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', mod_user::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  raised := false;
  begin
    perform public.begin_media_reinstatement(public_media, 'lease held by purge');
  exception
    when others then
      raised := true;
  end;
  if not raised then
    raise exception 'purge holding the lease must block reinstatement';
  end if;

  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  if not public.complete_revoked_media_purge(purge_event_id, purge_token) then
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

  -- Active / non-purged content must remain (self_media still present). Completing
  -- purge never touches storage.objects — verify the active object metadata row.
  select count(*) into cnt
  from storage.objects
  where bucket_id = 'media-private' and name = self_path;
  if cnt <> 1 then
    raise exception 'complete_revoked_media_purge must not delete active Storage objects';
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

  -- -------- ACL: every SECURITY DEFINER non-trigger fn from this migration --------
  for fn_sig in
    select p.oid::regprocedure::text
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosecdef
      and p.prokind = 'f'
      and p.proname in (
        'media_storage_path_is_live',
        'take_down_media_asset',
        'withdraw_own_media_asset',
        'claim_media_storage_op',
        'release_media_storage_op',
        'validate_media_storage_lease',
        'abandon_stale_media_reinstatement',
        'record_media_quarantine',
        'list_pending_media_quarantine',
        'begin_media_reinstatement',
        'complete_media_reinstatement',
        'list_pending_media_reinstatements',
        'list_revoked_media_due_for_purge',
        'complete_revoked_media_purge',
        'discover_legacy_revoked_object_cleanups',
        'list_legacy_revoked_metadata_for_reconcile',
        'realign_legacy_revoked_storage_metadata',
        'complete_legacy_revoked_object_cleanup',
        'mark_legacy_revoked_object_cleanup_failure',
        'seed_legacy_revoked_metadata_fixture'
      )
  loop
    if has_function_privilege('anon', fn_sig, 'execute') then
      raise exception 'SECURITY DEFINER % must revoke EXECUTE from anon', fn_sig;
    end if;
    -- regprocedure::text omits the schema when public is on search_path.
    fn_name := 'public.' || regexp_replace(split_part(fn_sig, '(', 1), '^public\.', '');
    auth_ok := fn_name in (
      'public.begin_media_reinstatement',
      'public.take_down_media_asset',
      'public.withdraw_own_media_asset'
    );
    if auth_ok then
      if not has_function_privilege('authenticated', fn_sig, 'execute') then
        raise exception '% must grant EXECUTE to authenticated', fn_sig;
      end if;
    else
      if has_function_privilege('authenticated', fn_sig, 'execute') then
        raise exception 'SECURITY DEFINER % must revoke EXECUTE from authenticated', fn_sig;
      end if;
    end if;
  end loop;

  if not has_function_privilege('authenticated', 'public.begin_media_reinstatement(uuid, text)', 'execute') then
    raise exception 'begin_media_reinstatement must grant EXECUTE to authenticated';
  end if;
  if has_function_privilege('anon', 'public.begin_media_reinstatement(uuid, text)', 'execute') then
    raise exception 'begin_media_reinstatement must revoke EXECUTE from anon';
  end if;
  if has_function_privilege('anon', 'public.record_media_quarantine(uuid, text, text, uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.record_media_quarantine(uuid, text, text, uuid)', 'execute') then
    raise exception 'record_media_quarantine must revoke EXECUTE from anon/authenticated';
  end if;
  if has_function_privilege('anon', 'public.complete_media_reinstatement(uuid, uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.complete_media_reinstatement(uuid, uuid)', 'execute') then
    raise exception 'complete_media_reinstatement must revoke EXECUTE from anon/authenticated';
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
    perform public.complete_revoked_media_purge(purge_event_id, gen_random_uuid());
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

  -- Withdrawn (status = removed) media: only the HERO-19 transition guard
  -- covers this; the owner must not rebind its Storage location.
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', photo::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  raised := false;
  begin
    update public.media_assets
    set storage_path = withdraw_path || '.rebound'
    where id = withdraw_media;
  exception
    when others then
      raised := true;
      if position('removed media cannot change storage_bucket, storage_path, or visibility' in sqlerrm) = 0 then
        raise exception 'expected withdrawn-media rebind guard, got: %', sqlerrm;
      end if;
  end;
  if not raised then
    raise exception 'owner must not rebind storage_path of withdrawn media';
  end if;
  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  raise notice 'HERO-19 owner withdrawal + no-rename checks passed';
end;
$$;

-- Third DO block: leases leftovers, removed-key writes, abandon, fixture harden.
do $$
declare
  photo uuid := gen_random_uuid();
  mod_user uuid := gen_random_uuid();
  beach uuid;
  media_id uuid := gen_random_uuid();
  media_path text;
  event_id uuid;
  lease_token uuid;
  raised boolean;
  cnt integer;
  q_path text;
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
     'hero19-td-lease-photo@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"TD Lease Photo"}'::jsonb, now(), now()),
    (mod_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero19-td-lease-mod@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"TD Lease Mod"}'::jsonb, now(), now());

  insert into public.user_roles (user_id, role) values
    (photo, 'photographer'),
    (mod_user, 'moderator')
  on conflict do nothing;

  media_path := photo::text || '/2026/hero19-lease-private.jpg';
  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values ('media-private', media_path, photo, photo::text, 'v1');

  insert into public.media_assets (
    id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    visibility, moderation_status, status, capture_local_date,
    declared_byte_size, content_type
  ) values (
    media_id, photo, beach, 'photo', 'media-private', media_path,
    'private', 'pending', 'ready', '2026-08-01', 128, 'image/jpeg'
  );

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', mod_user::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform public.take_down_media_asset(media_id, 'lease and write guards');

  set local role postgres;
  select e.id, e.quarantine_storage_path into event_id, q_path
  from public.media_takedown_events e
  where e.media_asset_id = media_id
    and e.reinstated_at is null
    and e.purged_at is null;
  if event_id is null then
    raise exception 'lease fixture must create an active takedown event';
  end if;

  -- Simulate quarantine move: original key empty, media_assets still removed at
  -- that path. (Direct DELETE is blocked by storage.protect_delete; renaming the
  -- fixture's metadata row is enough here and the whole file rolls back.)
  update storage.objects
  set name = 'quarantine/' || event_id::text || '/' || regexp_replace(media_path, '^.*/', '')
  where bucket_id = 'media-private' and name = media_path;

  -- Owner INSERT/UPDATE at a removed asset key must be denied.
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', photo::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  raised := false;
  begin
    insert into storage.objects (bucket_id, name, owner, owner_id, version)
    values ('media-private', media_path, photo, photo::text, 'v-plant');
  exception
    when others then
      raised := true;
  end;
  if not raised then
    raise exception 'owner insert at a removed asset key must be denied';
  end if;

  -- Re-insert as service so UPDATE denial can be checked.
  set local role postgres;
  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values ('media-private', media_path, photo, photo::text, 'v1');

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', photo::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  update storage.objects
  set version = 'v-hijack'
  where bucket_id = 'media-private' and name = media_path;

  set local role postgres;
  select count(*) into cnt
  from storage.objects
  where bucket_id = 'media-private' and name = media_path and version = 'v-hijack';
  if cnt <> 0 then
    raise exception 'owner update at a removed asset key must be denied';
  end if;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', photo::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  -- Owner cannot rebind storage_path / bucket / visibility while removed.
  raised := false;
  begin
    update public.media_assets
    set storage_path = media_path || '.rebound'
    where id = media_id;
  exception
    when others then
      raised := true;
      -- A moderator-taken-down ready asset is also covered by the older
      -- provenance lock; either guard is a valid denial here. The withdrawn
      -- (status = removed) case, which only the new guard covers, is tested
      -- in the owner-withdrawal block.
      if position('removed media cannot change storage_bucket, storage_path, or visibility' in sqlerrm) = 0
         and position('prepared upload metadata is immutable' in sqlerrm) = 0 then
        raise exception 'expected storage rebind guard, got: %', sqlerrm;
      end if;
  end;
  if not raised then
    raise exception 'removed media must reject storage_path rebind';
  end if;

  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  -- legacy_takedown excluded from pending quarantine list.
  update public.media_takedown_events
  set event_type = 'legacy_takedown', moderator_id = null
  where id = event_id;
  perform set_config('hero19test.cur_event', event_id::text, true);
  select count(*) into cnt
  from public.list_pending_media_quarantine(50) q
  where q.event_id = current_setting('hero19test.cur_event')::uuid;
  if cnt <> 0 then
    raise exception 'list_pending_media_quarantine must exclude legacy_takedown';
  end if;
  -- Restore event type for remaining checks.
  update public.media_takedown_events
  set event_type = 'moderator_takedown', moderator_id = mod_user
  where id = event_id;

  -- abandon_stale_media_reinstatement returns stuck restoring to idle.
  update public.media_takedown_events
  set
    quarantine_status = 'done',
    reinstate_status = 'restoring',
    reinstate_started_by = mod_user,
    reinstate_started_at = now() - interval '25 hours',
    storage_op = null,
    storage_lease_token = null,
    storage_lease_until = null
  where id = event_id;

  if not public.abandon_stale_media_reinstatement(event_id) then
    raise exception 'abandon_stale_media_reinstatement must clear stale restoring';
  end if;
  if (
    select e.reinstate_status
    from public.media_takedown_events e
    where e.id = event_id
  ) is distinct from 'idle' then
    raise exception 'abandon_stale_media_reinstatement must set reinstate_status=idle';
  end if;
  if (
    select e.quarantine_status
    from public.media_takedown_events e
    where e.id = event_id
  ) is distinct from 'pending' then
    raise exception 'abandon_stale_media_reinstatement must reset quarantine to pending (bytes may be at either key)';
  end if;

  -- seed_legacy_revoked_metadata_fixture refuses a live path.
  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values ('media-private', photo::text || '/2026/hero19-live-fixture.jpg', photo, photo::text, 'v1');
  insert into public.media_assets (
    id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    visibility, moderation_status, status, capture_local_date,
    declared_byte_size, content_type
  ) values (
    gen_random_uuid(), photo, beach, 'photo', 'media-private',
    photo::text || '/2026/hero19-live-fixture.jpg',
    'private', 'pending', 'ready', '2026-08-01', 64, 'image/jpeg'
  );
  raised := false;
  begin
    perform public.seed_legacy_revoked_metadata_fixture(
      'media-private',
      photo::text || '/2026/hero19-live-fixture.jpg',
      40
    );
  exception
    when others then
      raised := true;
      if position('live media_assets references path' in sqlerrm) = 0 then
        raise exception 'expected live-path fixture refusal, got: %', sqlerrm;
      end if;
  end;
  if not raised then
    raise exception 'seed_legacy_revoked_metadata_fixture must refuse a live path';
  end if;

  raise notice 'HERO-19 lease / write-guard / abandon / fixture checks passed';
end;
$$;

rollback;
