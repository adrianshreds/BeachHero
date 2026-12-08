-- HERO-16 release fixes (20261212120000), from the independent review of 269a97b. Synthetic fixtures; one
-- transaction, rolled back. The clock is "faked" by moving rows back in time as the table owner.
--
-- Actors: A owner (profile tide_counter), B another photographer, V1 and V2 voters.
-- 1. An owner deletion is never counted again or archived when expiry overlaps it (the review's repro, plus
--    an owner request during a pending expiry claim, interrupted cleanup and retries, a mark made before
--    the migration, and ordinary expiry archiving exactly once).
-- 2. A day with 21 playable clips: every one is reachable over bounded pages, and only the genuinely
--    unplayable clip is reported as unavailable.
-- 3. A rename and reclaim between reads: identity, pins and ownership come from one snapshot.
\ir ready_fixture.sql
begin;

insert into public.beaches (id, name) values ('release-test', 'Release test beach');
insert into auth.users (id, aud, role, email)
select id::uuid, 'authenticated', 'authenticated', 'release-' || right(id, 1) || '@example.test'
from unnest(array['68000000-0000-4000-8000-000000000001', '68000000-0000-4000-8000-000000000002',
  '68000000-0000-4000-8000-000000000003', '68000000-0000-4000-8000-000000000004']) as users(id);

-- Privilege boundary: the cause table is private, and the new public_profile keeps its grants.
do $$ begin
  if has_table_privilege('anon', 'beachhero_private.media_deletion_causes', 'SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated', 'beachhero_private.media_deletion_causes', 'SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('beachhero_media_reader', 'beachhero_private.media_deletion_causes', 'SELECT')
    or has_table_privilege('beachhero_sweeper', 'beachhero_private.media_deletion_causes', 'SELECT,INSERT,UPDATE,DELETE')
    or not has_function_privilege('anon', 'public.public_profile(text,date,timestamptz,uuid,uuid,date,timestamptz,uuid)', 'EXECUTE')
    or not has_function_privilege('authenticated', 'public.public_profile(text,date,timestamptz,uuid,uuid,date,timestamptz,uuid)', 'EXECUTE')
    or has_function_privilege('anon', 'public.begin_media_deletion(uuid)', 'EXECUTE')
    or not has_function_privilege('authenticated', 'public.begin_media_deletion(uuid)', 'EXECUTE')
    or has_function_privilege('authenticated', 'beachhero_private.expire_media_begin(uuid)', 'EXECUTE')
    or not has_function_privilege('beachhero_sweeper', 'beachhero_private.expire_media_begin(uuid)', 'EXECUTE')
    or (select count(*) from pg_proc where oid::regprocedure::text like 'public_profile(%') <> 1
  then raise exception 'FAIL: release-fix privilege boundary'; end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"68000000-0000-4000-8000-000000000001"}', true);
do $$ begin
  if public.save_public_profile('tide_counter', 'Bio belongs to A') <> 'saved' then raise exception 'FAIL: fixture A'; end if;
end $$;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"68000000-0000-4000-8000-000000000002"}', true);
do $$ begin
  if public.save_public_profile('secondary_tide', 'Bio belongs to B') <> 'saved' then raise exception 'FAIL: fixture B'; end if;
end $$;
reset role;

-- A's media: E1..E4 photos for the deletion cases, L1 a live photo, PA a clip A pins. B's: PB a clip B pins.
insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at, caption)
select id::uuid, owner::uuid, 'release-test', date '2026-11-20', kind,
  case when kind = 'clip' then 'video/mp4' else 'image/jpeg' end,
  owner || '/' || id || case when kind = 'clip' then '.mp4' else '.jpg' end,
  'published', now() - interval '2 days', 'Release ' || right(id, 2)
