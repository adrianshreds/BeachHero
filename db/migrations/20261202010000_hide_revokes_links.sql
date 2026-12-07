-- TES-3: a completed moderator hide revokes every link issued before it.
--
-- A Storage signed URL is a token bound to one object path. Storage checks the
-- token and that an object exists at that path, never the caller's policies,
-- so a link minted while the media was public (by anyone who could read it)
-- kept working after a hide until it expired. Hiding therefore now finishes by
-- moving the bytes to a new path:
--
--   1. hide_media: status becomes hidden at once (every policy-checked read
--      stops) and the row records its quarantine path and the Storage object
--      it must move.
--   2. The moderator's session moves that object through the Storage API. The
--      UPDATE policy below allows exactly that one move: this object id, from
--      the current path to the recorded quarantine path.
--   3. finish_hidden_media_relocation: the database confirms nothing is left at
--      the old path, then points storage_path at the quarantine path. Only then
--      is the hide complete; until then the moderator is told old links may
--      still work and can retry.
--
-- The quarantine path is readable by moderators only. Signing a new link needs
-- read access, so neither the owner nor anyone else can mint one for it.

alter table public.media
  add column quarantine_path text unique,
  add column quarantine_object_id uuid;

alter table public.media drop constraint media_storage_path_shape;
alter table public.media add constraint media_storage_path_shape check (
  storage_path ~ ('^' || owner_id::text || '/' || id::text || '(\.hidden)?\.(jpg|png|webp|mp4|webm|mov)$')
  -- The .hidden. form is only ever reached by completing a relocation.
  and (storage_path !~ '\.hidden\.' or storage_path = quarantine_path)
);
alter table public.media add constraint media_quarantine_path_shape check (
  quarantine_path is null
  or (
    status = 'hidden'
    and quarantine_path ~ ('^' || owner_id::text || '/' || id::text || '\.hidden\.(jpg|png|webp|mp4|webm|mov)$')
  )
);

