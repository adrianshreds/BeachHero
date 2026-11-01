-- BeachHero HERO-5: Storage buckets and policies
-- Public gallery objects live in media-public.
-- Private originals live in media-private (owner + signed URL / authorized access via API).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  (
    'media-public',
    'media-public',
    true,
    52428800,
    array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime']
  ),
  (
    'media-private',
    'media-private',
    false,
    52428800,
    array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime']
  ),
  (
    'avatars',
    'avatars',
    true,
    5242880,
    array['image/jpeg', 'image/png', 'image/webp']
  )
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Path convention: {user_id}/{yyyy}/{uuid}.ext

create policy media_public_read
  on storage.objects for select
  using (bucket_id = 'media-public');

create policy media_public_photographer_write
  on storage.objects for insert
  with check (
    bucket_id = 'media-public'
    and auth.uid()::text = (storage.foldername(name))[1]
    and public.has_role('photographer')
  );

create policy media_public_photographer_update
  on storage.objects for update
  using (
    bucket_id = 'media-public'
    and auth.uid()::text = (storage.foldername(name))[1]
  )
  with check (
    bucket_id = 'media-public'
    and auth.uid()::text = (storage.foldername(name))[1]
  );

create policy media_public_photographer_delete
  on storage.objects for delete
  using (
    bucket_id = 'media-public'
    and (
      auth.uid()::text = (storage.foldername(name))[1]
      or public.is_moderator()
    )
  );

create policy media_private_owner_read
  on storage.objects for select
  using (
    bucket_id = 'media-private'
    and (
      auth.uid()::text = (storage.foldername(name))[1]
      or public.is_moderator()
      -- Authorized surfers should receive short-lived signed URLs from a
      -- server/Edge Function using the service role after checking
      -- footage_candidates.authorization_status = visible_to_surfer.
      -- Direct Storage RLS does not expose private objects to surfers.
    )
  );

create policy media_private_photographer_write
  on storage.objects for insert
  with check (
    bucket_id = 'media-private'
    and auth.uid()::text = (storage.foldername(name))[1]
    and public.has_role('photographer')
  );

create policy media_private_photographer_update
  on storage.objects for update
  using (
    bucket_id = 'media-private'
    and auth.uid()::text = (storage.foldername(name))[1]
  )
  with check (
    bucket_id = 'media-private'
    and auth.uid()::text = (storage.foldername(name))[1]
  );

create policy media_private_photographer_delete
  on storage.objects for delete
  using (
    bucket_id = 'media-private'
    and (
      auth.uid()::text = (storage.foldername(name))[1]
      or public.is_moderator()
    )
  );

create policy avatars_public_read
  on storage.objects for select
  using (bucket_id = 'avatars');

create policy avatars_owner_write
  on storage.objects for insert
  with check (
    bucket_id = 'avatars'
    and auth.uid()::text = (storage.foldername(name))[1]
  );

create policy avatars_owner_update
  on storage.objects for update
  using (
    bucket_id = 'avatars'
    and auth.uid()::text = (storage.foldername(name))[1]
  )
  with check (
    bucket_id = 'avatars'
    and auth.uid()::text = (storage.foldername(name))[1]
  );