from (values
  ('68000000-0000-4000-8001-0000000000e1', '68000000-0000-4000-8000-000000000001', 'photo'),
  ('68000000-0000-4000-8001-0000000000e2', '68000000-0000-4000-8000-000000000001', 'photo'),
  ('68000000-0000-4000-8001-0000000000e3', '68000000-0000-4000-8000-000000000001', 'photo'),
  ('68000000-0000-4000-8001-0000000000e4', '68000000-0000-4000-8000-000000000001', 'photo'),
  ('68000000-0000-4000-8001-0000000000c1', '68000000-0000-4000-8000-000000000001', 'photo'),
  ('68000000-0000-4000-8001-0000000000a1', '68000000-0000-4000-8000-000000000001', 'clip'),
  ('68000000-0000-4000-8001-0000000000b1', '68000000-0000-4000-8000-000000000002', 'clip')
) as fixtures(id, owner, kind);
insert into storage.objects (bucket_id, name, owner, metadata)
select 'media', m.storage_path, m.owner_id, jsonb_build_object('size', 100, 'mimetype', m.content_type, 'eTag', '"x"')
from public.media m where m.id::text like '68000000-0000-4000-8001-%';
select pg_temp.bh_ready(id) from public.media where id::text like '68000000-0000-4000-8001-%';
insert into beachhero_private.shaka_reactions (account_id, media_id) values
  ('68000000-0000-4000-8000-000000000003', '68000000-0000-4000-8001-0000000000e1'),
  ('68000000-0000-4000-8000-000000000004', '68000000-0000-4000-8001-0000000000e1'),
  ('68000000-0000-4000-8000-000000000003', '68000000-0000-4000-8001-0000000000e2'),
  ('68000000-0000-4000-8000-000000000004', '68000000-0000-4000-8001-0000000000e3'),
  ('68000000-0000-4000-8000-000000000003', '68000000-0000-4000-8001-0000000000e4'),
  ('68000000-0000-4000-8000-000000000004', '68000000-0000-4000-8001-0000000000c1');

create function public.bh_release_lifetime() returns bigint language sql security definer as $$
  select lifetime_shakas from public.public_profile('tide_counter');
$$;
create function public.bh_release_archive() returns bigint language sql security definer as $$
  select coalesce((select shakas from beachhero_private.profile_shaka_archive
                    where account_id = '68000000-0000-4000-8000-000000000001'), 0);
$$;
create function public.bh_release_cause(p_id uuid) returns text language sql security definer as $$
  select cause from beachhero_private.media_deletion_causes where media_id = p_id;
$$;
-- Due: published 31 days ago, date passed a minute ago.
create function public.bh_release_due(p_id uuid) returns void language sql security definer as $$
  update public.media set published_at = now() - interval '31 days', expires_at = now() - interval '1 minute'
   where id = p_id;
$$;
create function public.bh_release_remove_files(p_id uuid, p_max integer default null) returns integer language plpgsql as $$
declare v_file record; v_count integer := 0;
begin
  for v_file in select * from beachhero_private.expire_media_files(p_id) loop
    exit when p_max is not null and v_count >= p_max;
    perform beachhero_private.expire_media_file_removed(p_id, v_file.object_id);
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;
grant execute on function public.bh_release_lifetime() to anon, authenticated, beachhero_sweeper;
grant execute on function public.bh_release_remove_files(uuid, integer) to beachhero_sweeper;

-- ---- 1. deletion causes
do $$ begin
  -- E1 2 + E2 1 + E3 1 + E4 1 + L1 1.
  if public.bh_release_lifetime() <> 6 then raise exception 'FAIL: start %, expected 6', public.bh_release_lifetime(); end if;
end $$;

-- 1a. The review's repro: the owner starts deleting E1 (2 Shakas), cleanup stays pending, expiry passes.
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"68000000-0000-4000-8000-000000000001"}', true);
do $$ begin
  perform public.begin_media_deletion('68000000-0000-4000-8001-0000000000e1');
  if public.bh_release_lifetime() <> 4 then raise exception 'FAIL: owner deletion kept its Shakas'; end if;
end $$;
reset role;
do $$ begin
  if public.bh_release_cause('68000000-0000-4000-8001-0000000000e1') is distinct from 'owner' then
    raise exception 'FAIL: owner cause not recorded';
  end if;
end $$;
select public.bh_release_due('68000000-0000-4000-8001-0000000000e1');
update public.media set deleting_at = now() - interval '1 hour' where id = '68000000-0000-4000-8001-0000000000e1';
set local role anon;
do $$ begin
  if public.bh_release_lifetime() <> 4 then
    raise exception 'FAIL: owner-deleted capture re-entered the total once due (%)', public.bh_release_lifetime();
  end if;
end $$;
reset role;
set local role beachhero_sweeper;
do $$ begin
  -- The job finds it due, cannot re-claim it, and its retry is harmless.
  if beachhero_private.expire_media_begin('68000000-0000-4000-8001-0000000000e1') <> 'marked'
     or beachhero_private.expire_media_begin('68000000-0000-4000-8001-0000000000e1') <> 'marked' then
    raise exception 'FAIL: expiry did not take the pending owner deletion';
  end if;
  if public.bh_release_lifetime() <> 4 then raise exception 'FAIL: the expiry claim restored the owner deletion'; end if;
  perform public.bh_release_remove_files('68000000-0000-4000-8001-0000000000e1');
  if beachhero_private.expire_media_finish('68000000-0000-4000-8001-0000000000e1') <> 'expired'
     or beachhero_private.expire_media_finish('68000000-0000-4000-8001-0000000000e1') <> 'gone' then
    raise exception 'FAIL: expiry steps for E1';
  end if;
