-- The sweeper role may ask whether one object id is registered, and may read nothing else.
begin;

insert into storage.objects (id, bucket_id, name, metadata) values
  ('62200000-0000-4000-8000-000000000001', 'media', 'sweep/known.jpg', '{"size": 1}');

do $$ declare v_known boolean; v_unknown boolean; v_other boolean; begin
  set local role beachhero_sweeper;
  v_known := beachhero_private.media_object_registered('62200000-0000-4000-8000-000000000001');
  v_unknown := beachhero_private.media_object_registered('62200000-0000-4000-8000-0000000000ff');
  if v_known is not true or v_unknown is not false then raise exception 'sweeper function answers wrongly'; end if;
  begin
    perform 1 from storage.objects limit 1;
    raise exception 'sweeper read storage.objects';
  exception when insufficient_privilege then null; end;
  begin
    perform 1 from public.media limit 1;
    raise exception 'sweeper read public.media';
  exception when insufficient_privilege then null; end;
  reset role;
  foreach v_other in array array[
    has_function_privilege('anon', 'beachhero_private.media_object_registered(uuid)', 'execute'),
    has_function_privilege('authenticated', 'beachhero_private.media_object_registered(uuid)', 'execute'),
    has_function_privilege('beachhero_media_reader', 'beachhero_private.media_object_registered(uuid)', 'execute')] loop
    if v_other then raise exception 'a request role may ask the registry about arbitrary ids'; end if;
  end loop;
end $$;

select 'media sweeper: all checks passed' as result;
rollback;
