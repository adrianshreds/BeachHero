-- Invoked by the Shaka policy suite. All rows below are transaction-local fixtures.
begin;
insert into public.beaches (id, name) values ('weekly-test', 'Weekly test beach'), ('weekly-empty', 'Empty test beach');
insert into auth.users (id, aud, role, email)
select id::uuid, 'authenticated', 'authenticated', id || '@example.test'
from unnest(array['60900000-0000-4000-8000-000000000001', '60900000-0000-4000-8000-000000000002',
  '60900000-0000-4000-8000-000000000003', '60900000-0000-4000-8000-000000000004']) as users(id);

insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path,
  status, published_at, hidden_at, hidden_reason, deleting_at)
select id::uuid, '60900000-0000-4000-8000-000000000001', beach, date '2026-11-20', kind,
  case when kind = 'clip' then 'video/mp4' else 'image/jpeg' end,
  '60900000-0000-4000-8000-000000000001/' || id || case when kind = 'clip' then '.mp4' else '.jpg' end,
  state, published_at, case when state = 'hidden' then now() end,
  case when state = 'hidden' then 'Synthetic hidden clip' end, case when deleting then now() end
from (values
  ('60900000-0000-4000-8001-000000000001', 'weekly-test', 'clip', 'published', now() - interval '15 days', false),
  ('60900000-0000-4000-8001-000000000002', 'weekly-test', 'clip', 'published', now() - interval '3 days', false),
  ('60900000-0000-4000-8001-000000000003', 'weekly-test', 'clip', 'published', now() - interval '3 days', false),
  ('60900000-0000-4000-8001-000000000004', 'weekly-test', 'photo','published', now() - interval '1 day', false),
  ('60900000-0000-4000-8001-000000000005', 'weekly-test', 'clip', 'draft', null, false),
  ('60900000-0000-4000-8001-000000000006', 'weekly-test', 'clip', 'hidden', now() - interval '1 day', false),
  ('60900000-0000-4000-8001-000000000007', 'weekly-test', 'clip', 'published', now() - interval '1 day', true),
  ('60900000-0000-4000-8001-000000000008', 'weekly-empty','clip', 'published', now() - interval '1 day', false)
) as fixtures(id, beach, kind, state, published_at, deleting);
select pg_temp.bh_ready(id) from public.media where status = 'published' and deleting_at is null and id::text like '6090000%';

do $$
declare
  a constant uuid := '60900000-0000-4000-8000-000000000001';
  b constant uuid := '60900000-0000-4000-8000-000000000002';
  c constant uuid := '60900000-0000-4000-8000-000000000003';
  d constant uuid := '60900000-0000-4000-8000-000000000004';
  old_clip constant uuid := '60900000-0000-4000-8001-000000000001';
  lower_id constant uuid := '60900000-0000-4000-8001-000000000002';
  higher_id constant uuid := '60900000-0000-4000-8001-000000000003';
  photo constant uuid := '60900000-0000-4000-8001-000000000004';
  cutoff constant timestamptz := statement_timestamp() - interval '168 hours';
begin
  insert into beachhero_private.shaka_reactions (account_id, media_id, reacted_at) values
    (a, old_clip, cutoff), (b, old_clip, cutoff - interval '1 second'),
    (c, old_clip, cutoff + interval '1 minute'), (d, old_clip, statement_timestamp() + interval '1 second'),
    (a, lower_id, now() - interval '11 hours'), (a, higher_id, now() - interval '11 hours');
  insert into beachhero_private.shaka_reactions (account_id, media_id, reacted_at)
  select account_id, m.id, now() - interval '1 hour'
  from unnest(array[a,b,c]) as voter(account_id) cross join public.media m
  where m.id between photo and '60900000-0000-4000-8001-000000000007';

  if (select row(media_id, shaka_count) from public.landing_weekly_clips() where beach_id = 'weekly-test')
     is distinct from row(old_clip, 2::bigint) then raise exception 'FAIL: 168h cutoff, older clip or public-clip filter'; end if;
  if (select media_id from public.beach_shaka_highlight('weekly-test')) is distinct from photo then
    raise exception 'FAIL: 12-hour map ranking did not retain the photo'; end if;
  if exists (select from public.landing_weekly_clips() where beach_id = 'weekly-empty') then
    raise exception 'FAIL: a zero-Shaka beach has a winner'; end if;

  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', a)::text, true);
  perform public.set_capture_shaka(old_clip, false);
  if (select media_id from public.landing_weekly_clips() where beach_id = 'weekly-test') is distinct from lower_id then
    raise exception 'FAIL: removal, newer publication or stable ID ordering'; end if;
  insert into beachhero_private.shaka_reactions (account_id, media_id, reacted_at) values (b, higher_id, now());
  if (select media_id from public.landing_weekly_clips() where beach_id = 'weekly-test') is distinct from higher_id then
    raise exception 'FAIL: an additional Shaka did not change the winner'; end if;
  perform public.begin_account_deletion(b);
  if (select row(media_id, shaka_count) from public.landing_weekly_clips() where beach_id = 'weekly-test')
     is distinct from row(lower_id, 1::bigint) then raise exception 'FAIL: deleted voter still influences the winner'; end if;
end $$;

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  if (select array_agg(key order by key) from pg_catalog.jsonb_object_keys(
      (select to_jsonb(result) from public.landing_weekly_clips() result where beach_id = 'weekly-test')) as fields(key))
      is distinct from array['beach_id', 'media_id', 'shaka_count'] then
    raise exception 'FAIL: unexpected public ranking fields'; end if;
  if not exists (select from public.landing_weekly_clips() where beach_id = 'weekly-test') then
    raise exception 'FAIL: guest cannot read the weekly winner'; end if;
end $$;
select 'Landing weekly clips: all checks passed' as result;
rollback;
