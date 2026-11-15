-- CLAIMS-RETIREMENT-FENCE-01. SOURCE AUTHORED; runtime requires separate grant.
-- Prerequisites: exclusive owned disposable synthetic-only schema + seed;
-- pgTAP installed in public/extensions;
-- executor can SET ROLE anon/authenticated/service_role and create rollback fixtures.
-- Run with ON_ERROR_STOP and a TAP-aware consumer (SQL exit 0 alone is not PASS).
-- Owns BEGIN/ROLLBACK: do not nest in a parent transaction.
-- No guard disabling, historical row fabrication, Storage objects or external calls.
begin;
set local search_path = public, extensions, pg_temp;
set local statement_timeout = '30s';
set local lock_timeout = '2s';
do $$
begin
  perform set_config('request.jwt.claims','{}',true);
  perform set_config('request.jwt.claim.sub','',true);
  perform set_config('request.jwt.claim.role','',true);
end;
$$;
select no_plan();

select is(count(*)::integer, 3, 'only the three audited retirement RPC signatures exist')
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('request_identity_claim','transition_identity_claim','close_beachhero_month');

select ok(to_regprocedure(signature) is not null, 'exact routine exists: ' || signature)
from (values ('public.request_identity_claim(uuid,text)'),
 ('public.transition_identity_claim(uuid,text,text,text)'),
 ('public.close_beachhero_month(date,text)')) r(signature);

select ok(p.prosecdef and p.pronargdefaults = expected.defaults
  and p.prorettype = expected.result::regtype,
  'definer/default/return compatibility: ' || expected.signature)
from (values
 ('public.request_identity_claim(uuid,text)',1,'uuid'),
 ('public.transition_identity_claim(uuid,text,text,text)',2,'uuid'),
 ('public.close_beachhero_month(date,text)',1,'public.beachhero_month_closures')
) expected(signature,defaults,result)
join pg_proc p on p.oid = to_regprocedure(expected.signature);

-- Table-level AND column-level ACLs: closures historically granted two columns.
select ok(not has_table_privilege(actor, 'public.' || relation, 'SELECT')
  and not has_any_column_privilege(actor, 'public.' || relation, 'SELECT'),
  actor || ' has no historical/scoring read: ' || relation)
from (values ('anon'),('authenticated')) actors(actor)
cross join (values ('identity_claims'),('identity_claim_events'),
 ('beachhero_connection_ledger'),('beachhero_month_closures'),
 ('beachhero_month_archive_entries'),('beachhero_public_rankings'),
 ('beachhero_public_month_closures'),('beachhero_public_archives'),
 ('beachhero_public_winners'),('beachhero_own_connection_points')) relations(relation);

select ok(not has_function_privilege(actor, signature, 'EXECUTE'),
 actor || ' cannot execute ' || signature)
from (values ('anon'),('authenticated'),('service_role')) actors(actor)
cross join (values ('public.request_identity_claim(uuid,text)'),
 ('public.transition_identity_claim(uuid,text,text,text)'),
 ('public.close_beachhero_month(date,text)')) routines(signature);

select ok(not has_function_privilege(actor, signature, 'EXECUTE'),
 actor || ' cannot call internal helper ' || signature)
from (values ('anon'),('authenticated')) actors(actor)
cross join (values ('public.lock_identity_claim_candidate(uuid,uuid)'),
 ('public.beachhero_ranked_standings(date)'),
 ('public.identity_claims_retired_write_guard()')) routines(signature);

-- Owner still executes each inert body: ACL refusal alone cannot test body retirement.
select throws_ok($q$select public.request_identity_claim(null)$q$,
 '55000','Identity claims have been retired.','owner request body is unconditionally retired');
select throws_ok($q$select public.transition_identity_claim(null,null)$q$,
 '55000','Identity claims have been retired.','owner transition body is unconditionally retired');
select throws_ok($q$select public.close_beachhero_month(null)$q$,
 '55000','Identity claims have been retired.','owner close body is unconditionally retired');

select ok(not exists(select 1 from pg_trigger where
 tgrelid = 'public.identity_claims'::regclass and tgname = 'identity_claims_award_point'),
 'only award trigger is detached, not used as a replacement scoring path');
select ok(exists(select 1 from pg_trigger where
 tgrelid = 'public.identity_claims'::regclass and tgname = 'identity_claims_guard'
 and tgenabled <> 'D'), 'legacy provenance guard remains enabled');
