-- Private operator access. The app's verifier role cannot list or backfill
-- another account's published media through these entry points.
do $$ begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'beachhero_legacy_backfill') then
    create role beachhero_legacy_backfill nologin nobypassrls;
  end if;
end $$;
grant usage on schema beachhero_private to beachhero_legacy_backfill;

create function beachhero_private.complete_public_rendition(
  p_owner uuid, p_media uuid, p_source uuid, p_version text, p_etag text, p_size integer,
  p_output uuid, p_output_size integer, p_duration_ns bigint, p_legacy boolean
) returns text language plpgsql security definer set search_path = '' as $$
declare
  v_media public.media%rowtype;
  v_rendition beachhero_private.media_renditions%rowtype;
  v_revision text;
  v_result text;
begin
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(p_owner));
  if not beachhero_private.account_active(p_owner) then return null; end if;
  select * into v_media from public.media where id = p_media and owner_id = p_owner
    and deleting_at is null and (status = 'published' or (not p_legacy and status = 'draft')) for update;
  if not found then return null; end if;

  select * into v_rendition from beachhero_private.media_renditions where media_id = p_media for update;
  if not found then return null; end if;
  if v_rendition.object_id is not null then
    return case when v_media.status = 'published' then 'already_published' else null end;
  end if;
  if v_media.kind = 'clip' and (
    p_duration_ns is null or p_duration_ns < 1 or p_duration_ns > 9007199254740991
    or (not p_legacy and p_duration_ns > 20000000000)
  ) then
    return null;
  end if;

  perform 1 from storage.objects o
    where o.bucket_id = 'media' and o.name = v_media.storage_path
      and o.id = p_source and o.version = p_version and o.metadata->>'eTag' = p_etag
      and (o.metadata->>'size')::bigint = p_size
      and o.archived_at is null and not coalesce(o.is_delete_marker, false)
      and beachhero_private.valid_media_object(v_media.kind, v_media.content_type, o.metadata)
    for share;
  if not found then return null; end if;

  select o.version into v_revision from storage.objects o
    where o.bucket_id = 'media' and o.name = v_rendition.storage_path
      and o.id = p_output and nullif(o.version, '') is not null
      and (o.metadata->>'size')::bigint = p_output_size
      and o.archived_at is null and not coalesce(o.is_delete_marker, false)
      and beachhero_private.valid_media_object(v_media.kind, v_rendition.content_type, o.metadata)
    for share;
  if not found then return null; end if;

  update beachhero_private.media_renditions set object_id = p_output, revision = v_revision,
    byte_size = p_output_size where media_id = p_media;
  v_result := case when v_media.status = 'published' and not p_legacy then 'already_published' else 'published' end;
  -- A legacy backfill is additive. It must leave the published row, dates,
  -- captions, original path and original byte count untouched.
  if not p_legacy then
    update public.media set status = 'published', published_at = coalesce(published_at, now()),
      byte_size = p_size where id = p_media;
  end if;
  return v_result;
end;
$$;
revoke all on function beachhero_private.complete_public_rendition(uuid, uuid, uuid, text, text, integer, uuid, integer, bigint, boolean)
  from public, anon, authenticated, beachhero_clip_verifier, beachhero_legacy_backfill;

create or replace function beachhero_private.finish_media_publication(
  p_owner uuid, p_media uuid, p_source uuid, p_version text, p_etag text, p_size integer,
  p_output uuid, p_output_size integer, p_duration_ns bigint
) returns text language sql security definer set search_path = '' as $$
  select beachhero_private.complete_public_rendition(
    p_owner, p_media, p_source, p_version, p_etag, p_size, p_output, p_output_size, p_duration_ns, false);
$$;

create function beachhero_private.finish_legacy_publication(
  p_owner uuid, p_media uuid, p_source uuid, p_version text, p_etag text, p_size integer,
  p_output uuid, p_output_size integer, p_duration_ns bigint
) returns text language sql security definer set search_path = '' as $$
  select beachhero_private.complete_public_rendition(
    p_owner, p_media, p_source, p_version, p_etag, p_size, p_output, p_output_size, p_duration_ns, true);
$$;

create function beachhero_private.legacy_publication_batch(p_after uuid, p_limit integer)
returns table (media_id uuid, owner_id uuid, state text)
language sql stable security definer set search_path = '' as $$
  with batch as (
    select m.id, m.owner_id, m.kind, m.content_type, m.storage_path
    from public.media m
    where m.status = 'published' and m.deleting_at is null
      and (p_after is null or m.id > p_after)
      and beachhero_private.account_active(m.owner_id)
    order by m.id
    limit least(greatest(coalesce(p_limit, 100), 1), 1000)
  )
  select m.id, m.owner_id,
    case
      when ready.storage_path is not null then 'already_ready'
      when o.id is null then 'missing_original'
      when o.metadata->>'mimetype' is distinct from m.content_type then 'original_type'
      when not beachhero_private.valid_media_object(m.kind, m.content_type, o.metadata) then 'original_size'
      when nullif(o.version, '') is null or not coalesce(length(o.metadata->>'eTag') between 1 and 130, false)
        then 'original_revision'
      else 'queued'
    end
  from batch m
  left join lateral public.published_media_rendition(m.id) ready on true
  left join storage.objects o on o.bucket_id = 'media' and o.name = m.storage_path
    and o.archived_at is null and not coalesce(o.is_delete_marker, false)
  order by m.id;
$$;
revoke all on function beachhero_private.finish_legacy_publication(uuid, uuid, uuid, text, text, integer, uuid, integer, bigint),
  beachhero_private.legacy_publication_batch(uuid, integer) from public, anon, authenticated, beachhero_clip_verifier;
grant execute on function beachhero_private.publication_source(uuid, uuid),
  beachhero_private.reserve_media_rendition(uuid, uuid),
  beachhero_private.finish_legacy_publication(uuid, uuid, uuid, text, text, integer, uuid, integer, bigint),
  beachhero_private.legacy_publication_batch(uuid, integer) to beachhero_legacy_backfill;
