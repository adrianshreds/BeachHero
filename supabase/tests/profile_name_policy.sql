-- HERO-8 follow-up fixture: synthetic accounts only. Rolls back every row.
begin;

insert into auth.users (id, aud, role, email) values
  ('61209000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'policy-legacy@example.test'),
  ('61209000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'policy-new@example.test'),
  ('61209000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'policy-bare@example.test');

-- The forward migration is safe to apply again on a database that already has it
-- (the same upgrade is how a snapshot of the corrected 20261206100000 reaches this state).
\ir ../migrations/20261206110000_profile_saves_and_name_normalization.sql

-- The policy data and helpers are private.
do $$ begin
  if has_table_privilege('anon', 'beachhero_private.name_policy_terms', 'SELECT')
    or has_table_privilege('authenticated', 'beachhero_private.name_policy_terms', 'SELECT,INSERT,UPDATE,DELETE')
    or has_function_privilege('anon', 'beachhero_private.profile_name_check(text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'beachhero_private.profile_name_check(text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'beachhero_private.clean_instagram_handle(text)', 'EXECUTE')
    or has_column_privilege('authenticated', 'public.profiles', 'instagram_handle', 'UPDATE')
    or has_column_privilege('anon', 'public.profiles', 'instagram_handle', 'SELECT')
    or has_function_privilege('anon', 'public.save_public_profile(text,text,text,boolean,boolean,boolean)', 'EXECUTE')
    or not has_function_privilege('authenticated', 'public.save_public_profile(text,text,text,boolean,boolean,boolean)', 'EXECUTE')
    or exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
               where n.nspname = 'public' and p.proname = 'save_public_profile' and pronargs <> 6)
  then raise exception 'FAIL: name policy privilege boundary or leftover save signature'; end if;
end $$;

-- The policy, both directions. Each row is name, expected result.
do $$
declare
  failures text;
begin
  select string_agg(name || ' expected ' || expect || ' got ' || got, E'\n') into failures from (
    select name, expect, beachhero_private.profile_name_check(name) as got from (values
      -- refused: plain, case, separators, look-alike digits, repeated letters, trailing digits, Spanish spellings
      ('fuck', 'inappropriate'), ('FuCk_You', 'inappropriate'), ('f_u_c_k', 'inappropriate'), ('fuuuuck', 'inappropriate'),
      ('sh1thead', 'inappropriate'), ('n1gger', 'inappropriate'), ('b1tch', 'inappropriate'), ('a55hole99', 'inappropriate'),
      ('f4ggot', 'inappropriate'), ('fag_1', 'inappropriate'), ('nazi_surf', 'inappropriate'), ('n4z1', 'inappropriate'),
      ('hitler', 'inappropriate'), ('k_k_k', 'inappropriate'), ('kys', 'inappropriate'), ('word_fuck_123', 'inappropriate'),
      ('hijueputa', 'inappropriate'), ('hij0_de_puta', 'inappropriate'), ('malparido', 'inappropriate'),
      ('m13rda', 'inappropriate'), ('pend3j0', 'inappropriate'), ('la_puta', 'inappropriate'), ('pvta', 'inappropriate'),
      ('kabron', 'inappropriate'), ('kunt', 'inappropriate'), ('kkkk', 'inappropriate'), ('kkkkk', 'inappropriate'),
      ('k_k_k_k', 'inappropriate'), ('fuuck', 'inappropriate'), ('shiithead', 'inappropriate'), ('fagg', 'inappropriate'),
      ('slutt', 'inappropriate'), ('peenis', 'inappropriate'), ('niggger', 'inappropriate'), ('assshole', 'inappropriate'),
      ('biiitch', 'inappropriate'), ('fuckk', 'inappropriate'), ('puuuta', 'inappropriate'), ('verga', 'inappropriate'), ('violador', 'inappropriate'),
      -- impersonation of staff or the service
      ('admin', 'reserved'), ('Admin', 'reserved'), ('adm1n', 'reserved'), ('a_d_m_i_n', 'reserved'),
      ('beachhero', 'reserved'), ('b34chh3r0', 'reserved'), ('beachhero_support', 'reserved'), ('moderator_cr', 'reserved'),
      ('surf_oficial', 'reserved'), ('soporte', 'reserved'),
      -- allowed: places, surf words, ordinary names, and words that merely contain a refused one
      ('dominical', 'ok'), ('uvita', 'ok'), ('pavones', 'ok'), ('santa_teresa', 'ok'), ('tamarindo', 'ok'),
      ('playa_conchal', 'ok'), ('conchas', 'ok'), ('concha', 'ok'), ('barrel', 'ok'), ('pico_perfecto', 'ok'),
      ('shred', 'ok'), ('kook', 'ok'), ('assassin', 'ok'), ('analyst', 'ok'), ('class_of_92', 'ok'),
      ('scunthorpe', 'ok'), ('sussex', 'ok'), ('penistone', 'ok'), ('peninsula', 'ok'), ('computadora', 'ok'),
      ('vergara', 'ok'), ('calculo', 'ok'), ('pelota', 'ok'), ('pajaro', 'ok'), ('mae', 'ok'), ('dick_dale', 'ok'),
      ('kike', 'ok'), ('maricarmen', 'ok'), ('niger', 'ok'), ('shiitake', 'ok'), ('therapist', 'ok'),
      ('penne_lover', 'ok'), ('putto', 'ok'), ('rappe', 'ok'), ('kunta', 'ok'), ('cys', 'ok'), ('kunta_kinte', 'ok'),
      ('mass', 'ok'), ('hello_world', 'ok'), ('ross', 'ok'), ('cysteine', 'ok'), ('cyst', 'ok'), ('kyle', 'ok'), ('zoo', 'ok'),
      ('mod_squad', 'ok'), ('team_surf', 'ok'), ('wave_rider_99', 'ok'), ('pura_vida', 'ok'), ('surf_cr', 'ok')
    ) v(name, expect)
  ) r where expect <> got;
  if failures is not null then raise exception E'FAIL: name policy\n%', failures; end if;
end $$;

-- Instagram format: accepted forms and what they are saved as, then refused forms.
do $$
declare
  failures text;
begin
  select string_agg(input, ', ') into failures from (values
    ('surf_cr', 'surf_cr'), ('a', 'a'), ('a.b_c', 'a.b_c'), ('_x', '_x'), ('Surf.CR', 'surf.cr'), ('@surf_cr', 'surf_cr'),
    ('  surf_cr  ', 'surf_cr'), (repeat('a', 30), repeat('a', 30)),
    ('@', null), ('.x', null), ('x.', null), ('a..b', null), (repeat('a', 31), null), ('a b', null), ('a/b', null),
    ('https://instagram.com/x', null), ('instagram.com/x', null), ('x?y', null), ('x#y', null), ('x:y', null),
    ('ñandú', null), ('explore', null), ('p', null)
  ) v(input, expected)
  where beachhero_private.clean_instagram_handle(input) is distinct from expected;
  if failures is not null then raise exception 'FAIL: instagram handle format: %', failures; end if;
end $$;

-- A legacy username that today's policy would refuse, written directly (not through the RPC).
update public.profiles set username = 'fuck_legacy', bio = 'Written before the policy.'
where id = '61209000-0000-4000-8000-000000000001';

set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61209000-0000-4000-8000-000000000001"}', true);
do $$ begin
  -- The earlier two-argument form keeps working for the legacy name, in any letter case.
  -- (Each save is its own statement: a stable read in the same statement would not see it.)
  if public.save_public_profile('fuck_legacy', 'Edited bio') <> 'saved'
     or public.save_public_profile('FUCK_LEGACY', 'Edited again') <> 'saved'
  then raise exception 'FAIL: a legacy username did not survive a plain save'; end if;
  if (select bio from public.own_public_profile()) <> 'Edited again'
  then raise exception 'FAIL: legacy save did not persist'; end if;
  -- Instagram can be set, kept by a two-field save, changed and cleared.
  if public.save_public_profile('fuck_legacy', 'Edited again', '@Legacy.Surf', true) <> 'saved'
  then raise exception 'FAIL: could not set the handle'; end if;
  if (select instagram from public.own_public_profile()) <> 'legacy.surf'
  then raise exception 'FAIL: handle not normalized'; end if;
  if public.save_public_profile('fuck_legacy', 'Two-field save') <> 'saved'
  then raise exception 'FAIL: two-field save'; end if;
  if (select instagram from public.own_public_profile()) is distinct from 'legacy.surf'
  then raise exception 'FAIL: a two-field save erased or changed the Instagram handle'; end if;
  if public.save_public_profile('fuck_legacy', 'Edited again', 'a..b', true) <> 'instagram_invalid'
  then raise exception 'FAIL: bad handle accepted'; end if;
  if (select instagram from public.own_public_profile()) is distinct from 'legacy.surf'
     or (select bio from public.own_public_profile()) is distinct from 'Two-field save'
  then raise exception 'FAIL: a refused handle changed the profile'; end if;
  -- Hide and show work for the legacy name.
  if public.set_public_profile_hidden(true) <> 'saved' then raise exception 'FAIL: hide failed for a legacy username'; end if;
  if public.set_public_profile_hidden(false) <> 'saved' then raise exception 'FAIL: show failed for a legacy username'; end if;
end $$;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  if (select instagram from public.public_profile('fuck_legacy')) is distinct from 'legacy.surf'
  then raise exception 'FAIL: a legacy profile and its handle must still read publicly'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61209000-0000-4000-8000-000000000001"}', true);
do $$ begin
  -- Hidden profiles show no handle.
  perform public.set_public_profile_hidden(true);
end $$;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  if exists (select 1 from public.public_profile('fuck_legacy')) then raise exception 'FAIL: hidden profile exposed'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61209000-0000-4000-8000-000000000001"}', true);
do $$ begin
  perform public.set_public_profile_hidden(false);
  -- Removing the handle.
  if public.save_public_profile('fuck_legacy', 'Edited again', '', true) <> 'saved'
  then raise exception 'FAIL: could not remove the handle'; end if;
  if (select instagram from public.own_public_profile()) is not null
  then raise exception 'FAIL: handle still present after removal'; end if;
  -- An explicit NULL is not "no": a change flag that is NULL is refused before anything is written.
  if public.save_public_profile('fuck_legacy', 'null flag', null, false, null, true) <> 'invalid_request'
     or public.save_public_profile('fuck_legacy', 'null flag', null, false, true, null) <> 'invalid_request'
     or public.save_public_profile('fuck_legacy', 'null flag', 'x', null, true, true) <> 'invalid_request'
     or public.save_public_profile('fuck_legacy', 'null flag', null, null, null, null) <> 'invalid_request'
  then raise exception 'FAIL: a NULL change flag was accepted'; end if;
  if (select bio from public.own_public_profile()) is distinct from 'Edited again'
     or (select username from public.own_public_profile()) is distinct from 'fuck_legacy'
  then raise exception 'FAIL: a refused NULL flag changed the profile'; end if;
  -- Field flags: a save changes only what it names. This is what keeps a form that is out
  -- of date (its handle was removed or its username changed in another tab) from writing
  -- those values back.
  if public.save_public_profile(null, null, 'back.in', true, false, false) <> 'saved'
  then raise exception 'FAIL: handle-only save'; end if;
  if (select instagram from public.own_public_profile()) is distinct from 'back.in'
     or (select username from public.own_public_profile()) is distinct from 'fuck_legacy'
     or (select bio from public.own_public_profile()) is distinct from 'Edited again'
  then raise exception 'FAIL: a handle-only save changed something else'; end if;
  if public.save_public_profile(null, null, '', true, false, false) <> 'saved'
  then raise exception 'FAIL: handle-only removal'; end if;
  if (select instagram from public.own_public_profile()) is not null
     or (select username from public.own_public_profile()) is distinct from 'fuck_legacy'
     or (select bio from public.own_public_profile()) is distinct from 'Edited again'
  then raise exception 'FAIL: a handle-only removal changed something else'; end if;
  if public.save_public_profile(null, 'Only the bio', null, false, false, true) <> 'saved'
  then raise exception 'FAIL: bio-only save'; end if;
  if (select instagram from public.own_public_profile()) is not null
     or (select username from public.own_public_profile()) is distinct from 'fuck_legacy'
     or (select bio from public.own_public_profile()) is distinct from 'Only the bio'
  then raise exception 'FAIL: a bio-only save published the handle or changed the name'; end if;
  if public.save_public_profile(null, repeat('x', 281), null, false, false, true) <> 'bio_invalid'
     or public.save_public_profile('f_u_c_k_you', null, null, false, true, false) <> 'inappropriate'
  then raise exception 'FAIL: field-only saves skipped validation'; end if;
  -- A new name must pass; the old one is no longer grandfathered once it has been given up.
  if public.save_public_profile('f_u_c_k_you', 'x') <> 'inappropriate'
     or public.save_public_profile('adm1n', 'x') <> 'reserved'
  then raise exception 'FAIL: a refused rename was accepted'; end if;
  if (select username from public.own_public_profile()) <> 'fuck_legacy'
  then raise exception 'FAIL: a refused rename changed the profile'; end if;
  if public.save_public_profile('legacy_clean', 'x') <> 'saved'
  then raise exception 'FAIL: rename to a clean name'; end if;
  if public.save_public_profile('fuck_legacy', 'x') <> 'inappropriate'
  then raise exception 'FAIL: returning to a legacy name must be judged as a new name'; end if;
  if (select username from public.own_public_profile()) <> 'legacy_clean'
  then raise exception 'FAIL: rename state'; end if;
end $$;

-- Direct calls by another account: the policy is in the function, not in the route.
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61209000-0000-4000-8000-000000000002"}', true);
do $$ begin
  if public.save_public_profile('n1gg3r_surf', '') <> 'inappropriate'
     or public.save_public_profile('beachhero_fan', '') <> 'reserved'
     or public.save_public_profile('moderator_cr', '') <> 'reserved'
  then raise exception 'FAIL: direct call bypassed the policy'; end if;
  if exists (select 1 from public.own_public_profile() where username is not null)
  then raise exception 'FAIL: a refused name was stored'; end if;
  if public.save_public_profile('Pura_Vida_CR', '', 'Pura.Vida', true) <> 'saved'
  then raise exception 'FAIL: new profile with a handle'; end if;
  if (select instagram from public.own_public_profile()) <> 'pura.vida'
  then raise exception 'FAIL: new profile handle'; end if;
  begin
    if public.save_public_profile('pura_vida_cr', '', 'https://instagram.com/x', true) <> 'instagram_invalid'
       or public.save_public_profile('pura_vida_cr', '', repeat('a', 31), true) <> 'instagram_invalid'
       or public.save_public_profile('pura_vida_cr', '', 'x y', true) <> 'instagram_invalid'
    then raise exception 'FAIL: handle format'; end if;
  end;
  -- No handle without a username: the row constraint, not only the function.
end $$;

select set_config('request.jwt.claims', '{"role":"authenticated","sub":"61209000-0000-4000-8000-000000000003"}', true);
do $$ begin
  if (select count(*) from public.own_public_profile()) <> 1 or (select instagram from public.own_public_profile()) is not null
  then raise exception 'FAIL: a bare account reads an unexpected profile'; end if;
  if public.save_public_profile(null, 'bio only', null, false, false, true) <> 'invalid'
     or public.save_public_profile(null, null, 'someone', true, false, false) <> 'invalid'
  then raise exception 'FAIL: a field-only save on an account without a username'; end if;
end $$;
reset role;
do $$ begin
  begin
    update public.profiles set instagram_handle = 'x' where id = '61209000-0000-4000-8000-000000000003';
    raise exception 'FAIL: a handle was stored without a username';
  exception when check_violation then null;
  end;
  begin
    update public.profiles set instagram_handle = 'https://instagram.com/x', username = 'bare_user'
    where id = '61209000-0000-4000-8000-000000000003';
    raise exception 'FAIL: a malformed handle was stored';
  exception when check_violation then null;
  end;
end $$;

select 'Profile name policy and Instagram handle checks passed' as result;

rollback;
