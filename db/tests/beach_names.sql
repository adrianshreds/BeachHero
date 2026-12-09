-- Run via scaled_back_mvp.sql. The clip beaches show the names on the list Adrian supplied, under their unchanged ids.
begin;

do $$ begin
  if (select name from public.beaches where id = 'uvita') is distinct from 'Playa Chaman' then
    raise exception 'FAIL: beach uvita is not named Playa Chaman';
  end if;
  if (select name from public.beaches where id = 'dominical') is distinct from 'Dominical' then
    raise exception 'FAIL: beach dominical is not named Dominical';
  end if;
  if exists (select 1 from public.beaches where name in ('Playa Uvita', 'Playa Chamon', 'Playa Dominical')) then
    raise exception 'FAIL: a beach still shows an older name';
  end if;
  if (select array_agg(id || '=' || name order by id) from public.beaches where id in ('dominical', 'pavones', 'santa-teresa', 'tamarindo', 'uvita'))
      is distinct from array['dominical=Dominical', 'pavones=Pavones', 'santa-teresa=Santa Teresa', 'tamarindo=Tamarindo', 'uvita=Playa Chaman'] then
    raise exception 'FAIL: the five pilot beaches changed beyond the two display names';
  end if;
end $$;

-- A capture filed under an old name keeps its beach and now reads the new name.
insert into auth.users (id, aud, role, email)
values ('61300000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'rename@example.test');
insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status)
values ('61300000-0000-4000-8001-000000000001', '61300000-0000-4000-8000-000000000001', 'uvita', date '2026-11-20',
  'photo', 'image/jpeg', '61300000-0000-4000-8000-000000000001/61300000-0000-4000-8001-000000000001.jpg', 'draft');
do $$ begin
  if (select b.name from public.media m join public.beaches b on b.id = m.beach_id
      where m.id = '61300000-0000-4000-8001-000000000001') is distinct from 'Playa Chaman' then
    raise exception 'FAIL: a capture at uvita does not read Playa Chaman';
  end if;
end $$;

-- The migrations are safe to apply again, in order.
update public.beaches set name = 'Playa Chamon' where id = 'uvita' and name is distinct from 'Playa Chamon';
update public.beaches set name = 'Dominical' where id = 'dominical' and name is distinct from 'Dominical';
update public.beaches set name = 'Playa Chaman' where id = 'uvita' and name is distinct from 'Playa Chaman';
do $$ begin
  if (select count(*) from public.beaches where (id, name) in (('uvita', 'Playa Chaman'), ('dominical', 'Dominical'))) <> 2 then
    raise exception 'FAIL: re-applying the renames changed the rows';
  end if;
end $$;

select 'beach names: all checks passed' as result;
rollback;
