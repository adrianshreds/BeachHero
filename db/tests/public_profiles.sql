-- HERO-8 fixture: no production accounts or stored originals. Roll back all rows.
begin;

insert into auth.users (id, aud, role, email) values
  ('61208000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'profile-a@example.test'),
  ('61208000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'profile-b@example.test');

do $$ begin
  if has_table_privilege('anon', 'public.profiles', 'SELECT')
    or has_column_privilege('anon', 'public.media', 'owner_id', 'SELECT')
    or has_column_privilege('authenticated', 'public.profiles', 'username', 'UPDATE')
    or has_column_privilege('authenticated', 'public.profiles', 'bio', 'UPDATE')
    or has_column_privilege('authenticated', 'public.profiles', 'public_profile_hidden', 'UPDATE')
    or has_function_privilege('anon', 'public.set_public_profile_hidden(boolean)', 'EXECUTE')
    or has_function_privilege('anon', 'public.save_public_profile(text,text,text,boolean,boolean,boolean)', 'EXECUTE')
    or has_function_privilege('anon', 'public.own_public_profile()', 'EXECUTE')
    or has_table_privilege('authenticated', 'beachhero_private.profile_avatars', 'INSERT,UPDATE,DELETE,SELECT')
    or has_function_privilege('authenticated', 'beachhero_private.write_profile_avatar(text,bytea)', 'EXECUTE')
    or has_function_privilege('anon', 'beachhero_private.write_profile_avatar(text,bytea)', 'EXECUTE')
    or not has_function_privilege('beachhero_profile_avatar_writer', 'beachhero_private.write_profile_avatar(text,bytea)', 'EXECUTE')
    or has_table_privilege('beachhero_profile_avatar_writer', 'beachhero_private.profile_avatars', 'INSERT,UPDATE,DELETE,SELECT')
  then raise exception 'FAIL: profile privilege boundary changed'; end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61208000-0000-4000-8000-000000000001"}', true);
do $$ begin
  if (select username from public.own_public_profile()) is not null
     or public.save_public_profile('a', '') <> 'invalid'
     or public.save_public_profile('a.example', '') <> 'invalid'
     or public.save_public_profile('ADMIN', '') <> 'reserved'
     or public.save_public_profile('sample', repeat('x', 281)) <> 'bio_invalid'
  then raise exception 'FAIL: profile validation'; end if;
  if public.save_public_profile(' Sample_Name ', E'Plain\ntext') <> 'saved' then
    raise exception 'FAIL: could not opt in';
  end if;
  if (select username from public.own_public_profile()) is distinct from 'sample_name'
     or (select bio from public.own_public_profile()) is distinct from E'Plain\ntext'
  then raise exception 'FAIL: profile normalization'; end if;
  if exists (select 1 from public.profiles where id = '61208000-0000-4000-8000-000000000002')
  then raise exception 'FAIL: another owner profile row exposed'; end if;
end $$;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61208000-0000-4000-8000-000000000002"}', true);
do $$ begin
  if public.save_public_profile('SAMPLE_NAME', '') <> 'taken'
      or (select username from public.own_public_profile()) is not null
  then raise exception 'FAIL: case collision modified the wrong profile'; end if;
end $$;

reset role;
insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status,
  published_at, hidden_at, hidden_reason, deleting_at)
select id, '61208000-0000-4000-8000-000000000001', 'pavones', '2026-12-01', 'photo', 'image/jpeg',
  '61208000-0000-4000-8000-000000000001/' || id::text || '.jpg',
  case n when 26 then 'draft' when 27 then 'hidden' else 'published' end,
  case when n <> 26 then now() end, case when n = 27 then now() end,
  case when n = 27 then 'Synthetic moderation' end, case when n = 28 then now() end
from (select n, ('61208100-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid as id
      from generate_series(1, 28) n) fixtures;
select pg_temp.bh_ready(id) from public.media where status = 'published' and deleting_at is null and id::text like '612081%';

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
declare
  captures jsonb;
  cursor jsonb;
begin
  select p.captures into strict captures from public.public_profile('sample_name') p;
  cursor := captures->23;
  if jsonb_array_length(captures) <> 25 or captures->0->>'id' <> '61208100-0000-4000-8000-000000000025'
     or cursor->>'id' <> '61208100-0000-4000-8000-000000000002'
     or (select p.captures->0->>'id' from public.public_profile(
       'sample_name', (cursor->>'captured_on')::date, (cursor->>'published_at')::timestamptz, (cursor->>'id')::uuid) p)
       <> '61208100-0000-4000-8000-000000000001'
  then raise exception 'FAIL: profile captures included private rows or paginated incorrectly'; end if;
  if exists (select 1 from public.capture_profile_credit('61208100-0000-4000-8000-000000000026'))
     or exists (select 1 from public.capture_profile_credit('61208100-0000-4000-8000-000000000027'))
     or exists (select 1 from public.capture_profile_credit('61208100-0000-4000-8000-000000000028'))
     or (select username from public.capture_profile_credit('61208100-0000-4000-8000-000000000001')) <> 'sample_name'
     or captures->0 ?| array['owner_id','account_id','email','storage_path']
  then raise exception 'FAIL: public capture projection leaked private information'; end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61208000-0000-4000-8000-000000000001"}', true);
do $$ begin
  if public.set_public_profile_hidden(true) <> 'saved' then raise exception 'FAIL: hide'; end if;
  if not (select hidden from public.own_public_profile())
     or exists (select 1 from public.public_profile('sample_name'))
     or exists (select 1 from public.capture_profile_credit('61208100-0000-4000-8000-000000000001'))
  then raise exception 'FAIL: hiding did not withdraw the profile and capture credit'; end if;
  if public.save_public_profile('new_name', '   ') <> 'saved' then raise exception 'FAIL: rename'; end if;
  if exists (select 1 from public.public_profile('new_name')) then
    raise exception 'FAIL: editing a hidden profile published it';
  end if;
  if public.set_public_profile_hidden(false) <> 'saved' then raise exception 'FAIL: restore'; end if;
  if (select hidden from public.own_public_profile())
     or (select username from public.capture_profile_credit('61208100-0000-4000-8000-000000000001')) is distinct from 'new_name'
  then raise exception 'FAIL: hidden edit or restoration'; end if;
  if (select bio from public.public_profile('new_name')) is not null
  then raise exception 'FAIL: bio clear'; end if;
end $$;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61208000-0000-4000-8000-000000000002"}', true);
do $$ begin
  if public.save_public_profile('Sample_Name', '') <> 'saved' then raise exception 'FAIL: reuse'; end if;
  if (select username from public.capture_profile_credit('61208100-0000-4000-8000-000000000001')) is distinct from 'new_name'
     or (select captures from public.public_profile('sample_name')) is distinct from '[]'::jsonb
     or exists (select 1 from public.public_profile(
       'sample_name', p_credit_capture => '61208100-0000-4000-8000-000000000001'))
     or not exists (select 1 from public.public_profile(
       'new_name', p_credit_capture => '61208100-0000-4000-8000-000000000001'))
     or exists (select 1 from public.public_profile(
       'new_name', p_credit_capture => '61208100-0000-4000-8000-000000000027'))
  then raise exception 'FAIL: reclaimed username misattributed a capture'; end if;
end $$;

reset role;
select public.begin_account_deletion('61208000-0000-4000-8000-000000000001');
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  if exists (select 1 from public.public_profile('new_name'))
     or exists (select 1 from public.capture_profile_credit('61208100-0000-4000-8000-000000000001'))
  then raise exception 'FAIL: deletion pending still exposed the profile'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61208000-0000-4000-8000-000000000001"}', true);
do $$ begin
  if public.save_public_profile('late_edit', '') <> 'inactive'
     or exists (select 1 from public.own_public_profile())
  then raise exception 'FAIL: stale session retained profile permissions'; end if;
end $$;
select 'Public profile policy, lifetime and credit checks passed' as result;

rollback;