select ok(to_regprocedure('public.award_beachhero_point_on_claim_approval()') is not null,
 'historical award function retained for later dependency-reviewed disposal');
select ok(t.tgenabled = 'A' and (t.tgtype::integer & 1) = 0,
 'retirement statement guard is ALWAYS enabled: ' || expected.name)
from (values
 ('identity_claims','identity_claims_retired_write'),
 ('beachhero_connection_ledger','beachhero_ledger_retired_write'),
 ('beachhero_month_closures','beachhero_closure_retired_insert'),
 ('beachhero_month_archive_entries','beachhero_archive_retired_insert')
) expected(relation,name)
left join pg_trigger t on t.tgrelid = ('public.' || expected.relation)::regclass
 and t.tgname = expected.name;

-- Snapshot existing history before all refusal probes; on fresh schema this may
-- legitimately be empty. Nonempty PRE-migration invariance is a separate required gate.
create temporary table retirement_snapshot as
select relation, snapshot from (
 select 'identity_claims'::text relation, coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) snapshot from public.identity_claims t
 union all select 'identity_claim_events',coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from public.identity_claim_events t
 union all select 'beachhero_connection_ledger',coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from public.beachhero_connection_ledger t
 union all select 'beachhero_month_closures',coalesce(jsonb_agg(to_jsonb(t) order by t.month_start),'[]'::jsonb) from public.beachhero_month_closures t
 union all select 'beachhero_month_archive_entries',coalesce(jsonb_agg(to_jsonb(t) order by t.month_start,t.photographer_id),'[]'::jsonb) from public.beachhero_month_archive_entries t
) s;

-- ALWAYS statement guards reject even a stale zero-row write. This reaches the
-- new guard without manufacturing history, FK errors or an old row guard masking it.
select ok(has_table_privilege('service_role','public.' || relation,privilege),
 'positive service-role prerequisite: ' || privilege || ' on ' || relation)
from (values ('identity_claims','INSERT'),('identity_claims','UPDATE'),
 ('beachhero_connection_ledger','INSERT'),('beachhero_connection_ledger','UPDATE'),
 ('beachhero_month_closures','INSERT'),('beachhero_month_archive_entries','INSERT')) p(relation,privilege);
select throws_ok(case when actor='owner' then statement
 else 'set local role service_role; ' || statement end,
 '55000','Identity claims have been retired.',actor || ' stale write fenced: ' || label)
from (values
 ('claim INSERT', 'insert into public.identity_claims(surfer_id,photographer_id,media_asset_id) select null::uuid,null::uuid,null::uuid where false'),
 ('claim workflow UPDATE', 'update public.identity_claims set status = status where false'),
 ('claim verification UPDATE', 'update public.identity_claims set verified_by = verified_by where false'),
 ('ledger INSERT', 'insert into public.beachhero_connection_ledger(surfer_id,photographer_id,beach_id,capture_local_date,claim_id) select null::uuid,null::uuid,null::uuid,null::date,null::uuid where false'),
 ('ledger scoring UPDATE', 'update public.beachhero_connection_ledger set points = points where false'),
 ('closure INSERT', 'insert into public.beachhero_month_closures(month_start) select null::date where false'),
 ('archive INSERT', 'insert into public.beachhero_month_archive_entries(month_start,rank,photographer_id,display_name,connection_points) select null::date,1,null::uuid,''synthetic'',1 where false')
) probes(label,statement)
cross join (values ('owner'),('service_role')) actors(actor);

-- Nonempty ordinary role fixtures are profile-only, never historical claims.
create temporary table retirement_actors(id uuid primary key, app_role public.app_role);
insert into retirement_actors values
 (gen_random_uuid(),'surfer'),(gen_random_uuid(),'photographer'),(gen_random_uuid(),'moderator');
insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,
 raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
select id,'00000000-0000-0000-0000-000000000000','authenticated','authenticated',
 'retirement-' || id::text || '@example.test',crypt('not-used',gen_salt('bf')),now(),
 '{"provider":"email","providers":["email"]}'::jsonb,'{}'::jsonb,now(),now()
from retirement_actors;
insert into public.user_roles(user_id,role) select id,app_role from retirement_actors on conflict do nothing;
select ok(exists(select 1 from public.user_roles r where r.user_id=a.id and r.role=a.app_role),
 'positive real application-role fixture: ' || a.app_role::text) from retirement_actors a;

