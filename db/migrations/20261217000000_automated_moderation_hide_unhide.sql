-- HERO-33 Phase 1: post-publish hide by an operator tool, and unhide by a moderator or the operator.
--
-- Additive and forward-only. Publishing, uploads and the publication worker are unchanged.
--   1. The moderation audit gains the action 'unhide_media'.
--   2. own_media also returns the hide reason of the owner's hidden captures (and nothing for others).
--   3. Moderator functions (signed-in moderators only, checked inside): an unhide eligibility check,
--      the file list an unhide moves back, the unhide itself, and the "Recently hidden" list.
--   4. Operator functions in beachhero_private for scripts/moderate-media.mts, which runs as the
--      database owner on the server itself: no application login, reader or sweeper can call them.
--
-- An unhide is the reverse of a hide (20261202010000, 20261208000000). The files move back to the
-- live tree first (the item stays hidden, so every public request is still refused), then one
-- transaction re-checks the item under its row lock, gives the original's registry row its live name
-- again, clears the hide in one update and writes one audit row. published_at and expires_at are never
-- written, so the expiry stamp (media_expiry_stamp) does not fire and the 30-day date stays as it was.
-- An unhide never reopens the reports that the hide closed.

-- ---------------------------------------------------------------------------
-- 1. Audit action
-- ---------------------------------------------------------------------------
alter table public.moderation_actions drop constraint moderation_actions_action_check;
alter table public.moderation_actions add constraint moderation_actions_action_check
  check (action in ('hide_media', 'dismiss_report', 'unhide_media'));

-- ---------------------------------------------------------------------------
-- 2. The owner's list, with the hide reason of hidden captures only
-- ---------------------------------------------------------------------------
drop function public.own_media(integer);
create function public.own_media(p_limit integer default 200)
returns table (
  id uuid, beach_id text, beach_name text, captured_on date, kind text, caption text,
  status text, deleting_at timestamptz, created_at timestamptz, expires_at timestamptz, expired boolean,
  hidden_reason text
)
language sql stable security definer set search_path = '' as $$
  select m.id, m.beach_id, b.name, m.captured_on, m.kind, m.caption, m.status, m.deleting_at, m.created_at,
         m.expires_at, coalesce(m.expires_at <= pg_catalog.now(), false),
         case when m.status = 'hidden' then m.hidden_reason end
  from public.media m join public.beaches b on b.id = m.beach_id
  where m.owner_id = auth.uid() and beachhero_private.account_active(auth.uid())
  order by m.created_at desc
  limit least(greatest(coalesce(p_limit, 200), 1), 200);
$$;
revoke all on function public.own_media(integer) from public, anon, authenticated;
grant execute on function public.own_media(integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Shared steps (no caller check; reached only through the checked functions below)
-- ---------------------------------------------------------------------------

-- 'ready' | 'already_visible' | 'expired' | 'deleting' | 'unavailable' | 'not_found'. Reads only.
create function beachhero_private.unhide_media_state(p_media_id uuid)
returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case
      when m.deleting_at is not null then 'deleting'
      when m.status = 'published' then 'already_visible'
      when m.status <> 'hidden' or m.expires_at is null then 'unavailable'
      when m.expires_at <= pg_catalog.now() then 'expired'
      when not beachhero_private.account_active(m.owner_id) then 'unavailable'
      else 'ready'
    end
    from public.media m where m.id = p_media_id), 'not_found');
$$;

-- The stored files of a hidden or published item that is not being deleted: its original (under the
-- live or the quarantine name) and its public copy. Object ids only, never a path or an account.
create function beachhero_private.unhide_media_file_rows(p_media_id uuid)
returns table (kind text, object_id uuid)
language sql stable security definer set search_path = '' as $$
  select 'original'::text, o.id
    from public.media m
    join storage.objects o on o.bucket_id = 'media' and o.name in (m.storage_path, m.quarantine_path)
   where m.id = p_media_id and m.status in ('hidden', 'published') and m.deleting_at is null
  union all
  select 'rendition'::text, o.id
    from public.media m
    join beachhero_private.media_renditions r on r.media_id = m.id
    join storage.objects o on o.bucket_id = 'media' and (o.id = r.object_id or o.name = r.storage_path)
   where m.id = p_media_id and m.status in ('hidden', 'published') and m.deleting_at is null;
$$;

