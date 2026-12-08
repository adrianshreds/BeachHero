-- Run via scaled_back_mvp.sql. The Uvita surf beach shows as "Playa Chamon" under its unchanged id.
begin;

do $$ begin
  if (select name from public.beaches where id = 'uvita') is distinct from 'Playa Chamon' then
    raise exception 'FAIL: beach uvita is not named Playa Chamon';
  end if;
  if exists (select 1 from public.beaches where name = 'Playa Uvita') then
    raise exception 'FAIL: a beach still shows as Playa Uvita';
  end if;
  if (select array_agg(id || '=' || name order by id) from public.beaches where id in ('dominical', 'pavones', 'santa-teresa', 'tamarindo', 'uvita'))
      is distinct from array['dominical=Playa Dominical', 'pavones=Pavones', 'santa-teresa=Santa Teresa', 'tamarindo=Tamarindo', 'uvita=Playa Chamon'] then
    raise exception 'FAIL: the five pilot beaches changed beyond the Uvita display name';
  end if;
end $$;

-- A capture and a check-in filed under the old name keep their beach and now read the new name.
insert into auth.users (id, aud, role, email)
values ('61300000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'rename@example.test');
insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status)
values ('61300000-0000-4000-8001-000000000001', '61300000-0000-4000-8000-000000000001', 'uvita', date '2026-11-20',
  'photo', 'image/jpeg', '61300000-0000-4000-8000-000000000001/61300000-0000-4000-8001-000000000001.jpg', 'draft');
do $$ begin
  if (select b.name from public.media m join public.beaches b on b.id = m.beach_id
      where m.id = '61300000-0000-4000-8001-000000000001') is distinct from 'Playa Chamon' then
    raise exception 'FAIL: a capture at uvita does not read Playa Chamon';
  end if;
end $$;

-- The migration is safe to apply again.
update public.beaches set name = 'Playa Chamon' where id = 'uvita' and name is distinct from 'Playa Chamon';
do $$ begin
  if (select count(*) from public.beaches where id = 'uvita' and name = 'Playa Chamon') <> 1 then
    raise exception 'FAIL: re-applying the rename changed the row count';
  end if;
end $$;

select 'beach names: all checks passed' as result;
rollback;
