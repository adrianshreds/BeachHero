-- Apply after the web app can fetch published media with the scoped reader.
-- Ordinary users use the app route for published files. Keep authenticated
-- private previews and the SELECT needed by Storage move/delete only.
create or replace function public.media_object_readable(p_name text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.media m
    where m.deleting_at is null
      and (
        (m.storage_path = p_name
          and (m.status = 'published' or (m.status = 'draft' and m.owner_id = auth.uid())))
        or (public.is_moderator() and p_name in (m.storage_path, m.quarantine_path))
      )
  );
$$;

alter policy media_objects_read on storage.objects to authenticated
  using (
    bucket_id = 'media'
    and (
      (storage.allow_only_operation('object.get_authenticated')
        and public.media_object_readable(name)
        and not public.media_delivery_path_is_published(name))
      or (storage.allow_only_operation('object.move')
        and (public.media_object_relocatable(id, name, false) or public.media_object_relocatable(id, name, true)))
      or (storage.allow_any_operation(array['object.delete', 'object.delete_many'])
        and public.media_object_deletable(name))
    )
  );
