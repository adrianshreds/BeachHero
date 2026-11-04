-- HERO-19: moderation_reports provenance + atomic audited triage.
create extension if not exists pgcrypto;

do $$
declare
  reporter uuid := gen_random_uuid();
  other_user uuid := gen_random_uuid();
  mod_user uuid := gen_random_uuid();
  report_id uuid := gen_random_uuid();
  target uuid := gen_random_uuid();
  cnt integer;
  status_now public.report_status;
  action_count integer;
begin
  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at
  ) values
    (reporter, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero19-reporter@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Reporter"}'::jsonb, now(), now()),
    (other_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero19-other@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Other"}'::jsonb, now(), now()),
    (mod_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero19-mod@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Mod"}'::jsonb, now(), now());

  insert into public.user_roles (user_id, role) values
    (reporter, 'surfer'),
    (other_user, 'surfer'),
    (mod_user, 'moderator')
  on conflict do nothing;

  -- HERO-19: SQL fixtures are treated as pilot-confirmed adults.
  update public.profiles
  set adult_confirmed_at = now()
  where id in (reporter, other_user, mod_user)
    and adult_confirmed_at is null;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', reporter::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  insert into public.moderation_reports (
    id, reporter_id, target_table, target_id, reason, details, status
  ) values (
    report_id, reporter, 'media_assets', target, 'inappropriate', 'hero19 rls', 'open'
  );

  begin
    insert into public.moderation_reports (
      reporter_id, target_table, target_id, reason, status
    ) values (
      other_user, 'media_assets', target, 'spam', 'open'
    );
    raise exception 'reporter must not forge another reporter_id';
  exception
    when insufficient_privilege then null;
    when others then
      if position('reporter must not forge' in sqlerrm) > 0 then raise; end if;
      null;
  end;

  select count(*) into cnt from public.moderation_reports where id = report_id;
  if cnt <> 1 then
    raise exception 'reporter should read own report';
  end if;

  perform set_config('request.jwt.claim.sub', other_user::text, true);
  select count(*) into cnt from public.moderation_reports where id = report_id;
  if cnt <> 0 then
    raise exception 'other user must not read foreign reports';
  end if;

  update public.moderation_reports set status = 'resolved' where id = report_id;
  get diagnostics cnt = row_count;
  if cnt <> 0 then
    raise exception 'non-moderator must not update report status';
  end if;

  set local role anon;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  select count(*) into cnt from public.moderation_reports;
  if cnt <> 0 then
    raise exception 'anon must not read moderation_reports';
  end if;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', mod_user::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  select count(*) into cnt from public.moderation_reports where id = report_id;
  if cnt <> 1 then
    raise exception 'moderator should read all reports';
  end if;

  -- Direct status update must fail even for moderators (bypass audit).
  begin
    update public.moderation_reports
    set status = 'in_review'
    where id = report_id;
    raise exception 'direct moderator status update must fail';
  exception
    when others then
      if position('direct moderator status update must fail' in sqlerrm) > 0 then
        raise;
      end if;
      if position('triage_moderation_report' in sqlerrm) = 0 then
        raise exception 'expected triage-only status error, got: %', sqlerrm;
      end if;
  end;

  -- Provenance overwrite must fail.
  begin
    update public.moderation_reports
    set reason = 'tampered'
    where id = report_id;
    raise exception 'moderator must not overwrite report reason';
  exception
    when others then
      if position('moderator must not overwrite report reason' in sqlerrm) > 0 then
        raise;
      end if;
      if position('provenance' in sqlerrm) = 0 then
        raise exception 'expected provenance immutability error, got: %', sqlerrm;
      end if;
  end;

  begin
    update public.moderation_reports
    set reporter_id = mod_user, target_id = gen_random_uuid()
    where id = report_id;
    raise exception 'moderator must not rebind reporter/target';
  exception
    when others then
      if position('moderator must not rebind reporter/target' in sqlerrm) > 0 then
        raise;
      end if;
      if position('provenance' in sqlerrm) = 0 then
        raise exception 'expected provenance immutability error, got: %', sqlerrm;
      end if;
  end;

  -- Atomic triage succeeds with exactly one audit row.
  perform public.triage_moderation_report(report_id, 'in_review', 'hero19 triage');

  select status into status_now from public.moderation_reports where id = report_id;
  if status_now is distinct from 'in_review' then
    raise exception 'moderator triage RPC should update report status';
  end if;

  select count(*) into action_count
  from public.moderation_actions
  where target_table = 'moderation_reports'
    and target_id = report_id
    and action_type = 'report_triage';
  if action_count <> 1 then
    raise exception 'authorized triage must create exactly one audit entry';
  end if;

  -- Replay same status rejected; status unchanged and no extra audit.
  begin
    perform public.triage_moderation_report(report_id, 'in_review', 'replay');
    raise exception 'duplicate triage status must fail';
  exception
    when others then
      if position('duplicate triage status must fail' in sqlerrm) > 0 then raise; end if;
      if position('already has status' in sqlerrm) = 0 then
        raise exception 'expected already-has-status error, got: %', sqlerrm;
      end if;
  end;

  select count(*) into action_count
  from public.moderation_actions
  where target_table = 'moderation_reports'
    and target_id = report_id
    and action_type = 'report_triage';
  if action_count <> 1 then
    raise exception 'failed replay must not add audit rows';
  end if;

  -- Non-moderator cannot call triage RPC
  perform set_config('request.jwt.claim.sub', reporter::text, true);
  begin
    perform public.triage_moderation_report(report_id, 'resolved', 'nope');
    raise exception 'non-moderator must not triage reports';
  exception
    when others then
      if position('non-moderator must not triage reports' in sqlerrm) > 0 then raise; end if;
      if position('moderator role required' in sqlerrm) = 0 then
        raise exception 'expected moderator role required, got: %', sqlerrm;
      end if;
  end;

  begin
    insert into public.moderation_actions (
      moderator_id, action_type, target_table, target_id, notes
    ) values (
      reporter, 'report_triage', 'moderation_reports', report_id, 'should fail'
    );
    raise exception 'non-moderator must not insert moderation_actions';
  exception
    when insufficient_privilege then null;
    when others then
      if position('non-moderator must not insert' in sqlerrm) > 0 then raise; end if;
      null;
  end;

  raise notice 'HERO-19 moderation reports RLS checks passed';
end;
$$;