end $$;
reset role;
do $$ begin
  if public.bh_release_cause('68000000-0000-4000-8001-0000000000e1') is not null then raise exception 'FAIL: cause outlived its row'; end if;
  if public.bh_release_archive() <> 0 or public.bh_release_lifetime() <> 4 then
    raise exception 'FAIL: owner-deleted Shakas archived (archive %, total %)', public.bh_release_archive(), public.bh_release_lifetime();
  end if;
end $$;

-- 1b. Expiry claims E2 first; the owner then asks to delete it while cleanup is pending: the owner wins.
select public.bh_release_due('68000000-0000-4000-8001-0000000000e2');
set local role beachhero_sweeper;
do $$ begin
  if beachhero_private.expire_media_begin('68000000-0000-4000-8001-0000000000e2') <> 'marked' then raise exception 'FAIL: E2 mark'; end if;
  if public.bh_release_lifetime() <> 4 then raise exception 'FAIL: an expiry claim left the total'; end if;
end $$;
reset role;
do $$ begin
  if public.bh_release_cause('68000000-0000-4000-8001-0000000000e2') is distinct from 'expiry' then raise exception 'FAIL: expiry cause'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"68000000-0000-4000-8000-000000000001"}', true);
do $$ begin
  perform public.begin_media_deletion('68000000-0000-4000-8001-0000000000e2');
  perform public.begin_media_deletion('68000000-0000-4000-8001-0000000000e2');
  if public.bh_release_lifetime() <> 3 then raise exception 'FAIL: owner request during expiry kept its Shakas'; end if;
end $$;
reset role;
set local role beachhero_sweeper;
do $$ begin
  if beachhero_private.expire_media_begin('68000000-0000-4000-8001-0000000000e2') <> 'marked' then raise exception 'FAIL: E2 retry'; end if;
  perform public.bh_release_remove_files('68000000-0000-4000-8001-0000000000e2');
  if beachhero_private.expire_media_finish('68000000-0000-4000-8001-0000000000e2') <> 'expired' then raise exception 'FAIL: E2 finish'; end if;
end $$;
reset role;
do $$ begin
  if public.bh_release_archive() <> 0 or public.bh_release_lifetime() <> 3 then
    raise exception 'FAIL: owner request over a pending expiry was archived';
  end if;
end $$;

-- 1c. Ordinary expiry of E3, interrupted after one file and retried, archives its Shaka exactly once.
select public.bh_release_due('68000000-0000-4000-8001-0000000000e3');
set local role beachhero_sweeper;
do $$
declare v_failed boolean := false;
begin
  if beachhero_private.expire_media_begin('68000000-0000-4000-8001-0000000000e3') <> 'marked' then raise exception 'FAIL: E3 mark'; end if;
  perform public.bh_release_remove_files('68000000-0000-4000-8001-0000000000e3', 1);
  begin
    perform beachhero_private.expire_media_finish('68000000-0000-4000-8001-0000000000e3');
  exception when sqlstate '55000' then v_failed := true;
  end;
  if not v_failed then raise exception 'FAIL: E3 finished with a file left'; end if;
  if public.bh_release_lifetime() <> 3 then raise exception 'FAIL: interrupted expiry changed the total'; end if;
  if beachhero_private.expire_media_begin('68000000-0000-4000-8001-0000000000e3') <> 'marked' then raise exception 'FAIL: E3 retry'; end if;
  perform public.bh_release_remove_files('68000000-0000-4000-8001-0000000000e3');
  if beachhero_private.expire_media_finish('68000000-0000-4000-8001-0000000000e3') <> 'expired'
     or beachhero_private.expire_media_finish('68000000-0000-4000-8001-0000000000e3') <> 'gone' then
    raise exception 'FAIL: E3 finish';
  end if;
end $$;
reset role;
do $$ begin
  if public.bh_release_archive() <> 1 or public.bh_release_lifetime() <> 3 then
    raise exception 'FAIL: ordinary expiry archive %, total %', public.bh_release_archive(), public.bh_release_lifetime();
  end if;
end $$;

