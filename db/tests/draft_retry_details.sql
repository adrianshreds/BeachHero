-- HERO-19: a retried upload applies the corrected beach, date and caption to the owner's own draft only.
-- Synthetic fixtures; one transaction, rolled back.
--
--   P  owner   66190000-0000-4000-8000-000000000001
--   O  other   66190000-0000-4000-8000-000000000002
--   a  P draft           b  P published   c  P draft being deleted
--   d  P hidden          e  O draft
begin;

insert into auth.users (id, aud, role, email) values
  ('66190000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'retry-owner@example.test'),
  ('66190000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'retry-other@example.test');

insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, caption, status,
  published_at, hidden_at, hidden_reason, deleting_at)
select id::uuid, owner::uuid, 'pavones', date '2025-11-20', 'photo', 'image/jpeg', owner || '/' || id || '.jpg',
  'First attempt', state,
  case when state <> 'draft' then now() end,
  case when state = 'hidden' then now() end, case when state = 'hidden' then 'Synthetic hide' end,
  case when deleting then now() end
from (values
  ('66190000-0000-4000-8001-00000000000a', '66190000-0000-4000-8000-000000000001', 'draft',     false),
  ('66190000-0000-4000-8001-00000000000b', '66190000-0000-4000-8000-000000000001', 'published', false),
  ('66190000-0000-4000-8001-00000000000c', '66190000-0000-4000-8000-000000000001', 'draft',     true),
  ('66190000-0000-4000-8001-00000000000d', '66190000-0000-4000-8000-000000000001', 'hidden',    false),
  ('66190000-0000-4000-8001-00000000000e', '66190000-0000-4000-8000-000000000002', 'draft',     false)
) as f(id, owner, state, deleting);

create temporary table hero19_before on commit drop as
  select id, beach_id, captured_on, caption, status, deleting_at from public.media
   where id::text like '66190000-0000-4000-8001-%';
grant select on hero19_before to authenticated;

create function pg_temp.hero19_same(p_id uuid) returns boolean language sql as $$
  select (m.beach_id, m.captured_on, m.caption, m.status, m.deleting_at)
         is not distinct from (b.beach_id, b.captured_on, b.caption, b.status, b.deleting_at)
    from public.media m join hero19_before b using (id) where m.id = p_id;
$$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"66190000-0000-4000-8000-000000000001","role":"authenticated"}', true);
do $$
declare
  a constant uuid := '66190000-0000-4000-8001-00000000000a';
  b constant uuid := '66190000-0000-4000-8001-00000000000b';
  c constant uuid := '66190000-0000-4000-8001-00000000000c';
  d constant uuid := '66190000-0000-4000-8001-00000000000d';
  e constant uuid := '66190000-0000-4000-8001-00000000000e';
  v text;
begin
  -- Owners still cannot move a capture with a plain UPDATE: only caption is a column privilege.
  begin
    update public.media set beach_id = 'dominical' where id = a;
    raise exception 'FAIL: an owner changed beach_id directly';
  exception when insufficient_privilege then null; end;

  -- A future date and an unknown beach are refused before anything changes.
  begin
    perform public.update_own_draft_details(a, 'dominical', (now() at time zone 'utc')::date + 2, 'Corrected retry');
    raise exception 'FAIL: a future capture date was accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.update_own_draft_details(a, 'no-such-beach', date '2025-11-21', 'Corrected retry');
    raise exception 'FAIL: an unknown beach was accepted';
  exception when foreign_key_violation then null; end;
  begin
    perform public.update_own_draft_details(a, 'dominical', date '2025-11-21', repeat('x', 281));
    raise exception 'FAIL: an over-long caption was accepted';
  exception when check_violation then null; end;
  if not pg_temp.hero19_same(a) then raise exception 'FAIL: a refused retry changed the draft'; end if;

  -- The owner's draft takes all three corrected details together.
  v := public.update_own_draft_details(a, 'dominical', date '2025-11-21', 'Corrected retry');
  if v is distinct from 'updated' then raise exception 'FAIL: own draft returned %', v; end if;
  if not exists (select 1 from public.media where id = a and beach_id = 'dominical'
                 and captured_on = date '2025-11-21' and caption = 'Corrected retry' and status = 'draft') then
    raise exception 'FAIL: the draft does not carry the corrected beach, date and caption';
  end if;
  -- Retrying again is safe: the latest details win, a cleared caption included.
  v := public.update_own_draft_details(a, 'uvita', date '2025-11-22', null);
  if v is distinct from 'updated' then raise exception 'FAIL: second retry returned %', v; end if;
  if not exists (select 1 from public.media where id = a and beach_id = 'uvita'
                 and captured_on = date '2025-11-22' and caption is null) then
    raise exception 'FAIL: the second retry did not apply the latest details';
  end if;

  -- Published, deleting and hidden items keep their details.
  v := public.update_own_draft_details(b, 'dominical', date '2025-11-21', 'Corrected retry');
  if v is distinct from 'published' then raise exception 'FAIL: published item returned %', v; end if;
  v := public.update_own_draft_details(b, 'pavones', date '2025-11-20', 'First attempt');
  if v is distinct from 'unchanged' then raise exception 'FAIL: published item with the same details returned %', v; end if;
  v := public.update_own_draft_details(c, 'dominical', date '2025-11-21', 'Corrected retry');
  if v is distinct from 'deleting' then raise exception 'FAIL: deleting draft returned %', v; end if;
  v := public.update_own_draft_details(d, 'dominical', date '2025-11-21', 'Corrected retry');
  if v is distinct from 'hidden' then raise exception 'FAIL: hidden item returned %', v; end if;
  -- Someone else's draft is invisible to this function.
  v := public.update_own_draft_details(e, 'dominical', date '2025-11-21', 'Corrected retry');
  if v is distinct from 'not_found' then raise exception 'FAIL: another account''s draft returned %', v; end if;
  v := public.update_own_draft_details('66190000-0000-4000-8001-0000000000ff', 'dominical', date '2025-11-21', null);
  if v is distinct from 'not_found' then raise exception 'FAIL: a missing item returned %', v; end if;
  if not (pg_temp.hero19_same(b) and pg_temp.hero19_same(c) and pg_temp.hero19_same(d) and pg_temp.hero19_same(e)) then
    raise exception 'FAIL: a published, deleting, hidden or foreign item changed';
  end if;
end $$;

-- Without a signed-in account, and for visitors, nothing runs.
select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
do $$ begin
  perform public.update_own_draft_details('66190000-0000-4000-8001-00000000000e', 'dominical', date '2025-11-21', null);
  raise exception 'FAIL: a call without an account was accepted';
exception when invalid_authorization_specification then null; end $$;
reset role;
set local role anon;
do $$ begin
  perform public.update_own_draft_details('66190000-0000-4000-8001-00000000000e', 'dominical', date '2025-11-21', null);
  raise exception 'FAIL: a visitor could call the function';
exception when insufficient_privilege then null; end $$;
reset role;

do $$ begin
  if not pg_temp.hero19_same('66190000-0000-4000-8001-00000000000e') then
    raise exception 'FAIL: the other account''s draft changed';
  end if;
  if (select prosecdef from pg_proc where oid = 'public.update_own_draft_details(uuid, text, date, text)'::regprocedure) is not true
     or (select proconfig from pg_proc where oid = 'public.update_own_draft_details(uuid, text, date, text)'::regprocedure)
        is distinct from array['search_path=""'] then
    raise exception 'FAIL: the function must be security definer with an empty search_path';
  end if;
end $$;

rollback;
select 'draft retry details: all checks passed' as result;