-- The unhide itself: 'unhidden', or the state that refused it ('already_visible', 'expired',
-- 'deleting', 'unavailable', 'not_found', 'files_missing'). The caller has already moved the files
-- back and checked them on disk; this checks their registry rows. Owner lock first (shared, as the
-- other per-item steps take it), then the row, so an account deletion cannot interleave.
create function beachhero_private.finish_unhide_media_as(p_media_id uuid, p_reason text, p_moderator uuid)
returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_reason text := coalesce(nullif(pg_catalog.btrim(p_reason), ''), 'Reviewed: false flag.');
  v_owner uuid;
  v_media public.media%rowtype;
  v_state text;
  v_live text;
  v_original uuid;
begin
  if char_length(v_reason) < 3 or char_length(v_reason) > 500 then
    raise exception 'a reason of 3 to 500 characters is required' using errcode = '22023';
  end if;
  select m.owner_id into v_owner from public.media m where m.id = p_media_id;
  if not found then return 'not_found'; end if;
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(v_owner));
  select * into v_media from public.media where id = p_media_id for update;
  if not found then return 'not_found'; end if;
  v_state := beachhero_private.unhide_media_state(p_media_id);
  if v_state <> 'ready' then return v_state; end if;

  v_live := pg_catalog.regexp_replace(v_media.storage_path, '\.hidden\.([a-z0-9]+)$', '.\1');
  select o.id into v_original
    from storage.objects o
   where o.bucket_id = 'media' and o.name in (v_media.storage_path, v_media.quarantine_path)
     and (v_media.quarantine_object_id is null or o.id = v_media.quarantine_object_id)
   order by (o.name = v_media.storage_path) desc
   limit 1;
  if v_original is null then return 'files_missing'; end if;
  -- Any other file under either name means the registry is not what this item expects.
  if exists (
    select 1 from storage.objects o
     where o.bucket_id = 'media' and o.name in (v_live, v_media.quarantine_path) and o.id <> v_original
  ) then
    return 'unavailable';
  end if;
  if not exists (
    select 1 from beachhero_private.media_renditions r
      join storage.objects o on o.bucket_id = 'media' and o.id = r.object_id and o.name = r.storage_path
     where r.media_id = p_media_id
  ) then
    return 'files_missing';
  end if;

  -- Only the original's row was renamed by the hide; the public copy's name never changes.
  update storage.objects set name = v_live
   where bucket_id = 'media' and id = v_original and name is distinct from v_live;
  update public.media
     set status = 'published', storage_path = v_live, quarantine_path = null, quarantine_object_id = null,
         hidden_at = null, hidden_by = null, hidden_reason = null
   where id = p_media_id;
  insert into public.moderation_actions (media_id, media_owner_id, moderator_id, action, reason)
  values (p_media_id, v_media.owner_id, p_moderator, 'unhide_media', v_reason);
  return 'unhidden';
end;
$$;

revoke all on function beachhero_private.unhide_media_state(uuid), beachhero_private.unhide_media_file_rows(uuid),
  beachhero_private.finish_unhide_media_as(uuid, text, uuid)
  from public, anon, authenticated, service_role, beachhero_media_reader, beachhero_sweeper;

-- ---------------------------------------------------------------------------
-- 4. Moderator functions (granted to signed-in accounts, refused inside unless an active moderator)
-- ---------------------------------------------------------------------------

-- Before any file moves: 'ready' | 'already_visible' | 'expired' | 'deleting' | 'unavailable'.
create function public.unhide_media_check(p_media_id uuid)
returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  v_state text;
begin
  if auth.uid() is null or not public.is_moderator() then
    raise exception 'moderator only' using errcode = '42501';
  end if;
  v_state := beachhero_private.unhide_media_state(p_media_id);
  return case when v_state = 'not_found' then 'unavailable' else v_state end;
end;
$$;

-- The files an unhide moves back (also listed for a published item, so a repeat can repair one).
create function public.unhide_media_files(p_media_id uuid)
returns table (kind text, object_id uuid)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_moderator() then
    raise exception 'moderator only' using errcode = '42501';
  end if;
  return query select f.kind, f.object_id from beachhero_private.unhide_media_file_rows(p_media_id) f;
end;
$$;

create function public.finish_unhide_media(p_media_id uuid, p_reason text default null)
returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_result text;
begin
  if v_uid is null or not public.is_moderator() then
    raise exception 'moderator only' using errcode = '42501';
  end if;
  v_result := beachhero_private.finish_unhide_media_as(p_media_id, p_reason, v_uid);
  return case when v_result = 'not_found' then 'unavailable' else v_result end;
end;
$$;

