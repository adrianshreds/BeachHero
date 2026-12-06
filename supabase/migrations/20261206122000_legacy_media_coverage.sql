-- A presence check against the same exact stored revision that gates public
-- delivery. A reserved path, uncommitted copy, or old version is not ready.
create function beachhero_private.legacy_publication_state(
  p_media uuid, p_owner uuid, p_kind text, p_type text, p_path text
)
returns text language sql stable set search_path = '' as $$
  select case
    when exists (select 1 from public.published_media_rendition(p_media)) then 'already_ready'
    when not exists (select 1 from beachhero_private.accounts where id = p_owner) then 'missing_account'
    when not beachhero_private.account_active(p_owner) then 'inactive_account'
    when original.id is null then 'missing_original'
    when original.metadata->>'mimetype' is distinct from p_type then 'original_type'
    when not beachhero_private.valid_media_object(p_kind, p_type, original.metadata) then 'original_size'
    when nullif(original.version, '') is null
      or not coalesce(length(original.metadata->>'eTag') between 1 and 130, false) then 'original_revision'
    else 'queued'
  end
  from (select true) as media_row
  left join lateral (
    select o.id, o.version, o.metadata
    from storage.objects o
    where o.bucket_id = 'media' and o.name = p_path
      and o.archived_at is null and not coalesce(o.is_delete_marker, false)
    limit 1
  ) original on true;
$$;
revoke all on function beachhero_private.legacy_publication_state(uuid, uuid, text, text, text)
  from public, anon, authenticated, beachhero_clip_verifier, beachhero_legacy_backfill;

create or replace function beachhero_private.legacy_publication_batch(p_after uuid, p_limit integer)
returns table (media_id uuid, owner_id uuid, state text)
language sql stable security definer set search_path = '' as $$
  select m.id, m.owner_id, beachhero_private.legacy_publication_state(
    m.id, m.owner_id, m.kind, m.content_type, m.storage_path)
  from (
    select id, owner_id, kind, content_type, storage_path
    from public.media
    where status = 'published' and deleting_at is null
      and (p_after is null or id > p_after)
      and beachhero_private.account_active(owner_id)
    order by id
    limit least(greatest(coalesce(p_limit, 100), 1), 1000)
  ) m
  order by m.id;
$$;

-- Scan the catalog separately from the work queue. Account state never
-- removes a media row from this report. Each page contains one row per media
-- primary key and returns no owner, object path, or content.
create function beachhero_private.legacy_publication_coverage_page(p_after uuid)
returns table (media_id uuid, kind text, state text)
language sql stable security definer set search_path = '' as $$
  select m.id, m.kind, beachhero_private.legacy_publication_state(
    m.id, m.owner_id, m.kind, m.content_type, m.storage_path)
  from (
    select id, owner_id, kind, content_type, storage_path
    from public.media
    where status = 'published' and deleting_at is null
      and (p_after is null or id > p_after)
    order by id
    limit 1000
  ) m
  order by m.id;
$$;
revoke all on function beachhero_private.legacy_publication_coverage_page(uuid)
  from public, anon, authenticated, beachhero_clip_verifier;
grant execute on function beachhero_private.legacy_publication_coverage_page(uuid)
  to beachhero_legacy_backfill;
