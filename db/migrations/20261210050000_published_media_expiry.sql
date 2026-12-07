-- Published photos and clips are deleted automatically a fixed number of days after publication
-- (default 30), to bound storage. Three parts:
--
--   1. public.media.expires_at, stamped once when published_at is first set: the next midnight in
--      Costa Rica after published_at + the retention. An app role can never set, shorten or remove it.
--   2. A read-side gate: from expires_at on, the item leaves every public surface at once (detail,
--      delivery, gallery, rankings, Shakas, reports), whether or not the job has run.
--   3. beachhero_private.expire_media_* for the operator timer (beachhero_sweeper only): the same
--      step order as the owner's own deletion (mark, remove each file then its registry row, drop the
--      row only once no file remains). Every step re-checks the due rule, which includes a 29-day
--      floor on the publication age, so a clock or timezone bug in the job cannot delete young media.
--
-- All guard comparisons use hour intervals, which are absolute, so the answer never depends on the
-- session time zone.

-- ---------------------------------------------------------------------------
-- 1. Retention setting and the expires_at column
-- ---------------------------------------------------------------------------
alter table beachhero_private.upload_limits
  add column published_retention_days integer not null default 30
    check (published_retention_days between 30 and 365);

alter table public.media add column expires_at timestamptz;

-- The end of the Costa Rica calendar day on which p_published + p_days falls. Computed in local
-- Costa Rica time (no DST), so the session time zone cannot shift it.
create function beachhero_private.published_expiry(p_published timestamptz, p_days integer)
returns timestamptz language sql stable set search_path = '' as $$
  select (pg_catalog.date_trunc('day',
            (p_published at time zone 'America/Costa_Rica') + pg_catalog.make_interval(days => p_days))
          + interval '1 day') at time zone 'America/Costa_Rica';
$$;
revoke all on function beachhero_private.published_expiry(timestamptz, integer) from public, anon, authenticated;

-- Existing published and hidden rows: their own date, but never sooner than 7 days from now, so the
-- first run after this migration deletes nothing. updated_at is left alone.
alter table public.media disable trigger media_before_write;
do $$
declare
  v_count bigint;
begin
  update public.media
     set expires_at = greatest(beachhero_private.published_expiry(published_at, 30), pg_catalog.now() + interval '168 hours')
   where published_at is not null;
  get diagnostics v_count = row_count;
  raise notice 'published media expiry: % existing row(s) stamped', v_count;
end $$;
alter table public.media enable trigger media_before_write;

alter table public.media
  add constraint media_expires_with_publication check ((published_at is null) = (expires_at is null)),
  add constraint media_expiry_floor check (expires_at is null or expires_at >= published_at + interval '696 hours');

create index media_expiry_due_idx on public.media (expires_at) where expires_at is not null;

-- Stamps expires_at the first time published_at is set, through any path (the publisher, the legacy
-- backfill, a direct insert). The value is the Costa Rica rounding of published_at + the retention,
-- and at least 7 days from now (that floor only matters for a row that arrives already old, such as
-- an import). Afterwards nobody but a superuser session (the operator at the console, a restore, the
-- test harness) may move it earlier or clear it; app logins have no column privilege either.
create function beachhero_private.media_expiry_stamp() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_operator boolean := coalesce((select r.rolsuper from pg_catalog.pg_roles r where r.rolname = session_user), false);
  v_days integer;
begin
  if new.published_at is null then
    new.expires_at := null;
    return new;
  end if;
  if tg_op = 'UPDATE' and old.expires_at is not null then
    if (new.expires_at is null or new.expires_at < old.expires_at) and not v_operator then
      raise exception 'the expiry date cannot be removed or brought forward' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.expires_at is not null and v_operator then
    return new;
  end if;
  select l.published_retention_days into v_days from beachhero_private.upload_limits l;
  new.expires_at := greatest(beachhero_private.published_expiry(new.published_at, coalesce(v_days, 30)),
                             pg_catalog.now() + interval '168 hours');
  return new;
end;
$$;
revoke all on function beachhero_private.media_expiry_stamp() from public, anon, authenticated;
create trigger media_expiry_stamp before insert or update of published_at, expires_at on public.media
  for each row execute function beachhero_private.media_expiry_stamp();