-- Every hidden item, newest hide first, with the cursor of pending_hidden_media (hidden_at, id).
create function public.recent_hidden_media(
  p_before_hidden_at timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 51
)
returns table (
  id uuid, kind text, caption text, hidden_at timestamptz, hidden_reason text,
  expired boolean, deleting boolean, relocation_pending boolean
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_moderator() then
    raise exception 'moderator only' using errcode = '42501';
  end if;
  if (p_before_hidden_at is null) <> (p_before_id is null) then
    raise exception 'both cursor fields are required' using errcode = '22023';
  end if;
  return query
    select m.id, m.kind, m.caption, m.hidden_at, m.hidden_reason,
           coalesce(m.expires_at <= pg_catalog.now(), false), m.deleting_at is not null,
           m.quarantine_path is not null and m.storage_path <> m.quarantine_path
      from public.media m
     where m.status = 'hidden'
       and (p_before_hidden_at is null or (m.hidden_at, m.id) < (p_before_hidden_at, p_before_id))
     order by m.hidden_at desc, m.id desc
     limit least(greatest(coalesce(p_limit, 51), 1), 101);
end;
$$;

revoke all on function public.unhide_media_check(uuid), public.unhide_media_files(uuid),
  public.finish_unhide_media(uuid, text), public.recent_hidden_media(timestamptz, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.unhide_media_check(uuid), public.unhide_media_files(uuid),
  public.finish_unhide_media(uuid, text), public.recent_hidden_media(timestamptz, uuid, integer)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Operator functions (scripts/moderate-media.mts as the database owner; no grant to anyone)
-- ---------------------------------------------------------------------------

-- Candidates for an automated review: published, not being deleted, not expired, active owner, and
-- never unhidden by a person (no unhide_media audit row). Oldest publication first; cursor
-- (published_at, id). The public copy's object id and type, when a validated one exists.
create function beachhero_private.operator_published_media(
  p_limit integer default 200,
  p_after_published timestamptz default null,
  p_after_id uuid default null
)
returns table (
  media_id uuid, beach_id text, kind text, caption text, published_at timestamptz, expires_at timestamptz,
  preview_object_id uuid, preview_content_type text
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if (p_after_published is null) <> (p_after_id is null) then
    raise exception 'both cursor fields are required' using errcode = '22023';
  end if;
  return query
    select m.id, m.beach_id, m.kind, m.caption, m.published_at, m.expires_at, o.id, r.content_type
      from public.media m
      left join lateral public.published_media_rendition(m.id) r on true
      left join storage.objects o on o.bucket_id = 'media' and o.name = r.storage_path
     where m.status = 'published' and m.deleting_at is null and m.expires_at > pg_catalog.now()
       and beachhero_private.account_active(m.owner_id)
       and not exists (select 1 from public.moderation_actions a where a.media_id = m.id and a.action = 'unhide_media')
       and (p_after_published is null or (m.published_at, m.id) > (p_after_published, p_after_id))
     order by m.published_at, m.id
     -- One more than the largest page, so the caller can tell whether another page exists.
     limit least(greatest(coalesce(p_limit, 200), 1), 1001);
end;
$$;

-- Operator hide. Result 'hidden' | 'already_hidden' | 'not_found' | 'not_published' | 'expired' |
-- 'deleting' | 'previously_unhidden', with the item's beach, kind and hide fields when it is hidden.
-- Same row changes as hide_media, but no person is named: hidden_by and the audit moderator are NULL.
create function beachhero_private.operator_hide_media(
  p_media_id uuid,
  p_reason text default null,
  p_override_unhide boolean default false
)
returns table (result text, beach_id text, kind text, hidden_reason text, hidden_at timestamptz)
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_reason text := coalesce(nullif(pg_catalog.btrim(p_reason), ''), 'Not surfing related.');
  v_media public.media%rowtype;
begin
  if char_length(v_reason) < 3 or char_length(v_reason) > 500 then
    raise exception 'a reason of 3 to 500 characters is required' using errcode = '22023';
  end if;
  select * into v_media from public.media m where m.id = p_media_id for update;
  if not found then
    return query select 'not_found'::text, null::text, null::text, null::text, null::timestamptz;
    return;
  end if;
  if v_media.deleting_at is not null then
    return query select 'deleting'::text, v_media.beach_id, v_media.kind, null::text, null::timestamptz;
    return;
  end if;
  if v_media.status = 'hidden' then
    return query select 'already_hidden'::text, v_media.beach_id, v_media.kind, v_media.hidden_reason, v_media.hidden_at;
    return;
  end if;
  if v_media.status <> 'published' then
    return query select 'not_published'::text, v_media.beach_id, v_media.kind, null::text, null::timestamptz;
    return;
  end if;
  if v_media.expires_at <= pg_catalog.now() then
    return query select 'expired'::text, v_media.beach_id, v_media.kind, null::text, null::timestamptz;
    return;
  end if;
  if not coalesce(p_override_unhide, false) and exists (
    select 1 from public.moderation_actions a where a.media_id = p_media_id and a.action = 'unhide_media'
  ) then
    return query select 'previously_unhidden'::text, v_media.beach_id, v_media.kind, null::text, null::timestamptz;
    return;
  end if;

  update public.media m
     set status = 'hidden', hidden_at = pg_catalog.now(), hidden_by = null, hidden_reason = v_reason,
         quarantine_path = pg_catalog.regexp_replace(v_media.storage_path, '\.([a-z0-9]+)$', '.hidden.\1'),
         quarantine_object_id = (
           select o.id from storage.objects o
            where o.bucket_id = 'media' and o.name = v_media.storage_path
         )
   where m.id = p_media_id;
  update public.reports r
     set status = 'actioned', resolved_at = pg_catalog.now(), resolved_by = null
   where r.media_id = p_media_id and r.status = 'open';
  insert into public.moderation_actions (media_id, media_owner_id, moderator_id, action, reason)
  values (p_media_id, v_media.owner_id, null, 'hide_media', v_reason);
  return query select 'hidden'::text, v_media.beach_id, v_media.kind, v_reason, pg_catalog.now();
end;
$$;

-- As hidden_media_files and finish_hidden_media_relocation (20261208000000), for the operator.
create function beachhero_private.operator_hidden_media_files(p_media_id uuid)
returns table (kind text, object_id uuid)
language sql stable security definer set search_path = '' as $$
  select 'original'::text, o.id
    from public.media m
    join storage.objects o on o.bucket_id = 'media' and o.name in (m.storage_path, m.quarantine_path)
   where m.id = p_media_id and m.status = 'hidden' and m.deleting_at is null
  union all
  select 'rendition'::text, o.id
    from public.media m
    join beachhero_private.media_renditions r on r.media_id = m.id
    join storage.objects o on o.bucket_id = 'media' and (o.id = r.object_id or o.name = r.storage_path)
   where m.id = p_media_id and m.status = 'hidden' and m.deleting_at is null;
$$;

create function beachhero_private.operator_finish_hidden_media_relocation(p_media_id uuid)
returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_media public.media%rowtype;
begin
  select * into v_media from public.media where id = p_media_id for update;
  if not found then
    raise exception 'media not found' using errcode = 'P0002';
  end if;
  if v_media.status <> 'hidden' or v_media.quarantine_path is null then
    raise exception 'media is not hidden' using errcode = '22023';
  end if;
  if v_media.storage_path = v_media.quarantine_path then
    return 'already_revoked';
  end if;
  if exists (
    select 1 from storage.objects o
     where o.bucket_id = 'media' and o.name = v_media.quarantine_path
       and o.id is distinct from v_media.quarantine_object_id
  ) then
    raise exception 'an unexpected file is at the quarantine path' using errcode = '55000';
  end if;
  update storage.objects set name = v_media.quarantine_path
   where bucket_id = 'media' and name = v_media.storage_path
     and id is not distinct from v_media.quarantine_object_id;
  update public.media set storage_path = quarantine_path where id = p_media_id;
  return 'revoked';
end;
$$;

create function beachhero_private.operator_unhide_media_check(p_media_id uuid)
returns text
language sql stable security definer set search_path = '' as $$
  select beachhero_private.unhide_media_state(p_media_id);
$$;

create function beachhero_private.operator_unhide_media_files(p_media_id uuid)
returns table (kind text, object_id uuid)
language sql stable security definer set search_path = '' as $$
  select f.kind, f.object_id from beachhero_private.unhide_media_file_rows(p_media_id) f;
$$;

create function beachhero_private.operator_finish_unhide_media(p_media_id uuid, p_reason text default null)
returns text
language sql volatile security definer set search_path = '' as $$
  select beachhero_private.finish_unhide_media_as(p_media_id, p_reason, null);
$$;

revoke all on function
  beachhero_private.operator_published_media(integer, timestamptz, uuid),
  beachhero_private.operator_hide_media(uuid, text, boolean),
  beachhero_private.operator_hidden_media_files(uuid),
  beachhero_private.operator_finish_hidden_media_relocation(uuid),
  beachhero_private.operator_unhide_media_check(uuid),
  beachhero_private.operator_unhide_media_files(uuid),
  beachhero_private.operator_finish_unhide_media(uuid, text)
  from public, anon, authenticated, service_role, beachhero_media_reader, beachhero_sweeper;
