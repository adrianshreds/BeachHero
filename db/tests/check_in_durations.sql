-- Run via scaled_back_mvp.sql. HERO-5 check-in durations: role limits and who may call what.
begin;

insert into auth.users (id, aud, role, email)
values ('70600000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'durations@example.test');

do $$ begin
  if has_function_privilege('anon', 'public.check_in_to_beach(text,text,integer)', 'execute')
    or not has_function_privilege('authenticated', 'public.check_in_to_beach(text,text,integer)', 'execute')
    or not has_function_privilege('authenticated', 'public.check_in_to_beach(text,text)', 'execute')
    or has_function_privilege('authenticated', 'beachhero_private.save_check_in(text,text,integer)', 'execute')
    or has_function_privilege('anon', 'beachhero_private.save_check_in(text,text,integer)', 'execute')
    or has_function_privilege('authenticated', 'beachhero_private.check_in_max_hours(text)', 'execute') then
    raise exception 'FAIL: check-in duration functions have the wrong privileges';
  end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"70600000-0000-4000-8000-000000000001"}', true);
do $$
declare v_expires timestamptz;
begin
  v_expires := public.check_in_to_beach('pavones', 'surfing', 4);
  if abs(extract(epoch from v_expires - clock_timestamp()) - 4 * 3600) > 5 then
    raise exception 'FAIL: a 4-hour surfing check-in does not last 4 hours';
  end if;
  v_expires := public.check_in_to_beach('pavones', 'filming', 8);
  if abs(extract(epoch from v_expires - clock_timestamp()) - 8 * 3600) > 5 then
    raise exception 'FAIL: an 8-hour camera check-in does not last 8 hours';
  end if;
  begin
    perform public.check_in_to_beach('pavones', 'surfing', 5);
    raise exception 'FAIL: a 5-hour surfing check-in was accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.check_in_to_beach('pavones', 'filming', 9);
    raise exception 'FAIL: a 9-hour camera check-in was accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.check_in_to_beach('pavones', 'filming', null);
    raise exception 'FAIL: a check-in without hours was accepted by the three-argument call';
  exception when invalid_parameter_value then null; end;
  if (select activity from public.my_beach_check_in()) <> 'filming' then
    raise exception 'FAIL: a refused check-in changed the saved one';
  end if;
end $$;
reset role;

do $$ begin
  begin
    update beachhero_private.beach_check_ins set activity = 'surfing'
    where account_id = '70600000-0000-4000-8000-000000000001';
    raise exception 'FAIL: an 8-hour surfing row was stored';
  exception when check_violation then null; end;
end $$;

select 'check-in durations: all checks passed' as result;
rollback;
