-- Test with disposable users. No hosted configuration or identity survives rollback.
begin;
insert into beachhero_private.hosted_identity_gateway(issuer, audience)
values ('https://beachhero.app', 'https://demo-project.example.invalid');

insert into auth.users (id, aud, role, email, email_confirmed_at) values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'actor@hosted.invalid', now()),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'other@hosted.invalid', now());
insert into beachhero_private.better_auth_identities (issuer, subject, account_id)
values ('urn:beachhero:identity:better-auth:primary', 'verified-subject', '11111111-1111-4111-8111-111111111111');

do $$ begin
  if (public.beachhero_access_token('{"user_id":"11111111-1111-4111-8111-111111111111","authentication_method":"password","claims":{}}') ? 'error')
    is not true then raise exception 'Hosted gateway allowed a native password token'; end if;
  if (public.beachhero_access_token('{"user_id":"11111111-1111-4111-8111-111111111111","authentication_method":"magiclink","claims":{}}') ? 'claims')
    is not true then raise exception 'Native mailbox proof was broken'; end if;
  if has_table_privilege('authenticated', 'beachhero_private.hosted_identity_gateway', 'SELECT')
    or has_function_privilege('anon', 'public.hosted_credential_ready()', 'EXECUTE') then
    raise exception 'Gateway settings or readiness were exposed';
  end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"iss":"https://beachhero.app","aud":"https://demo-project.example.invalid","sub":"11111111-1111-4111-8111-111111111111","bh_subject":"verified-subject","role":"authenticated","scope":"beachhero:data"}', true);
do $$ begin
  if not public.hosted_credential_ready() or not public.beachhero_active_session() then
    raise exception 'Verified actor refused';
  end if;
  perform set_config('request.jwt.claims', replace(current_setting('request.jwt.claims'),
    '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'), true);
  if public.hosted_credential_ready() or public.beachhero_active_session() then
    raise exception 'Wrong account accepted';
  end if;
  perform set_config('request.jwt.claims', '{"iss":"https://demo-project.example.invalid/auth/v1","aud":"authenticated","sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
  if public.hosted_credential_ready() or public.beachhero_active_session() or exists (select from public.own_public_profile()) then
    raise exception 'Native mailbox proof gave photographer access';
  end if;
end $$;
reset role;

set local role beachhero_media_reader;
select set_config('request.jwt.claims', '{"iss":"https://beachhero.app","aud":["https://demo-project.example.invalid"],"sub":"00000000-0000-4000-8000-000000000000","role":"beachhero_media_reader","scope":"beachhero:published"}', true);
do $$ begin
  if not public.hosted_credential_ready() then raise exception 'Reader token refused'; end if;
  perform set_config('request.jwt.claims', replace(current_setting('request.jwt.claims'),
    'https://beachhero.app','https://elsewhere.invalid'), true);
  if public.hosted_credential_ready() then raise exception 'Wrong reader issuer accepted'; end if;
end $$;
reset role;
select 'hosted identity gateway: all checks passed' as result;
rollback;
