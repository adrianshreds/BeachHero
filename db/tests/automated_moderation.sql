-- HERO-33: operator hide, moderator and operator unhide, the hide reason for the owner only, and the
-- "Recently hidden" list. Synthetic fixtures; one transaction, rolled back.
begin;

insert into auth.users (id, aud, role, email) values
  ('63300000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'automod-owner@example.test'),
  ('63300000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'automod-other@example.test'),
  ('63300000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'automod-moderator@example.test'),
  ('63300000-0000-4000-8000-000000000004', 'authenticated', 'authenticated', 'automod-leaving@example.test'),
  ('63300000-0000-4000-8000-000000000005', 'authenticated', 'authenticated', 'automod-suspended-mod@example.test');
update public.profiles set is_moderator = true
 where id in ('63300000-0000-4000-8000-000000000003', '63300000-0000-4000-8000-000000000005');

-- A photo and B clip: hide/unhide cycles. C: will expire while hidden. D: owner leaving. E: public copy
-- missing. F: being deleted. G: a draft.
insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at, caption)
select ('63300000-0000-4000-8001-00000000000' || x.k)::uuid, x.owner::uuid, 'dominical', date '2026-12-01', x.kind,
       case when x.kind = 'clip' then 'video/mp4' else 'image/jpeg' end,
       x.owner || '/63300000-0000-4000-8001-00000000000' || x.k || case when x.kind = 'clip' then '.mp4' else '.jpg' end,
       case when x.k = '7' then 'draft' else 'published' end,
       case when x.k = '7' then null else now() - (x.n || ' minutes')::interval end,
       'Synthetic <b>caption</b> ' || x.k
  from (values ('1', '63300000-0000-4000-8000-000000000001', 'photo', 7), ('2', '63300000-0000-4000-8000-000000000001', 'clip', 6),
               ('3', '63300000-0000-4000-8000-000000000001', 'photo', 5), ('4', '63300000-0000-4000-8000-000000000004', 'photo', 4),
               ('5', '63300000-0000-4000-8000-000000000001', 'photo', 3), ('6', '63300000-0000-4000-8000-000000000001', 'photo', 2),
               ('7', '63300000-0000-4000-8000-000000000001', 'photo', 1)) as x(k, owner, kind, n);
insert into storage.objects (id, bucket_id, name, owner, metadata)
select ('63300000-0000-4000-8002-00000000000' || k)::uuid, 'media', m.storage_path, m.owner_id,
       jsonb_build_object('size', 1000, 'mimetype', m.content_type, 'eTag', '"o-' || k || '"')
  from unnest(array['1', '2', '3', '4', '5', '6', '7']) k
  join public.media m on m.id = ('63300000-0000-4000-8001-00000000000' || k)::uuid;
select pg_temp.bh_ready(('63300000-0000-4000-8001-00000000000' || k)::uuid) from unnest(array['1', '2', '3', '4', '6']) k;
update public.media set deleting_at = now() where id = '63300000-0000-4000-8001-000000000006';
insert into public.reports (media_id, reporter_id, reason) values
  ('63300000-0000-4000-8001-000000000002', '63300000-0000-4000-8000-000000000002', 'not_surf');

create temporary table automod_dates on commit drop as
  select id, published_at, expires_at from public.media where id::text like '63300000-0000-4000-8001-%';
grant select on automod_dates to authenticated;

-- ---- Privileges: nobody outside the definer reaches the private steps or the operator functions.
do $$
declare
  v_role text;
  v_fn text;
begin
  foreach v_fn in array array[
    'beachhero_private.unhide_media_state(uuid)', 'beachhero_private.unhide_media_file_rows(uuid)',
    'beachhero_private.finish_unhide_media_as(uuid, text, uuid)',
    'beachhero_private.operator_published_media(integer, timestamptz, uuid)',
    'beachhero_private.operator_hide_media(uuid, text, boolean)', 'beachhero_private.operator_hidden_media_files(uuid)',
    'beachhero_private.operator_finish_hidden_media_relocation(uuid)', 'beachhero_private.operator_unhide_media_check(uuid)',
    'beachhero_private.operator_unhide_media_files(uuid)', 'beachhero_private.operator_finish_unhide_media(uuid, text)'
  ] loop
    foreach v_role in array array['public', 'anon', 'authenticated', 'service_role', 'beachhero_media_reader', 'beachhero_sweeper',
                                  'beachhero_clip_verifier', 'beachhero_legacy_backfill', 'beachhero_identity_bridge',
                                  'beachhero_profile_avatar_writer', 'bh_app', 'bh_better_auth_app', 'bh_sweep'] loop
      if v_role = 'public' then
        if exists (select 1 from pg_catalog.pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                    where p.oid = v_fn::regprocedure and a.grantee = 0 and a.privilege_type = 'EXECUTE') then
          raise exception 'FAIL: PUBLIC can execute %', v_fn;
        end if;
      elsif exists (select 1 from pg_catalog.pg_roles where rolname = v_role)
            and has_function_privilege(v_role, v_fn, 'execute') then
        raise exception 'FAIL: % can execute %', v_role, v_fn;
      end if;
    end loop;
  end loop;
  foreach v_fn in array array[
    'public.unhide_media_check(uuid)', 'public.unhide_media_files(uuid)', 'public.finish_unhide_media(uuid, text)',
    'public.recent_hidden_media(timestamptz, uuid, integer)', 'public.own_media(integer)'
  ] loop
    if has_function_privilege('anon', v_fn, 'execute') or not has_function_privilege('authenticated', v_fn, 'execute')
       or (exists (select 1 from pg_catalog.pg_roles where rolname = 'service_role') and has_function_privilege('service_role', v_fn, 'execute')
           and v_fn <> 'public.own_media(integer)') then
      raise exception 'FAIL: wrong grants on %', v_fn;
    end if;
    if exists (select 1 from pg_catalog.pg_proc p where p.oid = v_fn::regprocedure
                and (not p.prosecdef or not coalesce(p.proconfig @> array['search_path=""'], false))) then
      raise exception 'FAIL: % is not a definer with an empty search path', v_fn;
    end if;
  end loop;
  -- No new column grant: hidden_reason stays unreadable on the table.
  if has_column_privilege('anon', 'public.media', 'hidden_reason', 'select')
     or has_column_privilege('authenticated', 'public.media', 'hidden_reason', 'select') then
    raise exception 'FAIL: hidden_reason is a readable column';
  end if;
end $$;

-- ---- beachhero_operator_moderator (20261218000000): NOLOGIN, no RLS bypass, EXECUTE on the seven operator_*
-- functions and nothing else it can reach; no table, view or sequence privilege anywhere.
do $$
declare
  v_operator constant text[] := array[
    'beachhero_private.operator_finish_hidden_media_relocation(uuid)',
    'beachhero_private.operator_finish_unhide_media(uuid,text)',
    'beachhero_private.operator_hide_media(uuid,text,boolean)',
    'beachhero_private.operator_hidden_media_files(uuid)',
    'beachhero_private.operator_published_media(integer,timestamp with time zone,uuid)',
    'beachhero_private.operator_unhide_media_check(uuid)',
    'beachhero_private.operator_unhide_media_files(uuid)'];
  v_found text[];
  v_fn text;
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'beachhero_operator_moderator'
                   and not rolcanlogin and not rolbypassrls and not rolsuper and not rolcreaterole and not rolcreatedb
                   and not rolreplication) then
    raise exception 'FAIL: beachhero_operator_moderator is missing or can log in, bypass row security or administer';
  end if;
  if exists (select 1 from pg_catalog.pg_auth_members am join pg_catalog.pg_roles r on r.oid = am.member
              where r.rolname = 'beachhero_operator_moderator') then
    raise exception 'FAIL: beachhero_operator_moderator inherits another role';
  end if;
  -- Every function it can call (EXECUTE and schema USAGE), in every schema but the system and session-temporary
  -- ones: exactly the seven.
  select coalesce(array_agg(p.oid::regprocedure::text order by p.oid::regprocedure::text), '{}') into v_found
    from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
     and has_function_privilege('beachhero_operator_moderator', p.oid, 'EXECUTE')
     and has_schema_privilege('beachhero_operator_moderator', n.oid, 'USAGE');
  if not (v_found @> v_operator and v_operator @> v_found and cardinality(v_found) = 7) then
    raise exception 'FAIL: beachhero_operator_moderator can call %', v_found;
  end if;
  -- Its own grants (not PUBLIC's): exactly the seven functions, and USAGE on beachhero_private only.
  select coalesce(array_agg(p.oid::regprocedure::text order by p.oid::regprocedure::text), '{}') into v_found
    from pg_catalog.pg_proc p, aclexplode(p.proacl) a
   where a.grantee = 'beachhero_operator_moderator'::regrole;
  if not (v_found @> v_operator and v_operator @> v_found and cardinality(v_found) = 7) then
    raise exception 'FAIL: functions granted to beachhero_operator_moderator: %', v_found;
  end if;
  if (select array_agg(n.nspname::text order by n.nspname) from pg_catalog.pg_namespace n
       where has_schema_privilege('beachhero_operator_moderator', n.oid, 'USAGE,CREATE')
         and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%')
     <> array['beachhero_private', 'public']
     or has_schema_privilege('beachhero_operator_moderator', 'beachhero_private', 'CREATE')
     or has_schema_privilege('beachhero_operator_moderator', 'public', 'CREATE')
     or has_schema_privilege('beachhero_operator_moderator', 'storage', 'USAGE')
     or has_database_privilege('beachhero_operator_moderator', current_database(), 'CREATE') then
    raise exception 'FAIL: beachhero_operator_moderator schema or database privileges';
  end if;
  -- No table, view or sequence privilege in public, storage, beachhero_private (or anywhere else).
  if exists (
    select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
       and c.relkind in ('r', 'p', 'v', 'm', 'f')
       and has_table_privilege('beachhero_operator_moderator', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  ) or exists (
    select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
       -- (the case keeps the planner from asking has_sequence_privilege about a non-sequence)
       and case when c.relkind = 'S' then has_sequence_privilege('beachhero_operator_moderator', c.oid, 'USAGE,SELECT,UPDATE') else false end
  ) then
    raise exception 'FAIL: beachhero_operator_moderator holds a table or sequence privilege';
  end if;
  foreach v_fn in array array['public.media', 'public.moderation_actions', 'public.reports', 'public.profiles',
                              'storage.objects', 'beachhero_private.media_renditions'] loop
    if has_table_privilege('beachhero_operator_moderator', v_fn, 'SELECT,INSERT,UPDATE,DELETE') then
      raise exception 'FAIL: beachhero_operator_moderator reaches %', v_fn;
    end if;
  end loop;
  foreach v_fn in array array['beachhero_private.unhide_media_state(uuid)', 'beachhero_private.unhide_media_file_rows(uuid)',
                              'beachhero_private.finish_unhide_media_as(uuid, text, uuid)',
                              'public.hide_media(uuid, text)', 'public.finish_unhide_media(uuid, text)'] loop
    if has_function_privilege('beachhero_operator_moderator', v_fn, 'EXECUTE') then
      raise exception 'FAIL: beachhero_operator_moderator can execute %', v_fn;
    end if;
  end loop;
end $$;

-- Functional smoke check as the role (rolled back to the savepoint): list, hide, relocate, unhide; tables stay closed.
savepoint operator_role;
set local role beachhero_operator_moderator;
do $$
declare
  r record;
begin
  if not exists (select 1 from beachhero_private.operator_published_media(1001) where media_id = '63300000-0000-4000-8001-000000000001') then
    raise exception 'FAIL: as the role, operator_published_media misses a published item';
  end if;
  select * into r from beachhero_private.operator_hide_media('63300000-0000-4000-8001-000000000001', 'Synthetic role check');
  if r.result <> 'hidden' then raise exception 'FAIL: as the role, operator_hide_media returned %', r.result; end if;
  if (select count(*) from beachhero_private.operator_hidden_media_files('63300000-0000-4000-8001-000000000001')) < 2
     or beachhero_private.operator_finish_hidden_media_relocation('63300000-0000-4000-8001-000000000001') <> 'revoked'
     or beachhero_private.operator_unhide_media_check('63300000-0000-4000-8001-000000000001') <> 'ready'
     or (select count(*) from beachhero_private.operator_unhide_media_files('63300000-0000-4000-8001-000000000001')) < 2 then
    raise exception 'FAIL: as the role, the relocation and unhide check';
  end if;
  if beachhero_private.operator_finish_unhide_media('63300000-0000-4000-8001-000000000001', 'Synthetic role review') <> 'unhidden' then
    raise exception 'FAIL: as the role, operator_finish_unhide_media';
  end if;
  begin
    perform 1 from public.media limit 1;
    raise exception 'FAIL: as the role, public.media was readable';
  exception when insufficient_privilege then null; end;
  begin
    perform beachhero_private.finish_unhide_media_as('63300000-0000-4000-8001-000000000001', 'Synthetic', null);
    raise exception 'FAIL: as the role, finish_unhide_media_as was callable';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
rollback to savepoint operator_role;
release savepoint operator_role;
do $$
begin
  if exists (select 1 from public.moderation_actions where media_id = '63300000-0000-4000-8001-000000000001')
     or not exists (select 1 from public.media where id = '63300000-0000-4000-8001-000000000001' and status = 'published') then
    raise exception 'FAIL: the role smoke check was not rolled back';
  end if;
end $$;

-- ---- Operator hide: no person named; reports closed; refusals.
do $$
declare
  r record;
begin
  select * into r from beachhero_private.operator_hide_media('63300000-0000-4000-8001-000000000002');
  if r.result <> 'hidden' or r.hidden_reason <> 'Not surfing related.' or r.kind <> 'clip' or r.beach_id <> 'dominical' or r.hidden_at is null then
    raise exception 'FAIL: operator hide returned %', row_to_json(r);
  end if;
  if not exists (select 1 from public.media where id = '63300000-0000-4000-8001-000000000002' and status = 'hidden' and hidden_by is null
                  and quarantine_path like '%.hidden.mp4' and quarantine_object_id = '63300000-0000-4000-8002-000000000002') then
    raise exception 'FAIL: operator hide did not set the hide fields';
  end if;
  if (select count(*) from public.moderation_actions where media_id = '63300000-0000-4000-8001-000000000002'
        and action = 'hide_media' and moderator_id is null and reason = 'Not surfing related.') <> 1 then
    raise exception 'FAIL: operator hide audit row';
  end if;
  if exists (select 1 from public.reports where media_id = '63300000-0000-4000-8001-000000000002'
              and (status <> 'actioned' or resolved_by is not null or resolved_at is null)) then
    raise exception 'FAIL: operator hide did not close the report without a person';
  end if;
  select * into r from beachhero_private.operator_hide_media('63300000-0000-4000-8001-000000000002', 'Another reason');
  if r.result <> 'already_hidden' or r.hidden_reason <> 'Not surfing related.' then raise exception 'FAIL: repeat operator hide: %', r.result; end if;
  if (select count(*) from public.moderation_actions where media_id = '63300000-0000-4000-8001-000000000002') <> 1 then
    raise exception 'FAIL: a repeated hide wrote another audit row';
  end if;
  if (select result from beachhero_private.operator_hide_media('63300000-0000-4000-8001-000000000006')) <> 'deleting'
     or (select result from beachhero_private.operator_hide_media('63300000-0000-4000-8001-000000000007')) <> 'not_published'
     or (select result from beachhero_private.operator_hide_media('63300000-0000-4000-8001-0000000000ff')) <> 'not_found' then
    raise exception 'FAIL: operator hide refusals';
  end if;
  begin
    perform beachhero_private.operator_hide_media('63300000-0000-4000-8001-000000000001', 'no');
    raise exception 'FAIL: a two-character reason was accepted';
  exception when invalid_parameter_value then null; end;
  -- The operator relocation, as the CLI runs it after a hide.
  if (select string_agg(kind, ',' order by kind) from beachhero_private.operator_hidden_media_files('63300000-0000-4000-8001-000000000002'))
     <> 'original,rendition' then
    raise exception 'FAIL: operator file list';
  end if;
  if beachhero_private.operator_finish_hidden_media_relocation('63300000-0000-4000-8001-000000000002') <> 'revoked'
     or beachhero_private.operator_finish_hidden_media_relocation('63300000-0000-4000-8001-000000000002') <> 'already_revoked' then
    raise exception 'FAIL: operator relocation';
  end if;
  if not exists (select 1 from storage.objects where id = '63300000-0000-4000-8002-000000000002' and name like '%.hidden.mp4') then
    raise exception 'FAIL: relocation did not rename the original row';
  end if;
end $$;

-- ---- Owner: own_media gives the reason of hidden rows only; media_viewer_state unchanged.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"63300000-0000-4000-8000-000000000001","role":"authenticated"}', true);
do $$
begin
  if (select hidden_reason from public.own_media() where id = '63300000-0000-4000-8001-000000000002') is distinct from 'Not surfing related.' then
    raise exception 'FAIL: the owner does not see the hide reason';
  end if;
  if exists (select 1 from public.own_media() where id <> '63300000-0000-4000-8001-000000000002' and hidden_reason is not null) then
    raise exception 'FAIL: a reason on a row that is not hidden';
  end if;
  begin
    perform public.unhide_media_check('63300000-0000-4000-8001-000000000002');
    raise exception 'FAIL: the owner ran the unhide check';
  exception when insufficient_privilege then null; end;
  begin
    perform public.finish_unhide_media('63300000-0000-4000-8001-000000000002');
    raise exception 'FAIL: the owner unhid their capture';
  exception when insufficient_privilege then null; end;
end $$;

-- Another account sees neither the row nor its reason.
select set_config('request.jwt.claims', '{"sub":"63300000-0000-4000-8000-000000000002","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.own_media() where id::text like '63300000-0000-4000-8001-%') then
    raise exception 'FAIL: own_media lists another account''s captures';
  end if;
  if exists (select 1 from public.media_viewer_state('63300000-0000-4000-8001-000000000002') where hidden_reason is not null) then
    raise exception 'FAIL: another account reads the hide reason';
  end if;
  if exists (select 1 from public.media where id = '63300000-0000-4000-8001-000000000002') then
    raise exception 'FAIL: another account reads the hidden row';
  end if;
end $$;
do $$
begin
  begin perform public.recent_hidden_media(); raise exception 'FAIL: a visitor listed hidden media';
  exception when insufficient_privilege then null; end;
  begin perform * from public.unhide_media_files('63300000-0000-4000-8001-000000000002'); raise exception 'FAIL: a visitor listed unhide files';
  exception when insufficient_privilege then null; end;
end $$;

-- A suspended moderator (account deletion pending) is refused.
reset role;
insert into public.account_deletions (user_id) values ('63300000-0000-4000-8000-000000000005');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"63300000-0000-4000-8000-000000000005","role":"authenticated"}', true);
do $$
begin
  begin perform public.finish_unhide_media('63300000-0000-4000-8001-000000000002'); raise exception 'FAIL: a suspended moderator unhid';
  exception when insufficient_privilege then null; end;
  begin perform public.recent_hidden_media(); raise exception 'FAIL: a suspended moderator listed hidden media';
  exception when insufficient_privilege then null; end;
end $$;

-- Anon cannot run anything new.
reset role;
set local role anon;
do $$
begin
  begin perform public.unhide_media_check('63300000-0000-4000-8001-000000000002'); raise exception 'FAIL: anon ran the unhide check';
  exception when insufficient_privilege then null; end;
  begin perform public.own_media(); raise exception 'FAIL: anon ran own_media';
  exception when insufficient_privilege then null; end;
end $$;

-- ---- Moderator: list, check, files, unhide (relocation finished), repeat.
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"63300000-0000-4000-8000-000000000003","role":"authenticated"}', true);
do $$
declare
  r record;
begin
  select * into r from public.recent_hidden_media() where id = '63300000-0000-4000-8001-000000000002';
  if r.id is null or r.kind <> 'clip' or r.hidden_reason <> 'Not surfing related.' or r.expired or r.deleting or r.relocation_pending then
    raise exception 'FAIL: recent hidden row %', row_to_json(r);
  end if;
  begin perform public.recent_hidden_media(now(), null); raise exception 'FAIL: half a cursor was accepted';
  exception when invalid_parameter_value then null; end;
  if exists (select 1 from public.recent_hidden_media(r.hidden_at, r.id) where id = r.id) then
    raise exception 'FAIL: the cursor did not move past the row';
  end if;
  if public.unhide_media_check('63300000-0000-4000-8001-000000000002') <> 'ready'
     or public.unhide_media_check('63300000-0000-4000-8001-000000000001') <> 'already_visible'
     or public.unhide_media_check('63300000-0000-4000-8001-000000000006') <> 'deleting'
     or public.unhide_media_check('63300000-0000-4000-8001-000000000007') <> 'unavailable'
     or public.unhide_media_check('63300000-0000-4000-8001-0000000000ff') <> 'unavailable' then
    raise exception 'FAIL: unhide check states';
  end if;
  if (select string_agg(kind, ',' order by kind) from public.unhide_media_files('63300000-0000-4000-8001-000000000002'))
       is distinct from 'original,rendition'
     or not exists (select 1 from public.unhide_media_files('63300000-0000-4000-8001-000000000002')
                     where kind = 'original' and object_id = '63300000-0000-4000-8002-000000000002') then
    raise exception 'FAIL: unhide file list';
  end if;
  if public.finish_unhide_media('63300000-0000-4000-8001-000000000002') <> 'unhidden' then
    raise exception 'FAIL: unhide';
  end if;
  if public.finish_unhide_media('63300000-0000-4000-8001-000000000002') <> 'already_visible' then
    raise exception 'FAIL: repeated unhide';
  end if;
  begin perform public.finish_unhide_media('63300000-0000-4000-8001-000000000001', 'x'); raise exception 'FAIL: short unhide reason';
  exception when invalid_parameter_value then null; end;
end $$;
reset role;
do $$
begin
  if not exists (
    select 1 from public.media m join automod_dates d using (id)
     where m.id = '63300000-0000-4000-8001-000000000002' and m.status = 'published'
       and m.storage_path = '63300000-0000-4000-8000-000000000001/63300000-0000-4000-8001-000000000002.mp4'
       and m.quarantine_path is null and m.quarantine_object_id is null and m.hidden_at is null and m.hidden_by is null
       and m.hidden_reason is null and m.published_at = d.published_at and m.expires_at = d.expires_at) then
    raise exception 'FAIL: unhide did not restore the row exactly (dates unchanged)';
  end if;
  if not exists (select 1 from storage.objects where id = '63300000-0000-4000-8002-000000000002'
                  and name = '63300000-0000-4000-8000-000000000001/63300000-0000-4000-8001-000000000002.mp4') then
    raise exception 'FAIL: the original''s registry row was not renamed back';
  end if;
  if not exists (select 1 from public.published_media_rendition('63300000-0000-4000-8001-000000000002')) then
    raise exception 'FAIL: the public copy is not delivered after an unhide';
  end if;
  if (select count(*) from public.moderation_actions where media_id = '63300000-0000-4000-8001-000000000002' and action = 'unhide_media'
        and moderator_id = '63300000-0000-4000-8000-000000000003' and reason = 'Reviewed: false flag.') <> 1
     or (select count(*) from public.moderation_actions where media_id = '63300000-0000-4000-8001-000000000002') <> 2 then
    raise exception 'FAIL: unhide audit rows';
  end if;
  if exists (select 1 from public.reports where media_id = '63300000-0000-4000-8001-000000000002' and status = 'open') then
    raise exception 'FAIL: the unhide reopened a report';
  end if;

  -- A human unhide sticks: no longer listed for review, the operator hide refuses, the override works.
  if exists (select 1 from beachhero_private.operator_published_media(1000) where media_id = '63300000-0000-4000-8001-000000000002') then
    raise exception 'FAIL: an unhidden capture is listed for review';
  end if;
  if (select result from beachhero_private.operator_hide_media('63300000-0000-4000-8001-000000000002')) <> 'previously_unhidden' then
    raise exception 'FAIL: operator hide of a human-unhidden capture';
  end if;
  if (select result from beachhero_private.operator_hide_media('63300000-0000-4000-8001-000000000002', null, true)) <> 'hidden' then
    raise exception 'FAIL: override';
  end if;
  -- Unhide also works when the hide never finished relocating (storage_path still the live name).
  if beachhero_private.operator_unhide_media_check('63300000-0000-4000-8001-000000000002') <> 'ready'
     or beachhero_private.operator_finish_unhide_media('63300000-0000-4000-8001-000000000002', 'Operator check') <> 'unhidden' then
    raise exception 'FAIL: unhide of an unrelocated hide';
  end if;
  if not exists (select 1 from public.moderation_actions where media_id = '63300000-0000-4000-8001-000000000002'
                  and action = 'unhide_media' and moderator_id is null and reason = 'Operator check') then
    raise exception 'FAIL: operator unhide audit row';
  end if;
  if beachhero_private.operator_unhide_media_check('63300000-0000-4000-8001-0000000000ff') <> 'not_found' then
    raise exception 'FAIL: operator check of an unknown id';
  end if;
end $$;

-- ---- The review list: oldest first, keyset paging, previews, exclusions.
do $$
declare
  v_ids text;
  r record;
begin
  select string_agg(right(media_id::text, 1), '' order by published_at, media_id) into v_ids
    from beachhero_private.operator_published_media(1000) where media_id::text like '63300000-0000-4000-8001-%';
  -- 2: unhidden by a person. 4: fine until its owner leaves (below). 5: no public copy yet (listed, no preview).
  -- 6: deleting. 7: draft.
  if v_ids <> '1345' then raise exception 'FAIL: review list %', v_ids; end if;
  select * into r from beachhero_private.operator_published_media(1000) where media_id = '63300000-0000-4000-8001-000000000005';
  if r.preview_object_id is not null or r.preview_content_type is not null then raise exception 'FAIL: a preview without a public copy'; end if;
  select * into r from beachhero_private.operator_published_media(1000) where media_id = '63300000-0000-4000-8001-000000000001';
  if r.preview_object_id is null or r.preview_content_type <> 'image/webp' or r.caption <> 'Synthetic <b>caption</b> 1' then
    raise exception 'FAIL: review row %', row_to_json(r);
  end if;
  if exists (select 1 from beachhero_private.operator_published_media(1000, r.published_at, r.media_id) where media_id = r.media_id) then
    raise exception 'FAIL: the review cursor did not move';
  end if;
  begin perform beachhero_private.operator_published_media(10, now(), null); raise exception 'FAIL: half a review cursor';
  exception when invalid_parameter_value then null; end;
end $$;

-- ---- Refusals: expired, deleting, owner not active, files missing. Each stays hidden.
do $$
begin
  perform beachhero_private.operator_hide_media(('63300000-0000-4000-8001-00000000000' || k)::uuid) from unnest(array['1', '3', '4', '5']) k;
  -- C expires while hidden (the superuser session may move the date).
  update public.media set published_at = now() - interval '40 days', expires_at = now() - interval '1 minute'
   where id = '63300000-0000-4000-8001-000000000003';
  if beachhero_private.operator_unhide_media_check('63300000-0000-4000-8001-000000000003') <> 'expired'
     or beachhero_private.operator_finish_unhide_media('63300000-0000-4000-8001-000000000003', null) <> 'expired' then
    raise exception 'FAIL: expired unhide';
  end if;
  if (select result from beachhero_private.operator_hide_media('63300000-0000-4000-8001-000000000003')) <> 'already_hidden' then
    raise exception 'FAIL: hide of an expired hidden capture';
  end if;
  insert into public.account_deletions (user_id) values ('63300000-0000-4000-8000-000000000004');
  if beachhero_private.operator_unhide_media_check('63300000-0000-4000-8001-000000000004') <> 'unavailable'
     or beachhero_private.operator_finish_unhide_media('63300000-0000-4000-8001-000000000004', null) <> 'unavailable' then
    raise exception 'FAIL: unhide for a leaving owner';
  end if;
  if exists (select 1 from beachhero_private.operator_published_media(1000) where media_id = '63300000-0000-4000-8001-000000000004') then
    raise exception 'FAIL: a leaving owner''s capture is listed for review';
  end if;
  if beachhero_private.operator_finish_unhide_media('63300000-0000-4000-8001-000000000005', null) <> 'files_missing' then
    raise exception 'FAIL: unhide without a public copy';
  end if;
  -- A: the original's registry row is gone.
  delete from storage.objects where id = '63300000-0000-4000-8002-000000000001';
  if beachhero_private.operator_finish_unhide_media('63300000-0000-4000-8001-000000000001', null) <> 'files_missing' then
    raise exception 'FAIL: unhide without the original';
  end if;
  update public.media set deleting_at = now() where id = '63300000-0000-4000-8001-000000000005';
  if beachhero_private.operator_finish_unhide_media('63300000-0000-4000-8001-000000000005', null) <> 'deleting' then
    raise exception 'FAIL: unhide while deleting';
  end if;
  if exists (select 1 from public.media where id in ('63300000-0000-4000-8001-000000000001', '63300000-0000-4000-8001-000000000003',
               '63300000-0000-4000-8001-000000000004', '63300000-0000-4000-8001-000000000005') and status <> 'hidden') then
    raise exception 'FAIL: a refused unhide changed the status';
  end if;
  if exists (select 1 from public.moderation_actions where action = 'unhide_media'
              and media_id in ('63300000-0000-4000-8001-000000000001', '63300000-0000-4000-8001-000000000003',
                               '63300000-0000-4000-8001-000000000004', '63300000-0000-4000-8001-000000000005')) then
    raise exception 'FAIL: a refused unhide wrote an audit row';
  end if;
end $$;

-- The moderator list flags expired and deleting rows, and the owner still sees the reason.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"63300000-0000-4000-8000-000000000003","role":"authenticated"}', true);
do $$
begin
  if not exists (select 1 from public.recent_hidden_media() where id = '63300000-0000-4000-8001-000000000003' and expired and not deleting)
     or not exists (select 1 from public.recent_hidden_media() where id = '63300000-0000-4000-8001-000000000005' and deleting)
     or not exists (select 1 from public.recent_hidden_media() where id = '63300000-0000-4000-8001-000000000001' and relocation_pending) then
    raise exception 'FAIL: recent hidden flags';
  end if;
  if public.unhide_media_check('63300000-0000-4000-8001-000000000003') <> 'expired'
     or public.finish_unhide_media('63300000-0000-4000-8001-000000000005') <> 'deleting' then
    raise exception 'FAIL: moderator refusals';
  end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"63300000-0000-4000-8000-000000000001","role":"authenticated"}', true);
do $$
begin
  if (select count(*) from public.own_media() where hidden_reason = 'Not surfing related.') <> 3 then
    raise exception 'FAIL: the owner''s hidden rows (expired and deleting included) lack the reason';
  end if;
end $$;
reset role;

-- The audit check accepts exactly the three actions.
do $$
begin
  insert into public.moderation_actions (media_id, media_owner_id, action) values
    ('63300000-0000-4000-8001-000000000001', '63300000-0000-4000-8000-000000000001', 'publish_media');
  raise exception 'FAIL: an unknown audit action was accepted';
exception when check_violation then null;
end $$;

select 'automated_moderation: all checks passed' as result;
rollback;
