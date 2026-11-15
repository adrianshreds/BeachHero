-- Parent-owned rollback harness only: run AFTER outer BEGIN, BEFORE the report
-- migration body, in the SAME session/transaction as owner_publication_reports.sql.
-- No grants, persistent writes, or transaction control. A missing snapshot fails closed.
do $$
declare
  acl_after jsonb;
begin
  select jsonb_build_object('oid',p.oid,'owner',p.proowner,'acl',to_jsonb(p.proacl),
    'anon_execute',has_function_privilege('anon',p.oid,'EXECUTE'),
    'authenticated_execute',has_function_privilege('authenticated',p.oid,'EXECUTE'))
  into acl_after from pg_catalog.pg_proc p
  where p.oid='public.submit_media_report(uuid,text,text)'::regprocedure;
  if acl_after is null then raise exception 'existing report function required for ACL snapshot'; end if;
  perform set_config('beachhero.report_acl_before',acl_after::text,true);
end $$;
