-- Session-level fixture helper, included by scaled_back_mvp.sql outside any
-- transaction so every later suite can use it. Gives a published synthetic
-- capture a validated public rendition (object plus rendition row) without
-- running the publisher: owner path, webp for photos, mp4 for clips, size 100.
-- Call it as the table owner, after the media row exists.
create or replace function pg_temp.bh_ready(p_media uuid) returns void
language plpgsql as $$
declare
  v_owner uuid; v_kind text; v_type text; v_path text; v_object uuid;
begin
  select owner_id, kind into strict v_owner, v_kind from public.media where id = p_media;
  v_type := case when v_kind = 'clip' then 'video/mp4' else 'image/webp' end;
  v_path := v_owner || '/rendition-' || p_media || case when v_kind = 'clip' then '.mp4' else '.webp' end;
  insert into storage.objects (bucket_id, name, owner, version, metadata)
    values ('media', v_path, v_owner, 'v-' || p_media,
      jsonb_build_object('size', 100, 'mimetype', v_type, 'eTag', 'r-' || p_media))
    returning id into v_object;
  insert into beachhero_private.media_renditions (media_id, storage_path, content_type, object_id, revision, byte_size)
    values (p_media, v_path, v_type, v_object, 'v-' || p_media, 100);
end $$;
