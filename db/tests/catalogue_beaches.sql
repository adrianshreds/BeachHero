-- Run via scaled_back_mvp.sql. Clips at all 59 catalogue beaches (20261215000000_catalogue_beaches.sql):
-- the five pilot beaches are unchanged, and the 54 placed surf spots are beaches that take captures and, like
-- the pilot beaches, check-ins (20261216000000_playa_hermosa_osa_check_in.sql for Playa Hermosa - Osa Peninsula,
-- then 20261219000000_all_beaches_check_in.sql for the rest); nobody but the owner role can change the list, and
-- replaying any of the three migrations changes nothing.
-- The id/name pairs themselves are compared with the shipped catalogue by apps/web/scripts/catalogue-beaches.test.mts.
-- Synthetic fixtures only; one transaction, rolled back.
begin;

do $$ begin
  if (select count(*) from public.beaches) <> 59 then
    raise exception 'FAIL: expected 59 beaches, found %', (select count(*) from public.beaches);
  end if;
  if (select count(distinct lower(regexp_replace(translate(name, 'áéíóúñÁÉÍÓÚÑ', 'aeiounAEIOUN'), '[^A-Za-z0-9]+', '', 'g')))
      from public.beaches) <> 59 then
    raise exception 'FAIL: two beaches share a name once case, accents and punctuation are ignored';
  end if;
  if (select count(*) from public.beaches where check_in_enabled) <> 59 then
    raise exception 'FAIL: expected check-ins at all 59 beaches, found %', (select count(*) from public.beaches where check_in_enabled);
  end if;
  if (select array_agg(id || '=' || name order by id) from public.beaches where id in ('dominical', 'pavones', 'santa-teresa', 'tamarindo', 'uvita'))
      is distinct from array['dominical=Dominical', 'pavones=Pavones', 'santa-teresa=Santa Teresa', 'tamarindo=Tamarindo', 'uvita=Playa Chaman'] then
    raise exception 'FAIL: a pilot beach changed';
  end if;
  if (select name from public.beaches where id = 'punta-burica-n7567875499') is distinct from 'Punta Burica'
      or (select name from public.beaches where id = 'ollie-s-point-w469237087') is distinct from 'Ollie''s Point'
      or (select name from public.beaches where id = 'playa-nosara-w411846810') is distinct from 'Nosara' then
    raise exception 'FAIL: a catalogue beach does not carry its reviewed name';
  end if;
  if exists (select 1 from public.beaches where name ~* '(caldera|bombie|drake)') then
    raise exception 'FAIL: an unplaced catalogue entry became a beach';
  end if;
  -- No coordinates or other new data in the database: one boolean was added, nothing else.
  if (select array_agg(column_name::text order by ordinal_position) from information_schema.columns
      where table_schema = 'public' and table_name = 'beaches') is distinct from array['id', 'name', 'created_at', 'check_in_enabled'] then
    raise exception 'FAIL: public.beaches has unexpected columns';
  end if;
end $$;

-- Grants and policy: readable by everyone, written by nobody else; the replaced functions keep their grants.
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if not has_table_privilege(r, 'public.beaches', 'select')
      or has_table_privilege(r, 'public.beaches', 'insert') or has_table_privilege(r, 'public.beaches', 'update')
      or has_table_privilege(r, 'public.beaches', 'delete') or has_table_privilege(r, 'public.beaches', 'truncate')
      or has_column_privilege(r, 'public.beaches', 'check_in_enabled', 'update')
      or not has_function_privilege(r, 'public.beach_activity()', 'execute')
      or has_function_privilege(r, 'beachhero_private.save_check_in(text,text,integer)', 'execute') then
      raise exception 'FAIL: % has the wrong privileges on beaches or check-in functions', r;
    end if;
  end loop;
  if has_function_privilege('anon', 'public.check_in_to_beach(text,text,integer)', 'execute')
    or not has_function_privilege('authenticated', 'public.check_in_to_beach(text,text,integer)', 'execute')
    or not has_function_privilege('authenticated', 'public.check_in_to_beach(text,text)', 'execute') then
    raise exception 'FAIL: check_in_to_beach grants changed';
  end if;
  if (select array_agg(policyname::text || ':' || cmd || ':' || qual) from pg_policies where schemaname = 'public' and tablename = 'beaches')
      is distinct from array['beaches_read:SELECT:true']
    or not (select relrowsecurity from pg_class where oid = 'public.beaches'::regclass) then
    raise exception 'FAIL: the beaches policy changed';
  end if;