-- Each dynamic probe changes claims and SQL role inside throws_ok's exception
-- subtransaction, which restores them on the expected error. These simulate SQL
-- claims, not signed JWTs or gateway authentication.
select throws_ok(format(
 'select set_config(''request.jwt.claims'',%L,true); select set_config(''request.jwt.claim.sub'',%L,true); select set_config(''request.jwt.claim.role'',''authenticated'',true); set local role authenticated; %s',
 jsonb_build_object('sub',a.id,'role','authenticated')::text,a.id::text,p.statement),
 '42501',null,a.app_role::text || ' denied retired operation: ' || p.label)
from retirement_actors a cross join (values
 ('request','select public.request_identity_claim(null)'),
 ('transition','select public.transition_identity_claim(null,''approve'')'),
 ('month close','select public.close_beachhero_month(null)'),
 ('claim read','select id from public.identity_claims'),
 ('event read','select id from public.identity_claim_events'),
 ('ledger read','select id from public.beachhero_connection_ledger'),
 ('column metadata read','select month_start from public.beachhero_month_closures'),
 ('raw claim insert','insert into public.identity_claims(surfer_id,photographer_id,media_asset_id) values(null,null,null)'),
 ('raw approval','update public.identity_claims set status=''approved'' where false'),
 ('raw ledger write','update public.beachhero_connection_ledger set status=''active'' where false')
) p(label,statement);

select throws_ok('set local role anon; select * from public.' || relation,
 '42501',null,'anonymous direct scoring/history denial: ' || relation)
from (values ('identity_claims'),('identity_claim_events'),('beachhero_public_rankings'),
 ('beachhero_public_winners'),('beachhero_public_archives'),
 ('beachhero_public_month_closures'),('beachhero_own_connection_points')) r(relation);

-- Successful zero-row statements prove no new blanket DELETE/housekeeping
-- statement prohibition. They are NOT nonempty FK deletion or erasure proof.
select lives_ok(statement, label) from (values
 ('delete from public.identity_claims where false','claim DELETE not newly fenced'),
 ('delete from public.beachhero_connection_ledger where false','ledger DELETE not newly fenced'),
 ('delete from public.beachhero_month_closures where false','closure DELETE not newly fenced'),
 ('delete from public.beachhero_month_archive_entries where false','archive DELETE not newly fenced'),
 ('update public.beachhero_month_closures set closed_by=null where false','closed_by housekeeping UPDATE not newly fenced')
) housekeeping(statement,label);
select ok(c.confdeltype = 'n', 'existing closed_by ON DELETE SET NULL preserved')
from pg_constraint c where c.conrelid='public.beachhero_month_closures'::regclass
 and c.conname='beachhero_month_closures_closed_by_fkey';
select ok(has_function_privilege('authenticated','public.authorize_footage_candidate(uuid)','EXECUTE')
 and has_function_privilege('authenticated','public.revoke_footage_candidate_share(uuid)','EXECUTE'),
 'independent private-sharing RPC grants survive');

select ok(actual.snapshot = s.snapshot,'refusal probes preserve entire history: ' || s.relation)
from retirement_snapshot s join (
 select 'identity_claims'::text relation,coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) snapshot from public.identity_claims t
 union all select 'identity_claim_events',coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from public.identity_claim_events t
 union all select 'beachhero_connection_ledger',coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from public.beachhero_connection_ledger t
 union all select 'beachhero_month_closures',coalesce(jsonb_agg(to_jsonb(t) order by t.month_start),'[]'::jsonb) from public.beachhero_month_closures t
 union all select 'beachhero_month_archive_entries',coalesce(jsonb_agg(to_jsonb(t) order by t.month_start,t.photographer_id),'[]'::jsonb) from public.beachhero_month_archive_entries t
) actual using(relation);

-- Nonempty fresh-schema account/FK housekeeping control, scoped to these exact
-- new fixture identities only. It does not cover deletion with historical claims.
select lives_ok($q$delete from auth.users where id in (select id from retirement_actors)$q$,
 'owned nonempty fixture accounts remain deletable without historical rows');
select is((select count(*)::integer from public.profiles p
 join retirement_actors a on a.id=p.id),0,
 'fixture profile cascade completed without disabling any guard');

select * from finish();
rollback;
