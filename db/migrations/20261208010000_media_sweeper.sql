-- The orphan sweep (files with no registry row) must ask the database, and a plain read of
-- storage.objects would answer "nothing is registered" to any login that row security hides the table
-- from: the sweep would then delete every file. So the sweeper login gets one yes/no function that
-- runs with the owner's rights, and nothing else.
do $$ begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'beachhero_sweeper') then
    create role beachhero_sweeper nologin nobypassrls;
  end if;
end $$;

create function beachhero_private.media_object_registered(p_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from storage.objects where id = p_id and bucket_id = 'media');
$$;
revoke all on function beachhero_private.media_object_registered(uuid) from public, anon, authenticated, beachhero_media_reader;
grant usage on schema beachhero_private to beachhero_sweeper;
grant execute on function beachhero_private.media_object_registered(uuid) to beachhero_sweeper;