-- Unchanged checks and audit; additionally records where the bytes must move.
create or replace function public.hide_media(p_media_id uuid, p_reason text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_media public.media%rowtype;
begin
  if v_uid is null or not public.is_moderator() then
    raise exception 'moderator only' using errcode = '42501';
  end if;
  if char_length(v_reason) < 3 or char_length(v_reason) > 500 then
    raise exception 'a reason of 3 to 500 characters is required' using errcode = '22023';
  end if;

  select * into v_media from public.media where id = p_media_id for update;
  if not found then
    raise exception 'media not found' using errcode = 'P0002';
  end if;
  if v_media.status = 'hidden' then
    return 'already_hidden';
  elsif v_media.status <> 'published' then
    raise exception 'only published media can be hidden' using errcode = '22023';
  end if;

  update public.media
     set status = 'hidden', hidden_at = now(), hidden_by = v_uid, hidden_reason = v_reason,
         quarantine_path = regexp_replace(v_media.storage_path, '\.([a-z0-9]+)$', '.hidden.\1'),
         quarantine_object_id = (
           select o.id from storage.objects o
            where o.bucket_id = 'media' and o.name = v_media.storage_path
         )
   where id = p_media_id;

  update public.reports
     set status = 'actioned', resolved_at = now(), resolved_by = v_uid
   where media_id = p_media_id and status = 'open';

  insert into public.moderation_actions (media_id, media_owner_id, moderator_id, action, reason)
  values (p_media_id, v_media.owner_id, v_uid, 'hide_media', v_reason);
  return 'hidden';
end;
$$;

-- Moderator only. One row (from_path, to_path) while the bytes still have to
-- move; no row once the hide is complete.
create function public.hidden_media_relocation(p_media_id uuid)
returns table (from_path text, to_path text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_moderator() then
    raise exception 'moderator only' using errcode = '42501';
  end if;
  return query
    select m.storage_path, m.quarantine_path from public.media m
     where m.id = p_media_id and m.status = 'hidden'
       and m.quarantine_path is not null and m.storage_path <> m.quarantine_path;
end;
$$;

-- Moderator only, idempotent. Completes the hide once no object is left at the
-- old path (moved by the moderator, or removed by an owner deleting the item).
-- Refuses while old links could still resolve.
create function public.finish_hidden_media_relocation(p_media_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_media public.media%rowtype;
begin
  if auth.uid() is null or not public.is_moderator() then
    raise exception 'moderator only' using errcode = '42501';
  end if;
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
     where o.bucket_id = 'media' and o.name = v_media.storage_path
  ) then
    raise exception 'the file is still at its old path, so earlier links still work'
      using errcode = '55000';
  end if;
  if exists (
    select 1 from storage.objects o
     where o.bucket_id = 'media' and o.name = v_media.quarantine_path
       and o.id is distinct from v_media.quarantine_object_id
  ) then
    raise exception 'an unexpected file is at the quarantine path' using errcode = '55000';
  end if;
  update public.media set storage_path = quarantine_path where id = p_media_id;
  return 'revoked';
end;
$$;

-- Storage UPDATE policy predicate for the one allowed move. USING sees the row
-- at its old path, WITH CHECK the same row (same id) at the quarantine path.
create function public.media_object_relocatable(p_object_id uuid, p_name text, p_to_quarantine boolean)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_moderator()
    and exists (
      select 1 from public.media m
       where m.status = 'hidden'
         and m.quarantine_object_id = p_object_id
         and m.storage_path <> m.quarantine_path
         and p_name = case when p_to_quarantine then m.quarantine_path else m.storage_path end
    );
$$;

-- An object at a quarantine path is never a stray, so the owner cannot treat
-- it as one; once the owner starts deleting the item it is theirs to remove.
create or replace function public.media_object_deletable(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and split_part(p_name, '/', 1) = auth.uid()::text
    and not exists (
      select 1 from public.media m
      where (m.storage_path = p_name or m.quarantine_path = p_name)
        and m.deleting_at is null
    );
$$;

-- Read access is also what lets a caller mint a signed link, so:
--   * moderators may read a hidden item's bytes at either path;
--   * an owner deleting a hidden item gets the read access Storage's
--     DELETE ... RETURNING needs only on the Storage API's DELETE requests,
--     never on a download or a signing request.
create or replace function public.media_object_readable(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    exists (
      select 1 from public.media m
      where m.storage_path = p_name
        and m.deleting_at is null
        and (
          m.status = 'published'
          or public.is_moderator()
          or (m.owner_id = auth.uid() and m.status <> 'hidden')
        )
    )
    or (
      public.is_moderator()
      and exists (
        select 1 from public.media m
        where m.quarantine_path = p_name and m.deleting_at is null
      )
    )
    or (
      public.media_object_deletable(p_name)
      and (
        current_setting('request.method', true) = 'DELETE'
        or not exists (
          select 1 from public.media m
          where (m.storage_path = p_name or m.quarantine_path = p_name) and m.status = 'hidden'
        )
      )
    );
$$;

-- Returns wherever the bytes are now, so a retry after a concurrent move
-- removes the right object.
create or replace function public.begin_media_deletion(p_media_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_media public.media%rowtype;
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  select * into v_media from public.media where id = p_media_id for update;
  if not found or v_media.owner_id <> v_uid then
    raise exception 'media not found' using errcode = 'P0002';
  end if;
  if v_media.deleting_at is null then
    update public.media set deleting_at = now() where id = p_media_id;
  end if;
  if v_media.quarantine_path is not null and exists (
    select 1 from storage.objects o
     where o.bucket_id = 'media' and o.name = v_media.quarantine_path
  ) then
    return v_media.quarantine_path;
  end if;
  return v_media.storage_path;
end;
$$;

create or replace function public.finish_media_deletion(p_media_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_media public.media%rowtype;
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  select * into v_media from public.media where id = p_media_id for update;
  if not found then
    return 'already_deleted';
  end if;
  if v_media.owner_id <> v_uid then
    raise exception 'media not found' using errcode = 'P0002';
  end if;
  if v_media.deleting_at is null then
    raise exception 'deletion was not started' using errcode = '55000';
  end if;
  if exists (
    select 1 from storage.objects o
    where o.bucket_id = 'media'
      and (o.name = v_media.storage_path or o.name = v_media.quarantine_path)
  ) then
    raise exception 'the stored file still exists' using errcode = '55000';
  end if;
  delete from public.media where id = p_media_id;
  return 'deleted';
end;
$$;

revoke all on function
  public.hidden_media_relocation(uuid),
  public.finish_hidden_media_relocation(uuid),
  public.media_object_relocatable(uuid, text, boolean)
  from public, anon, authenticated;
grant execute on function public.hidden_media_relocation(uuid) to authenticated;
grant execute on function public.finish_hidden_media_relocation(uuid) to authenticated;
grant execute on function public.media_object_relocatable(uuid, text, boolean) to authenticated;

-- The only UPDATE on media objects: a moderator moving a hidden item's bytes
-- to its quarantine path. Owners still cannot replace or rename bytes.
create policy media_objects_relocate_hidden on storage.objects
  for update to authenticated
  using (bucket_id = 'media' and public.media_object_relocatable(id, name, false))
  with check (bucket_id = 'media' and public.media_object_relocatable(id, name, true));
