select 'identity_claims', count(*), md5(string_agg(to_jsonb(r)::text, '|' order by to_jsonb(r)::text)) from public.identity_claims r;
select 'identity_claim_events', count(*), md5(string_agg(to_jsonb(r)::text, '|' order by to_jsonb(r)::text)) from public.identity_claim_events r;
select 'beachhero_connection_ledger', count(*), md5(string_agg(to_jsonb(r)::text, '|' order by to_jsonb(r)::text)) from public.beachhero_connection_ledger r;
select 'beachhero_month_closures', count(*), md5(string_agg(to_jsonb(r)::text, '|' order by to_jsonb(r)::text)) from public.beachhero_month_closures r;
select 'beachhero_month_archive_entries', count(*), md5(string_agg(to_jsonb(r)::text, '|' order by to_jsonb(r)::text)) from public.beachhero_month_archive_entries r;
select 'surf_sessions', count(*), md5(string_agg(to_jsonb(r)::text, '|' order by to_jsonb(r)::text)) from public.surf_sessions r;
select 'session_audit_events', count(*), md5(string_agg(to_jsonb(r)::text, '|' order by to_jsonb(r)::text)) from public.session_audit_events r;