-- HERO-19 groundwork: moderation_reports RLS and moderator-only updates.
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

  -- Reporter inserts own report
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', reporter::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  insert into public.moderation_reports (
    id, reporter_id, target_table, target_id, reason, details, status
  ) values (
    report_id, reporter, 'media_assets', target, 'inappropriate', 'hero19 rls', 'open'
  );

  -- Forged reporter_id must fail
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
      -- RLS with check failure
      null;
  end;

  select count(*) into cnt from public.moderation_reports where id = report_id;
  if cnt <> 1 then
    raise exception 'reporter should read own report';
  end if;

  -- Other user cannot read or update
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

  -- Anon cannot read
  set local role anon;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  select count(*) into cnt from public.moderation_reports;
  if cnt <> 0 then
    raise exception 'anon must not read moderation_reports';
  end if;

  -- Moderator can read and triage
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', mod_user::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  select count(*) into cnt from public.moderation_reports where id = report_id;
  if cnt <> 1 then
    raise exception 'moderator should read all reports';
  end if;

  update public.moderation_reports
  set status = 'in_review'
  where id = report_id;

  select status into status_now from public.moderation_reports where id = report_id;
  if status_now is distinct from 'in_review' then
    raise exception 'moderator should update report status';
  end if;

  insert into public.moderation_actions (
    moderator_id, action_type, target_table, target_id, notes
  ) values (
    mod_user, 'report_triage', 'moderation_reports', report_id, 'moved to in_review'
  );

  -- Non-moderator cannot insert moderation_actions
  perform set_config('request.jwt.claim.sub', reporter::text, true);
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