-- 1d. A mark made before this migration has no cause (an owner deletion in flight at upgrade): left out.
select public.bh_release_due('68000000-0000-4000-8001-0000000000e4');
update public.media set deleting_at = now() - interval '2 hours' where id = '68000000-0000-4000-8001-0000000000e4';
set local role beachhero_sweeper;
do $$ begin
  if public.bh_release_lifetime() <> 2 then raise exception 'FAIL: an unexplained deletion counted'; end if;
  if beachhero_private.expire_media_begin('68000000-0000-4000-8001-0000000000e4') <> 'marked' then raise exception 'FAIL: E4 mark'; end if;
  perform public.bh_release_remove_files('68000000-0000-4000-8001-0000000000e4');
  if beachhero_private.expire_media_finish('68000000-0000-4000-8001-0000000000e4') <> 'expired' then raise exception 'FAIL: E4 finish'; end if;
end $$;
reset role;
do $$ begin
  -- L1 live + E3 archived.
  if public.bh_release_archive() <> 1 or public.bh_release_lifetime() <> 2 then
    raise exception 'FAIL: pre-migration deletion archived (archive %, total %)', public.bh_release_archive(), public.bh_release_lifetime();
  end if;
end $$;

-- ---- 2. 21 playable clips and one damaged clip on one Costa Rica day
create function public.bh_release_midnight() returns timestamptz language sql stable as $$
  select (((now() at time zone 'America/Costa_Rica')::date)::timestamp at time zone 'America/Costa_Rica');
$$;
insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at, caption)
select ('68000000-0000-4000-8003-' || lpad(i::text, 12, '0'))::uuid, '68000000-0000-4000-8000-000000000001',
  'release-test', date '2026-11-20', 'clip', 'video/mp4',
  '68000000-0000-4000-8000-000000000001/68000000-0000-4000-8003-' || lpad(i::text, 12, '0') || '.mp4', 'published',
  public.bh_release_midnight() + i * interval '1 second', 'Playable ' || i
from generate_series(1, 22) i;
insert into storage.objects (bucket_id, name, owner, metadata)
select 'media', m.storage_path, m.owner_id, jsonb_build_object('size', 100, 'mimetype', m.content_type, 'eTag', '"x"')
from public.media m where m.id::text like '68000000-0000-4000-8003-%';
select pg_temp.bh_ready(id) from public.media where id::text like '68000000-0000-4000-8003-%';
-- Clip 22 (the newest) loses its public copy's file: counted, not playable.
delete from storage.objects o using beachhero_private.media_renditions r
  where r.media_id = '68000000-0000-4000-8003-000000000022' and o.id = r.object_id;
create function public.bh_release_today(p_before_time timestamptz default null, p_before_id uuid default null,
  p_day date default null) returns jsonb language sql as $$
  select d from public.public_profile('tide_counter',
      p_activity_day => coalesce(p_day, (now() at time zone 'America/Costa_Rica')::date),
      p_activity_before_time => p_before_time, p_activity_before_id => p_before_id) p,
    jsonb_array_elements(p.activity) d
  where d->>'day' = ((now() at time zone 'America/Costa_Rica')::date)::text;
$$;
grant execute on function public.bh_release_today(timestamptz, uuid, date) to anon;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
declare
  v_first jsonb := public.bh_release_today();
  v_second jsonb;
  v_last jsonb;
  v_ids text[];
begin
  if (v_first->>'clips')::int <> 22 or (v_first->>'playable')::int <> 21
     or jsonb_array_length(v_first->'available') <> 20 or not (v_first->>'more')::boolean or (v_first->>'after')::boolean then
    raise exception 'FAIL: first page %', v_first - 'available';
  end if;
  if v_first->'available'->0->>'id' <> '68000000-0000-4000-8003-000000000021' then
    raise exception 'FAIL: first page is not newest first';
  end if;
  v_last := v_first->'available'->19;
  v_second := public.bh_release_today((v_last->>'published_at')::timestamptz, (v_last->>'id')::uuid);
  if (v_second->>'clips')::int <> 22 or (v_second->>'playable')::int <> 21
     or jsonb_array_length(v_second->'available') <> 1 or (v_second->>'more')::boolean or not (v_second->>'after')::boolean
     or v_second->'available'->0->>'id' <> '68000000-0000-4000-8003-000000000001' then
    raise exception 'FAIL: second page %', v_second;
  end if;
  select array_agg(e->>'id' order by e->>'id') into v_ids
    from (select jsonb_array_elements(v_first->'available') e
          union all select jsonb_array_elements(v_second->'available')) pages;
  if v_ids <> (select array_agg(('68000000-0000-4000-8003-' || lpad(i::text, 12, '0')) order by 1)
                 from generate_series(1, 21) i) then
    raise exception 'FAIL: the pages do not reach every playable clip exactly once (%)', v_ids;
  end if;
  -- A cursor for another day, or half a cursor, leaves this day on its first page.
  if jsonb_array_length(public.bh_release_today((v_last->>'published_at')::timestamptz, (v_last->>'id')::uuid,
                                                (now() at time zone 'America/Costa_Rica')::date - 1)->'available') <> 20
     or jsonb_array_length(public.bh_release_today((v_last->>'published_at')::timestamptz)->'available') <> 20 then
    raise exception 'FAIL: a foreign or partial cursor paged the day';
  end if;
