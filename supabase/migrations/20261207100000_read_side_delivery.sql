-- HERO-3: read-side delivery.
--
-- 1. Non-owner API reads stop exposing the photographer's stable account id and
--    the original Storage object path. Both used to be readable by every
--    signed-in visitor: the media table granted SELECT on every column to
--    `authenticated` (owner_id, storage_path, quarantine_path, hidden_by ...)
--    for any published row, and media_content_path() returned the object path,
--    which starts with the owner's account id. Credit stays an explicit, opt-in
--    public-profile feature (capture_profile_credit / public_profile), which
--    never returns an account id.
-- 2. Public delivery never serves the original. A published capture is
--    delivered only from its validated published rendition
--    (public.published_media_rendition, 20261206120000). Delivery takes two
--    server-side lookups instead of a path:
--      media_delivery_target(): evaluated as the visitor (anon or signed in).
--        Returns state 'ready' with an opaque delivery key, content type,
--        validated length and revision, or state 'preparing' for a published
--        capture that has no rendition yet. Hidden, deleted and unknown ids
--        return no row at all, so they cannot be told apart. An object path is
--        returned only to the owner of a draft and to moderators.
--      published_media_rendition(): executable by the server-only reader role
--        alone (published_media_rendition, 20261206120000). It re-checks
--        eligibility on every request, so a hide, a deletion or a replaced
--        rendition ends delivery on the next request.
--
-- Bytes already delivered to a client, browser cache or intermediary cannot be
-- recalled; see README "Hiding and links already delivered".

-- ---------------------------------------------------------------------------
-- Column privileges for signed-in visitors: the same public columns anon has.
-- Owner and moderator needs are served by the functions below.
-- ---------------------------------------------------------------------------
revoke select on table public.media from authenticated;
grant select (id, beach_id, captured_on, kind, content_type, byte_size, caption, status, published_at, deleting_at)
  on table public.media to authenticated;

-- ---------------------------------------------------------------------------
-- Owner and moderator reads that need the withheld columns.
-- ---------------------------------------------------------------------------
create function public.own_media(p_limit integer default 200)
returns table (
  id uuid, beach_id text, beach_name text, captured_on date, kind text, caption text,
  status text, deleting_at timestamptz, created_at timestamptz
)
language sql stable security definer set search_path = '' as $$
  select m.id, m.beach_id, b.name, m.captured_on, m.kind, m.caption, m.status, m.deleting_at, m.created_at
  from public.media m join public.beaches b on b.id = m.beach_id
  where m.owner_id = auth.uid() and beachhero_private.account_active(auth.uid())
  order by m.created_at desc
  limit least(greatest(coalesce(p_limit, 200), 1), 200);
$$;

-- The caller's own draft or published row, for resumable uploads.
create function public.own_media_upload(p_media_id uuid)
returns table (storage_path text, content_type text, status text, deleting_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select m.storage_path, m.content_type, m.status, m.deleting_at
  from public.media m
  where m.id = p_media_id and m.owner_id = auth.uid() and beachhero_private.account_active(auth.uid());
$$;

-- Whether the viewer owns an item they can see, and the moderation reason for
-- the two audiences entitled to read it.
create function public.media_viewer_state(p_media_id uuid)
returns table (is_owner boolean, hidden_reason text)
language sql stable security definer set search_path = '' as $$
  select (m.owner_id = auth.uid()),
         case when m.owner_id = auth.uid() or public.is_moderator() then m.hidden_reason end
  from public.media m
  where m.id = p_media_id and auth.uid() is not null and beachhero_private.account_active(auth.uid())
    and (
      (m.status = 'published' and m.deleting_at is null)
      or m.owner_id = auth.uid()
      or public.is_moderator()
    );
$$;

-- ---------------------------------------------------------------------------
-- Delivery lookup, evaluated as the visitor.
-- ---------------------------------------------------------------------------
create function public.media_delivery_target(p_media_id uuid)
returns table (
  state text, delivery_key uuid, kind text, content_type text, byte_length bigint,
  revision text, audience text, private_path text
)
language sql stable security definer set search_path = '' as $$
  -- Published: only the validated rendition is deliverable, for every viewer
  -- including the owner and moderators. Without one the capture is awaiting a
  -- safe rendition and the original is never a fallback.
  select case when r.storage_path is null then 'preparing' else 'ready' end,
         o.id, m.kind, r.content_type, r.byte_size, r.revision, 'public', null::text
  from public.media m
  left join lateral public.published_media_rendition(m.id) r on true
  left join storage.objects o on o.bucket_id = 'media' and o.name = r.storage_path
  where m.id = p_media_id and m.status = 'published' and m.deleting_at is null
  union all
  -- The owner of a draft and moderators of drafts and hidden items read the
  -- stored object itself, as media_object_readable already allows.
  select 'ready', o.id, m.kind, m.content_type, (o.metadata->>'size')::bigint, o.version,
         case when m.owner_id = auth.uid() then 'owner' else 'moderator' end, m.storage_path
  from public.media m
  join storage.objects o on o.bucket_id = 'media' and o.name = m.storage_path
  where m.id = p_media_id and m.deleting_at is null and m.status <> 'published'
    and nullif(o.version, '') is not null and (o.metadata->>'size') ~ '^[1-9][0-9]{0,17}$'
    and auth.uid() is not null and beachhero_private.account_active(auth.uid())
    and ((m.status = 'draft' and m.owner_id = auth.uid())
      or (m.status in ('draft', 'hidden') and public.is_moderator()));
$$;

-- The moderator's pending-relocation queue read storage_path and quarantine_path as the
-- caller. Signed-in visitors can no longer select those columns, so it now runs with the
-- function owner's rights. The moderator check and every returned column are unchanged.
create or replace function public.pending_hidden_media(
  p_before_hidden_at timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 51
)
returns table (id uuid, kind text, caption text, hidden_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_moderator() then
    raise exception 'moderator only' using errcode = '42501';
  end if;
  if (p_before_hidden_at is null) <> (p_before_id is null) then
    raise exception 'both cursor fields are required' using errcode = '22023';
  end if;

  return query
    select m.id, m.kind, m.caption, m.hidden_at
      from public.media m
     where m.status = 'hidden'
       and m.deleting_at is null
       and m.quarantine_path is not null
       and m.storage_path <> m.quarantine_path
       and (p_before_hidden_at is null or (m.hidden_at, m.id) < (p_before_hidden_at, p_before_id))
     order by m.hidden_at desc, m.id desc
     limit least(greatest(coalesce(p_limit, 51), 1), 101);
end;
$$;

drop function public.media_content_path(uuid);

revoke all on function
  public.own_media(integer), public.own_media_upload(uuid), public.media_viewer_state(uuid),
  public.media_delivery_target(uuid)
  from public, anon, authenticated;
grant execute on function public.own_media(integer), public.own_media_upload(uuid),
  public.media_viewer_state(uuid) to authenticated;
grant execute on function public.media_delivery_target(uuid) to anon, authenticated;
