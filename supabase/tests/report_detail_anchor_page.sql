-- HERO-45 lane 2 source fixture. NOT RUN by the authoring lane. Parent: disposable
-- migrated DB, postgres connection, ON_ERROR_STOP; the whole file rolls back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
set local statement_timeout = '60s';
select no_plan();
do $$ begin
  if exists(select 1 from public.moderation_reports where id::text like '4520%' or target_id::text like '4520%')
    or exists(select 1 from auth.users where id::text like '45200000-%')
  then raise exception 'report detail fixture identities or 4520 rows already exist'; end if;
end $$;
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at) values
 ('45200000-0000-4000-8000-000000000001','authenticated','authenticated','detail-mod-4520@example.test','{}','{}',now(),now()),
 ('45200000-0000-4000-8000-000000000002','authenticated','authenticated','detail-user-4520@example.test','{}','{}',now(),now());
insert into public.user_roles(user_id,role) values('45200000-0000-4000-8000-000000000001','moderator');
-- Hostile stored names (~5.1 KB, Unicode, punctuation, shared 200-char prefix)
-- on the SAME target UUID: each must be its own detail group.
create temp table hostile(n int primary key, t text not null) on commit drop;
insert into hostile values
 (1,'media_assets'),(2,''),(3,E'médias 🌊 &,()"''.*%:=?#/\\\n<script>'),
 (4,(select string_agg(md5(i::text),'') from generate_series(1,160) i)),
 (5,(select string_agg(md5(i::text),'') from generate_series(1,160) i)||'!');
-- n=1 gets 45 reports (multi-page, mixed statuses); others get 3 each.
insert into public.moderation_reports(id,reporter_id,target_table,target_id,reason,details,status)
select ('45201000-0000-4000-8000-'||lpad((h.n*100+k)::text,12,'0'))::uuid,
 '45200000-0000-4000-8000-000000000002', h.t, '45202000-0000-4000-8000-000000000001',
 'r'||(k%3), 'detail '||k,
 (case k%4 when 0 then 'open' when 1 then 'in_review' when 2 then 'resolved' else 'dismissed' end)::public.report_status
from hostile h cross join lateral generate_series(1, case when h.n=1 then 45 else 3 end) k;
-- Temp fixture table only (never a production grant): the per-group assertions
-- below read it while running as the authenticated moderator.
grant select on hostile to authenticated;

select ok(not has_function_privilege('anon','public.moderation_report_detail_page(uuid,uuid)','EXECUTE'),'anon cannot execute');
select ok(not (select prosecdef from pg_proc where oid='public.moderation_report_detail_page(uuid,uuid)'::regprocedure),'invoker preserves RLS');
select is((select count(*) from pg_proc where proname='moderation_report_detail_page' and pronamespace='public'::regnamespace),1::bigint,'no target-text overload');
set local role anon;
select throws_ok($$select public.moderation_report_detail_page('45201000-0000-4000-8000-000000000101')$$,'42501',null,'anonymous denied');
reset role;
-- Reporter who owns every fixture report (RLS-visible) is still not a moderator.
select set_config('request.jwt.claims','{"sub":"45200000-0000-4000-8000-000000000002","role":"authenticated"}',true);
set local role authenticated;
select throws_ok($$select public.moderation_report_detail_page('45201000-0000-4000-8000-000000000101')$$,'42501','moderator authentication required','own reports confer no detail authority');
reset role;
select set_config('request.jwt.claims','{"sub":"45200000-0000-4000-8000-000000000001","role":"authenticated"}',true);
set local role authenticated;
select throws_ok($$select public.moderation_report_detail_page('45209999-0000-4000-8000-000000000000')$$,'22023','report not found','unknown anchor fails closed');
-- Exact totals per hostile group; never merged across names sharing a target UUID or prefix.
select is((public.moderation_report_detail_page(('45201000-0000-4000-8000-'||lpad((n*100+1)::text,12,'0'))::uuid)->>'total_reports')::int,
  case when n=1 then 45 else 3 end, 'exact total for hostile group '||n) from hostile;
select is(jsonb_array_length(public.moderation_report_detail_page('45201000-0000-4000-8000-000000000401')->'reports'),3,'5KB name: all 3 reports');
select ok(not (public.moderation_report_detail_page('45201000-0000-4000-8000-000000000401')->'reports'->0 ? 'target_table'),'no target text echoed');
select ok(not (public.moderation_report_detail_page('45201000-0000-4000-8000-000000000401')->'reports'->0 ? 'reporter_id'),'no reporter identity');
-- Paging: 21-row sentinel, then the remainder after the 20th id; union is all 45, all statuses.
select is(jsonb_array_length(public.moderation_report_detail_page('45201000-0000-4000-8000-000000000101')->'reports'),21,'first page has sentinel');
select is(jsonb_array_length(public.moderation_report_detail_page('45201000-0000-4000-8000-000000000101','45201000-0000-4000-8000-000000000120')->'reports'),21,'second page after 20th');
select is(jsonb_array_length(public.moderation_report_detail_page('45201000-0000-4000-8000-000000000101','45201000-0000-4000-8000-000000000140')->'reports'),5,'last page');
select is((select count(distinct e->>'status') from jsonb_array_elements(
  public.moderation_report_detail_page('45201000-0000-4000-8000-000000000101')->'reports') e),4::bigint,'no status filter');
select * from finish();
rollback;