end $$;
reset role;

-- ---- 3. one snapshot: the review's rename-and-reclaim interleaving
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"68000000-0000-4000-8000-000000000001"}', true);
do $$ begin
  if public.set_clip_pin('68000000-0000-4000-8001-0000000000a1', true) <> 'pinned' then raise exception 'FAIL: pin A'; end if;
end $$;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"68000000-0000-4000-8000-000000000002"}', true);
do $$ begin
  if public.set_clip_pin('68000000-0000-4000-8001-0000000000b1', true) <> 'pinned' then raise exception 'FAIL: pin B'; end if;
end $$;
reset role;
set local role authenticated;
-- Statement 1, as B: the page reads A's profile in one call and holds the answer.
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"68000000-0000-4000-8000-000000000002"}', true);
select set_config('bh.release_snapshot', (select row_to_json(p)::text from public.public_profile('tide_counter') p), true);
-- Interleaved legitimate updates: A renames, B claims the freed handle.
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"68000000-0000-4000-8000-000000000001"}', true);
do $$ begin
  if public.save_public_profile('renamed_tide', 'Bio belongs to A') <> 'saved' then raise exception 'FAIL: rename A'; end if;
end $$;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"68000000-0000-4000-8000-000000000002"}', true);
do $$
declare v jsonb; r record;
begin
  if public.save_public_profile('tide_counter', 'Bio belongs to B') <> 'saved' then raise exception 'FAIL: reclaim by B'; end if;
  -- The snapshot B already holds is entirely A's: bio, pins, no owner controls.
  v := current_setting('bh.release_snapshot')::jsonb;
  if v->>'bio' <> 'Bio belongs to A' or (v->>'viewer_owns')::boolean or v->'owner_pins' <> 'null'::jsonb
     or v->'pins' <> jsonb_build_array(jsonb_build_object('id', '68000000-0000-4000-8001-0000000000a1',
          'beach', 'Release test beach', 'caption', 'Release a1', 'captured_on', '2026-11-20')) then
    raise exception 'FAIL: B''s snapshot of A mixed identities %', v;
  end if;
  -- A fresh read of the reclaimed name is entirely B's, with B's own controls.
  select * into r from public.public_profile('tide_counter');
  if r.bio <> 'Bio belongs to B' or not r.viewer_owns
     or r.pins->0->>'id' <> '68000000-0000-4000-8001-0000000000b1' or jsonb_array_length(r.pins) <> 1
     or r.owner_pins <> '["68000000-0000-4000-8001-0000000000b1"]'::jsonb then
    raise exception 'FAIL: reclaimed name %', row_to_json(r);
  end if;
  select * into r from public.public_profile('renamed_tide');
  if r.bio <> 'Bio belongs to A' or r.viewer_owns or r.owner_pins is not null
     or r.pins->0->>'id' <> '68000000-0000-4000-8001-0000000000a1' then
    raise exception 'FAIL: renamed profile %', row_to_json(r);
  end if;
end $$;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"68000000-0000-4000-8000-000000000001"}', true);
do $$ declare v record; begin
  select * into v from public.public_profile('renamed_tide');
  if not v.viewer_owns or v.owner_pins <> '["68000000-0000-4000-8001-0000000000a1"]'::jsonb then
    raise exception 'FAIL: owner view %', row_to_json(v);
  end if;
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ declare v record; begin
  select * into v from public.public_profile('renamed_tide');
  if v.viewer_owns or v.owner_pins is not null or jsonb_array_length(v.pins) <> 1 then
    raise exception 'FAIL: guest view %', row_to_json(v);
  end if;
  -- The previous release's call (five named arguments) and its pin reader still work.
  if (select username from public.public_profile(p_username => 'renamed_tide', p_before_date => null,
        p_before_time => null, p_before_id => null, p_credit_capture => null)) <> 'renamed_tide'
     or (select count(*) from public.profile_pins('renamed_tide')) <> 1 then
    raise exception 'FAIL: previous-release calls';
  end if;
end $$;
reset role;

select 'HERO-16 release fixes: all checks passed' as result;
rollback;