end $$;

insert into auth.users (id, aud, role, email) values
  ('61500000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'catalogue-owner@example.test'),
  ('61500000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'catalogue-fan@example.test');

-- Check-ins: guests see a total for every one of the 59 beaches; a catalogue beach takes check-ins through the one
-- write path, an unknown beach is still refused.
set local role anon;
do $$ begin
  if (select count(distinct beach_id) from public.beach_activity()) <> 59
      or (select count(*) from public.beach_activity()) <> 59
      or exists (select 1 from public.beach_activity() a left join public.beaches b on b.id = a.beach_id where b.id is null) then
    raise exception 'FAIL: beach_activity does not return exactly the 59 beaches';
  end if;
end $$;
reset role;

set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61500000-0000-4000-8000-000000000001"}', true);
do $$ begin
  perform public.check_in_to_beach('playa-nosara-w411846810', 'surfing', 2);
  if (select beach_id from public.my_beach_check_in()) is distinct from 'playa-nosara-w411846810' then
    raise exception 'FAIL: a check-in at a catalogue beach was not saved';
  end if;
  perform public.check_in_to_beach('punta-burica-n7567875499', 'filming');
  if (select beach_id from public.my_beach_check_in()) is distinct from 'punta-burica-n7567875499' then
    raise exception 'FAIL: a legacy check-in at a catalogue beach was not saved';
  end if;
  begin
    perform public.check_in_to_beach('caldera-jetty', 'surfing', 2);
    raise exception 'FAIL: a check-in at an unknown beach was accepted';
  exception when invalid_parameter_value then null; end;
  perform public.check_in_to_beach('pavones', 'surfing', 2);
  if (select beach_id from public.my_beach_check_in()) is distinct from 'pavones' then
    raise exception 'FAIL: a check-in at a pilot beach no longer works';
  end if;
end $$;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61500000-0000-4000-8000-000000000002"}', true);
do $$ begin
  perform public.check_in_to_beach('playa-hermosa-osa-peninsula-r14207463', 'filming', 2);
  if (select beach_id from public.my_beach_check_in()) is distinct from 'playa-hermosa-osa-peninsula-r14207463' then
    raise exception 'FAIL: a check-in at Playa Hermosa - Osa Peninsula was not saved';
  end if;
end $$;
reset role;
set local role anon;
do $$ begin
  if (select array[surfing, filming] from public.beach_activity() where beach_id = 'playa-hermosa-osa-peninsula-r14207463')
      is distinct from array[0, 1] then
    raise exception 'FAIL: guests do not see the Playa Hermosa - Osa Peninsula check-in';
  end if;
  -- The owner moved on to Pavones: the catalogue beaches they left read zero, not their old check-ins.
  if (select array_agg(surfing + filming order by beach_id) from public.beach_activity()
      where beach_id in ('playa-nosara-w411846810', 'punta-burica-n7567875499')) is distinct from array[0, 0]
    or (select surfing from public.beach_activity() where beach_id = 'pavones') <> 1 then
    raise exception 'FAIL: the catalogue check-ins were not moved to Pavones';
  end if;
end $$;
reset role;

-- Captures: a photo and a clip at new beaches are ordinary captures, in the gallery and the weekly ranking.
insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at) values
  ('61500000-0000-4000-8001-000000000001', '61500000-0000-4000-8000-000000000001', 'playa-nosara-w411846810', date '2026-11-20',
   'photo', 'image/jpeg', '61500000-0000-4000-8000-000000000001/61500000-0000-4000-8001-000000000001.jpg', 'published', now()),
  ('61500000-0000-4000-8001-000000000002', '61500000-0000-4000-8000-000000000001', 'punta-burica-n7567875499', date '2026-11-20',
   'clip', 'video/mp4', '61500000-0000-4000-8000-000000000001/61500000-0000-4000-8001-000000000002.mp4', 'published', now());
select pg_temp.bh_ready(id) from public.media where id::text like '61500000-0000-4000-8001-%';
insert into beachhero_private.shaka_reactions (account_id, media_id, reacted_at)
values ('61500000-0000-4000-8000-000000000002', '61500000-0000-4000-8001-000000000002', now());
do $$ begin
  begin
    insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status)
    values ('61500000-0000-4000-8001-000000000009', '61500000-0000-4000-8000-000000000001', 'caldera-jetty', date '2026-11-20',
      'photo', 'image/jpeg', '61500000-0000-4000-8000-000000000001/61500000-0000-4000-8001-000000000009.jpg', 'draft');
    raise exception 'FAIL: a capture at an unknown beach was stored';
  exception when foreign_key_violation then null; end;
