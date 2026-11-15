-- HERO-45 source fixture. NOT RUN by the authoring lane. Parent: disposable
-- migrated DB, postgres connection, ON_ERROR_STOP; the whole file rolls back.
-- Coexists with reports left by earlier suites (e.g. rls_moderation_reports.sql):
-- it walks every page, checks every group against count(*) ground truth, and
-- makes fixture-specific assertions only on its own 4504-prefixed rows.
begin;
-- pgTAP prerequisite: transactional, so it is rolled back with the fixture.
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
set local statement_timeout = '60s';
set local lock_timeout = '3s';
select no_plan();
do $$ begin
  if exists(select 1 from public.moderation_reports
            where id::text like '4504%' or target_id::text like '4504%')
    or exists(select 1 from auth.users where id in (
      '45040000-0000-4000-8000-000000000001','45040000-0000-4000-8000-000000000002'))
    or exists(select 1 from public.profiles where id in (
      '45040000-0000-4000-8000-000000000001','45040000-0000-4000-8000-000000000002'))
  then raise exception 'group pagination fixture identities or 4504 report rows already exist'; end if;
end $$;
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
values
 ('45040000-0000-4000-8000-000000000001','authenticated','authenticated','group-mod-4504@example.test','{}','{}',now(),now()),
 ('45040000-0000-4000-8000-000000000002','authenticated','authenticated','group-user-4504@example.test','{}','{}',now(),now());