-- Not sensitive: every visitor may read the date that is shown on the page.
grant select (expires_at) on table public.media to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Read-side gate
-- ---------------------------------------------------------------------------
-- Feeds media_public_ready, the media_select_published policy, the gallery, latest captures,
-- profile feeds and credits, the weekly and 12-hour rankings and media_delivery_path_is_published.
create or replace function public.published_media_rendition(p_media_id uuid)
returns table (storage_path text, content_type text, byte_size bigint, revision text)
language sql stable security definer set search_path = '' as $$
  select r.storage_path, r.content_type, r.byte_size, r.revision
    from beachhero_private.media_renditions r
    join public.media m on m.id = r.media_id
    join storage.objects o on o.bucket_id = 'media' and o.name = r.storage_path
      and o.id = r.object_id and o.version = r.revision
      and o.archived_at is null and not coalesce(o.is_delete_marker, false)
    where r.media_id = p_media_id and m.status = 'published' and m.deleting_at is null
      and m.expires_at > pg_catalog.now()
      and beachhero_private.valid_media_object(m.kind, r.content_type, o.metadata)
      and (o.metadata->>'size')::bigint = r.byte_size;
$$;

-- An expired item is not "being prepared": it answers nothing, like a deleted one.
create or replace function public.media_delivery_target(p_media_id uuid)
returns table (state text, delivery_key uuid, kind text, content_type text, byte_length bigint, revision text, audience text, private_path text)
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
    and m.expires_at > pg_catalog.now()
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

create or replace function public.capture_shakas(p_media_id uuid)
returns table (shaka_count bigint, viewer_has_shaka boolean)
language sql stable security definer set search_path = '' as $$
  select count(r.media_id), coalesce(bool_or(r.account_id = auth.uid()), false)
  from public.media m
  left join beachhero_private.shaka_reactions r on r.media_id = m.id
  where m.id = p_media_id and m.status = 'published' and m.deleting_at is null
    and m.expires_at > pg_catalog.now()
    and public.media_public_ready(m.id)
  group by m.id;
$$;

create or replace function public.set_capture_shaka(p_media_id uuid, p_active boolean)
returns table (shaka_count bigint, viewer_has_shaka boolean)
language plpgsql security definer set search_path = '' as $$
declare
  v_account uuid := auth.uid();
begin
  if p_media_id is null or p_active is null then
    raise exception 'Capture and desired Shaka state are required' using errcode = '22023';
  end if;
  if v_account is null then
    raise exception 'Active account required' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(public.media_owner_lock_key(v_account));
  if not beachhero_private.account_active(v_account) then
    raise exception 'Active account required' using errcode = '42501';
  end if;
  perform 1 from public.media m
    where m.id = p_media_id and m.status = 'published' and m.deleting_at is null
      and m.expires_at > pg_catalog.now()
    for share;
  if not found then return; end if;
  if p_active then
    -- Unready (legacy or damaged copy): nothing is recorded, as for an unknown id.
    if not public.media_public_ready(p_media_id) then return; end if;
    insert into beachhero_private.shaka_reactions (account_id, media_id)
    values (v_account, p_media_id)
    on conflict (account_id, media_id) do nothing;
  else
    delete from beachhero_private.shaka_reactions r
      where r.account_id = v_account and r.media_id = p_media_id;
  end if;
  return query select * from public.capture_shakas(p_media_id);
end;
$$;

-- A signed-in non-owner learns nothing about an expired id; the owner and moderators still do.
create or replace function public.media_viewer_state(p_media_id uuid)
returns table (is_owner boolean, hidden_reason text)
language sql stable security definer set search_path = '' as $$
  select (m.owner_id = auth.uid()),
         case when m.owner_id = auth.uid() or public.is_moderator() then m.hidden_reason end
  from public.media m
  where m.id = p_media_id and auth.uid() is not null and beachhero_private.account_active(auth.uid())
    and (
      (m.status = 'published' and m.deleting_at is null and m.expires_at > pg_catalog.now())
      or m.owner_id = auth.uid()
      or public.is_moderator()
    );
$$;

create or replace function public.media_is_reportable(p_media_id uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.media m
    where m.id = p_media_id and m.status = 'published' and m.deleting_at is null
      and m.expires_at > pg_catalog.now()
      and m.owner_id <> auth.uid()
  );
$$;