end $$;

set local role anon;
do $$ begin
  if (select array_agg(id) from public.public_gallery('playa-nosara-w411846810', date '2026-11-20'))
      is distinct from array['61500000-0000-4000-8001-000000000001'::uuid]
    or (select array_agg(id) from public.public_gallery('punta-burica-n7567875499', date '2026-11-20'))
      is distinct from array['61500000-0000-4000-8001-000000000002'::uuid] then
    raise exception 'FAIL: captures at new beaches are not in their public galleries';
  end if;
  if (select media_id from public.landing_weekly_clips() where beach_id = 'punta-burica-n7567875499')
      is distinct from '61500000-0000-4000-8001-000000000002'::uuid then
    raise exception 'FAIL: a clip at a new beach is not in the weekly ranking';
  end if;
  if (select beach_name from public.latest_public_captures(50) where id = '61500000-0000-4000-8001-000000000002')
      is distinct from 'Punta Burica' then
    raise exception 'FAIL: a capture at a new beach does not read its beach name';
  end if;
end $$;
reset role;

-- Replay: applying the three migrations again changes no row, function or grant.
create temp table catalogue_before as
select (select string_agg(id || '|' || name || '|' || check_in_enabled || '|' || created_at, ',' order by id) from public.beaches) beaches,
  pg_get_functiondef('public.beach_activity()'::regprocedure) activity,
  pg_get_functiondef('beachhero_private.save_check_in(text,text,integer)'::regprocedure) save,
  (select proacl::text from pg_proc where oid = 'public.beach_activity()'::regprocedure) activity_acl,
  (select proacl::text from pg_proc where oid = 'beachhero_private.save_check_in(text,text,integer)'::regprocedure) save_acl,
  (select relacl::text from pg_class where oid = 'public.beaches'::regclass) beaches_acl;
\ir ../migrations/20261215000000_catalogue_beaches.sql
\ir ../migrations/20261216000000_playa_hermosa_osa_check_in.sql
\ir ../migrations/20261219000000_all_beaches_check_in.sql
do $$ begin
  if exists (select 1 from catalogue_before b where
      b.beaches is distinct from (select string_agg(id || '|' || name || '|' || check_in_enabled || '|' || created_at, ',' order by id) from public.beaches)
      or b.activity is distinct from pg_get_functiondef('public.beach_activity()'::regprocedure)
      or b.save is distinct from pg_get_functiondef('beachhero_private.save_check_in(text,text,integer)'::regprocedure)
      or b.activity_acl is distinct from (select proacl::text from pg_proc where oid = 'public.beach_activity()'::regprocedure)
      or b.save_acl is distinct from (select proacl::text from pg_proc where oid = 'beachhero_private.save_check_in(text,text,integer)'::regprocedure)
      or b.beaches_acl is distinct from (select relacl::text from pg_class where oid = 'public.beaches'::regclass)) then
    raise exception 'FAIL: replaying the catalogue migrations changed something';
  end if;
  if (select beach_id from beachhero_private.beach_check_ins where account_id = '61500000-0000-4000-8000-000000000001') is distinct from 'pavones'
    or (select beach_id from beachhero_private.beach_check_ins where account_id = '61500000-0000-4000-8000-000000000002')
      is distinct from 'playa-hermosa-osa-peninsula-r14207463'
    or (select count(*) from public.media where id::text like '61500000-0000-4000-8001-%') <> 2 then
    raise exception 'FAIL: replaying the catalogue migrations touched captures or check-ins';
  end if;
end $$;

select 'catalogue beaches: all checks passed' as result;
rollback;
