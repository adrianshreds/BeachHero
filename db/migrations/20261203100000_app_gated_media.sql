-- Supabase Storage custom roles inherit the public API baseline through anon.
-- Only the Auth administrator assigns this role to the server's reader.
-- Roles can survive a local Supabase database reset.
do $$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'beachhero_media_reader') then
    create role beachhero_media_reader nologin nobypassrls;
  end if;
end;
$$;
grant beachhero_media_reader to authenticator;
grant anon to beachhero_media_reader;

create function public.media_delivery_path_is_published(p_name text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.media
    where storage_path = p_name and status = 'published' and deleting_at is null
  );
$$;
revoke all on function public.media_delivery_path_is_published(text) from public, anon, authenticated;
grant execute on function public.media_delivery_path_is_published(text) to authenticated, beachhero_media_reader;

create policy media_objects_delivery_read on storage.objects
  for select to beachhero_media_reader
  using (bucket_id = 'media');

-- The reader inherits anon's baseline, including any policies during rollout.
-- A restrictive policy keeps it scoped during either phase of the switch.
create policy media_objects_delivery_scope on storage.objects
  as restrictive for select to beachhero_media_reader
  using (
    bucket_id = 'media'
    and storage.allow_only_operation('object.get_authenticated')
    and public.media_delivery_path_is_published(name)
  );