-- The owner's list carries the date and whether it has passed (by the database clock).
drop function public.own_media(integer);
create function public.own_media(p_limit integer default 200)
returns table (
  id uuid, beach_id text, beach_name text, captured_on date, kind text, caption text,
  status text, deleting_at timestamptz, created_at timestamptz, expires_at timestamptz, expired boolean
)
language sql stable security definer set search_path = '' as $$
  select m.id, m.beach_id, b.name, m.captured_on, m.kind, m.caption, m.status, m.deleting_at, m.created_at,
         m.expires_at, coalesce(m.expires_at <= pg_catalog.now(), false)
  from public.media m join public.beaches b on b.id = m.beach_id
  where m.owner_id = auth.uid() and beachhero_private.account_active(auth.uid())
  order by m.created_at desc
  limit least(greatest(coalesce(p_limit, 200), 1), 200);
$$;
revoke all on function public.own_media(integer) from public, anon, authenticated;
grant execute on function public.own_media(integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. The expiry job (operator timer, login bh_sweep)
-- ---------------------------------------------------------------------------
-- The due rule, in one place: published or hidden, past its date, and published at least 29 days ago
-- whatever expires_at says.
create function beachhero_private.media_expiry_due(p_status text, p_published timestamptz, p_expires timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(p_status in ('published', 'hidden')
    and p_expires <= pg_catalog.now()
    and p_published <= pg_catalog.now() - interval '696 hours', false);
$$;

-- Oldest first. Includes items a previous run marked but did not finish. Ids, dates and the kinds of
-- file still registered; never a path, caption or account. The optional cursor (the expires_at and id
-- of the last item seen) lets one run walk the whole due set in batches, past items that failed.
create function beachhero_private.due_published_media(p_limit integer default 50,
  p_after_expires timestamptz default null, p_after_id uuid default null)
returns table (media_id uuid, published_at timestamptz, expires_at timestamptz, file_kinds text[])
language sql stable security definer set search_path = '' as $$
  select m.id, m.published_at, m.expires_at,
    array(select f.kind from (
      select 'original'::text as kind from storage.objects o
        where o.bucket_id = 'media' and o.name in (m.storage_path, m.quarantine_path)
      union all
      select 'rendition' from beachhero_private.media_renditions r
        join storage.objects o on o.bucket_id = 'media' and (o.id = r.object_id or o.name = r.storage_path)
       where r.media_id = m.id) f order by f.kind)
  from public.media m
  where m.expires_at <= pg_catalog.now()
    and beachhero_private.media_expiry_due(m.status, m.published_at, m.expires_at)
    and (p_after_expires is null or (m.expires_at, m.id) > (p_after_expires, coalesce(p_after_id, '00000000-0000-0000-0000-000000000000'::uuid)))
  order by m.expires_at, m.id
  limit greatest(1, least(coalesce(p_limit, 50), 500));
$$;

-- Counts only, for the job's tripwire and its overdue alarm: due now, all published and hidden items,
-- and due items whose date passed more than 36 hours ago (the promise on the page is already broken). 36 hours,
-- not 24: the daily run lands up to ~23 hours after a Costa Rica midnight on a UTC host, so a late run must not alarm.
create function beachhero_private.expiry_overview()
returns table (due bigint, total bigint, overdue bigint)
language sql stable security definer set search_path = '' as $$
  select count(*) filter (where beachhero_private.media_expiry_due(m.status, m.published_at, m.expires_at)),
         count(*) filter (where m.status in ('published', 'hidden')),
         count(*) filter (where beachhero_private.media_expiry_due(m.status, m.published_at, m.expires_at)
                            and m.expires_at <= pg_catalog.now() - interval '36 hours')
  from public.media m;
$$;

-- 'marked' (the item now leaves every view), 'skip' (not due) or 'gone'. Owner lock first, then the
-- row, the same order as the owner's own deletion.
create function beachhero_private.expire_media_begin(p_media_id uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_owner uuid;
  v_media public.media%rowtype;
begin
  select m.owner_id into v_owner from public.media m where m.id = p_media_id;
  if not found then return 'gone'; end if;
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(v_owner));
  select * into v_media from public.media where id = p_media_id for update;
  if not found then return 'gone'; end if;
  if not beachhero_private.media_expiry_due(v_media.status, v_media.published_at, v_media.expires_at) then
    return 'skip';
  end if;
  if v_media.deleting_at is null then
    update public.media set deleting_at = pg_catalog.now() where id = p_media_id;
  end if;
  return 'marked';
end;
$$;

-- The stored files of a marked, due item: the original (live or quarantined name) and the rendition.
create function beachhero_private.expire_media_files(p_media_id uuid)
returns table (kind text, object_id uuid) language sql stable security definer set search_path = '' as $$
  select 'original'::text, o.id
    from public.media m
    join storage.objects o on o.bucket_id = 'media' and o.name in (m.storage_path, m.quarantine_path)
   where m.id = p_media_id and m.deleting_at is not null
     and beachhero_private.media_expiry_due(m.status, m.published_at, m.expires_at)
  union all
  select 'rendition'::text, o.id
    from public.media m
    join beachhero_private.media_renditions r on r.media_id = m.id
    join storage.objects o on o.bucket_id = 'media' and (o.id = r.object_id or o.name = r.storage_path)
   where m.id = p_media_id and m.deleting_at is not null
     and beachhero_private.media_expiry_due(m.status, m.published_at, m.expires_at);
$$;

-- 'removed' | 'absent' (registry row already gone) | 'gone' (the item itself is gone: someone else,
-- such as the owner or an account deletion, finished first).
create function beachhero_private.expire_media_file_removed(p_media_id uuid, p_object_id uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_media public.media%rowtype;
  v_removed integer;
begin
  select * into v_media from public.media where id = p_media_id;
  if not found then return 'gone'; end if;
  if v_media.deleting_at is null
     or not beachhero_private.media_expiry_due(v_media.status, v_media.published_at, v_media.expires_at) then
    raise exception 'media not being expired' using errcode = 'P0002';
  end if;
  delete from storage.objects o
   where o.id = p_object_id and o.bucket_id = 'media'
     and (o.name in (select m.storage_path from public.media m where m.id = p_media_id
                     union select m.quarantine_path from public.media m where m.id = p_media_id
                     union select r.storage_path from beachhero_private.media_renditions r where r.media_id = p_media_id)
          or o.id in (select r.object_id from beachhero_private.media_renditions r where r.media_id = p_media_id));
  get diagnostics v_removed = row_count;
  return case when v_removed > 0 then 'removed' else 'absent' end;
end;
$$;

-- 'expired' | 'gone'. Refuses while any stored file of the item is still registered. Cascades remove
-- its rendition row, clip verification, Shakas and reports; moderation_actions keeps its audit rows.
create function beachhero_private.expire_media_finish(p_media_id uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_owner uuid;
  v_media public.media%rowtype;
begin
  select m.owner_id into v_owner from public.media m where m.id = p_media_id;
  if not found then return 'gone'; end if;
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(v_owner));
  select * into v_media from public.media where id = p_media_id for update;
  if not found then return 'gone'; end if;
  if v_media.deleting_at is null
     or not beachhero_private.media_expiry_due(v_media.status, v_media.published_at, v_media.expires_at) then
    raise exception 'media not being expired' using errcode = '55000';
  end if;
  if exists (select 1 from storage.objects o where o.bucket_id = 'media'
               and (o.name in (v_media.storage_path, v_media.quarantine_path)
                    or o.name in (select r.storage_path from beachhero_private.media_renditions r where r.media_id = p_media_id)
                    or o.id in (select r.object_id from beachhero_private.media_renditions r where r.media_id = p_media_id))) then
    raise exception 'the stored file still exists' using errcode = '55000';
  end if;
  delete from public.media where id = p_media_id;
  return 'expired';
end;
$$;

revoke all on function
  beachhero_private.media_expiry_due(text, timestamptz, timestamptz),
  beachhero_private.due_published_media(integer, timestamptz, uuid), beachhero_private.expiry_overview(),
  beachhero_private.expire_media_begin(uuid), beachhero_private.expire_media_files(uuid),
  beachhero_private.expire_media_file_removed(uuid, uuid), beachhero_private.expire_media_finish(uuid)
  from public, anon, authenticated, beachhero_media_reader;
grant execute on function
  beachhero_private.due_published_media(integer, timestamptz, uuid), beachhero_private.expiry_overview(),
  beachhero_private.expire_media_begin(uuid), beachhero_private.expire_media_files(uuid),
  beachhero_private.expire_media_file_removed(uuid, uuid), beachhero_private.expire_media_finish(uuid)
  to beachhero_sweeper;