insert into public.user_roles(user_id,role) values('45040000-0000-4000-8000-000000000001','moderator');
-- Target 1: 10001 reports, two reasons; one statement => identical created_at ties.
insert into public.moderation_reports(id,reporter_id,target_table,target_id,reason,details,status)
select ('45041000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
 '45040000-0000-4000-8000-000000000002','media_assets','45042000-0000-4000-8000-000000000001',
 case when n=1 then 'privacy' else 'spam' end, 'synthetic detail '||n,
 (case n%4 when 0 then 'open' when 1 then 'in_review' when 2 then 'resolved' else 'dismissed' end)::public.report_status
from generate_series(1,10001) n;
-- Target 2: 12 distinct reasons; first is 300 chars (cut to 200), last two hidden.
insert into public.moderation_reports(id,target_table,target_id,reason)
select ('45043000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
 'media_assets','45042000-0000-4000-8000-000000000002',
 case when n=1 then 'long-'||repeat('q',295) else 'r'||lpad(n::text,2,'0') end
from generate_series(1,12) n;
-- Targets 3..25: one report each.
insert into public.moderation_reports(id,target_table,target_id,reason)
select ('45044000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
 'media_assets',('45042000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'other'
from generate_series(3,25) n;
-- Arbitrary stored target_table values (any reporter may insert them) with the
-- same target UUID: each is its own group. Long values are ~5 KB of
-- incompressible text sharing a 200-char prefix (too large for a raw btree key).
create temp table hostile_targets(n int primary key, t text not null) on commit drop;
insert into hostile_targets values
 (1,'profiles'),(2,'!'),(3,'médias 🌊'),(4,''),(5,E'a"b\\c\n<script>'),
 (6,(select string_agg(md5(i::text),'') from generate_series(1,160) i)),
 (7,(select string_agg(md5(i::text),'') from generate_series(1,160) i)||'!');
insert into public.moderation_reports(id,target_table,target_id,reason,status)
select ('45045000-0000-4000-8000-'||lpad((h.n*10+k)::text,12,'0'))::uuid, h.t,
 '45042000-0000-4000-8000-000000000001','hostile '||(k%2),
 (case when k=1 then 'open' else 'resolved' end)::public.report_status
from hostile_targets h cross join generate_series(1,3) k;

create temp table group_pages(page int not null, pos int not null, g jsonb not null) on commit drop;
grant select, insert on group_pages to authenticated;
create temp view group_truth as
  select r.target_table, r.target_id,
    count(*)::bigint as report_count,
    count(*) filter (where r.status in ('open','in_review'))::bigint as active_count,
    count(distinct r.reason)::bigint as distinct_reason_count,
    min(r.id::text collate "C")::uuid as report_id
  from public.moderation_reports r group by r.target_table, r.target_id;

select ok(not has_function_privilege('anon','public.moderation_report_groups(uuid)','EXECUTE'),'anon cannot execute');
select ok(has_function_privilege('authenticated','public.moderation_report_groups(uuid)','EXECUTE'),'authenticated may reach moderator guard');
select ok(not (select prosecdef from pg_proc where oid='public.moderation_report_groups(uuid)'::regprocedure),'invoker preserves RLS');
select is((select count(*) from pg_proc where proname='moderation_report_groups' and pronamespace='public'::regnamespace),1::bigint,'no table-string cursor overload exists');
set local role anon;
select throws_ok('select public.moderation_report_groups()', '42501', 'permission denied for function moderation_report_groups','anonymous RPC denied');
reset role;
select set_config('request.jwt.claim.sub','45040000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"45040000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select is((select count(*) from public.moderation_reports),10001::bigint,'ordinary reporter RLS positive control: own reports only');
select throws_ok('select public.moderation_report_groups()', '42501','moderator authentication required','own reports confer no grouped queue authority');
reset role;
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{}',true);
set local role authenticated;
select throws_ok('select public.moderation_report_groups()', '42501','moderator authentication required','missing authenticated identity denied');
reset role;
select set_config('request.jwt.claim.sub','45040000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"45040000-0000-4000-8000-000000000001","role":"authenticated"}',true);
set local role authenticated;
select ok(public.is_moderator(),'moderator positive control');
-- Walk every page as the moderator, following the loader's cursor rule.
do $$
declare p jsonb; c uuid; n int := 0;
begin
  loop
    p := public.moderation_report_groups(c);
    n := n + 1;
    insert into group_pages select n, e.o, e.v from jsonb_array_elements(p) with ordinality e(v, o);
    exit when jsonb_array_length(p) <= 20;
    if n >= 100000 then raise exception 'pagination did not terminate'; end if;
    c := (p->19->>'report_id')::uuid;
  end loop;
end $$;
select set_config('wave10.first',public.moderation_report_groups()::text,true);
select is(public.moderation_report_groups(),current_setting('wave10.first')::jsonb,'repeat read deterministic');
select is(public.moderation_report_groups(
  (select (g->>'report_id')::uuid from group_pages where pos<=20 order by page desc, pos desc limit 1)),
  '[]'::jsonb,'terminal page after last displayed group is empty');
-- Any report of a group is a valid cursor, not just the anchor.
select is(public.moderation_report_groups('45041000-0000-4000-8000-000000005000'),
  public.moderation_report_groups('45041000-0000-4000-8000-000000000001'),'cursor resolves the report''s immutable target');
select throws_ok($q$select public.moderation_report_groups('45049999-0000-4000-8000-000000000000')$q$,'22023','cursor report not found','unknown cursor fails closed');
reset role;

-- Page shape and cursor integrity over the whole (possibly shared) table.
select is(jsonb_array_length(current_setting('wave10.first')::jsonb),21,'first page is 20 plus sentinel (fixture alone has 32 groups)');
select is((select max(c) from (select count(*) c from group_pages group by page) x),21::bigint,'no page exceeds 21 groups');
select is((select count(*) from group_pages a join group_pages b on b.page=a.page+1 and b.pos=1
           where a.pos=21 and a.g=b.g),
          (select count(*) from group_pages where pos=21),'every sentinel becomes the next page''s first row');
create temp view displayed as
  select p.page, p.pos, p.g, t.* from group_pages p
  left join group_truth t on t.report_id = (p.g->>'report_id')::uuid
  where p.pos<=20;
select is((select count(*) from displayed),(select count(*) from group_truth),'no group lost across pages');
select is((select count(distinct report_id) from displayed where report_id is not null),(select count(*) from group_truth),'no group duplicated across pages');
select is((select count(*) from (
  select md5(target_table) h, target_id i, target_table collate "C" tt,
    lag(md5(target_table)) over w ph, lag(target_id) over w pi, lag(target_table collate "C") over w ptt
  from displayed window w as (order by page, pos)) x
  where ph is not null and not ((h, i, tt) > (ph, pi, ptt))),0::bigint,'displayed groups strictly ascend in bounded key order');
-- Exact all-report counts and faithful bounded target for every group, fixture or not.
select is((select count(*) from displayed d where
    d.g->>'target_table' = left(d.target_table,200)
    and (d.g->>'target_table_truncated')::boolean = (char_length(d.target_table) > 200)
    and (d.g->>'target_id')::uuid = d.target_id
    and (d.report_count, d.active_count, d.distinct_reason_count) =
      ((d.g->>'report_count')::bigint, (d.g->>'active_count')::bigint, (d.g->>'distinct_reason_count')::bigint)),
  (select count(*) from group_truth),'every group target, counts, distinct reasons and anchor exact');
-- Response bounds hold for every group.
select is((select count(*) from group_pages where char_length(g->>'target_table') > 200),0::bigint,'target_table at most 200 chars');
select is((select count(*) from group_pages where jsonb_array_length(g->'reasons') > 10),0::bigint,'at most 10 reasons per group');
select is((select count(*) from group_pages, jsonb_array_elements(g->'reasons') r
           where char_length(r->>'reason') > 200 or jsonb_typeof(r->'truncated') <> 'boolean'),0::bigint,'each reason at most 200 chars with boolean flag');
select is((select count(*) from group_pages where g ?| array['details','reporter_id']),0::bigint,'queue returns no reporter or detail fields');

-- Fixture-specific expectations on isolated rows (keyed by full stored target).
create temp view fixture_group as select target_table tt, target_id::text ti, g from displayed where target_id::text like '45042000-%';
select is((select (g->>'report_count')::bigint from fixture_group where tt='media_assets' and ti='45042000-0000-4000-8000-000000000001'),10001::bigint,'exact full group count beyond former 10000 ceiling');
select is((select (g->>'active_count')::bigint from fixture_group where tt='media_assets' and ti='45042000-0000-4000-8000-000000000001'),5001::bigint,'only open and in_review active');
select is((select g->'reasons' from fixture_group where tt='media_assets' and ti='45042000-0000-4000-8000-000000000001'),
  '[{"reason":"privacy","truncated":false},{"reason":"spam","truncated":false}]'::jsonb,'reasons retain first report UUID order');
select is((select g->>'report_id' from fixture_group where tt='media_assets' and ti='45042000-0000-4000-8000-000000000001'),'45041000-0000-4000-8000-000000000001','timestamp ties: smallest report UUID remains anchor');
select is((select (g->>'distinct_reason_count')::bigint from fixture_group where tt='media_assets' and ti='45042000-0000-4000-8000-000000000002'),12::bigint,'exact distinct reason total beyond cap');
select is((select jsonb_array_length(g->'reasons') from fixture_group where tt='media_assets' and ti='45042000-0000-4000-8000-000000000002'),10,'displayed reasons capped at 10');
select is((select g->'reasons'->0 from fixture_group where tt='media_assets' and ti='45042000-0000-4000-8000-000000000002'),
  jsonb_build_object('reason','long-'||repeat('q',195),'truncated',true),'long reason cut to 200 chars and flagged');
select is((select g->'reasons'->9 from fixture_group where tt='media_assets' and ti='45042000-0000-4000-8000-000000000002'),
  '{"reason":"r10","truncated":false}'::jsonb,'cap keeps the earliest reasons; r11 and r12 hidden');
select is((select count(*) from fixture_group),32::bigint,'all 32 fixture groups listed once');
select is((select count(*) from fixture_group f join hostile_targets h on f.tt collate "C" = h.t collate "C"
           where (f.g->>'report_count')::bigint=3 and (f.g->>'active_count')::bigint=1 and (f.g->>'distinct_reason_count')::bigint=2),
  7::bigint,'each hostile/Unicode/empty/long stored target is its own exact group');
select is((select count(*) from fixture_group where char_length(tt) > 200 and (g->>'target_table_truncated')::boolean
           and g->>'target_table' = left(tt,200)),2::bigint,'long targets sharing a prefix stay distinct, cut and flagged');
select is((select g->>'target_table' from fixture_group where tt='médias 🌊'),'médias 🌊','Unicode target returned unchanged');
select is((select count(*) from public.moderation_reports where id::text like '4504%'),10057::bigint,'no fixture report deleted or relabeled');
select is((select details from public.moderation_reports where id='45041000-0000-4000-8000-000000000001'),'synthetic detail 1','report details retained');
select * from finish();
rollback;
