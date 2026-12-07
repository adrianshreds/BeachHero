-- Abuse limits for public sign-up. Everything here is enforced in the database, so no code path
-- can skip it.
--
--   1. Upload limits per account: how many unpublished drafts, how many bytes they may hold, how many
--      original bytes the account may store in all. One row, tuned by the operator with SQL.
--   2. Draft expiry for the operator's timer (beachhero_sweeper only): a draft nobody published is
--      deleted, file and rows, once it is older than the window the timer passes (at least 1 hour).
--   3. Publication limits per account (one attempt at a time, an hourly cap, a cooldown for media that
--      failed for good), so one account cannot hold the single publication slot with junk.

create table beachhero_private.upload_limits (
  singleton boolean primary key default true check (singleton),
  max_drafts integer not null check (max_drafts between 1 and 100),
  max_draft_bytes bigint not null check (max_draft_bytes >= 150000000),
  max_account_bytes bigint not null check (max_account_bytes >= max_draft_bytes)
);
insert into beachhero_private.upload_limits values (true, 5, 450000000, 3000000000);
revoke all on beachhero_private.upload_limits from public, anon, authenticated, beachhero_media_reader;

create function beachhero_private.object_size(p_metadata jsonb)
returns bigint language sql immutable set search_path = '' as $$
  select case when p_metadata->>'size' ~ '^[0-9]{1,12}$' then (p_metadata->>'size')::bigint else 0 end;
$$;
revoke all on function beachhero_private.object_size(jsonb) from public, anon, authenticated;

create function beachhero_private.upload_lock_key(p_owner uuid)
returns bigint language sql immutable set search_path = '' as $$
  select pg_catalog.hashtextextended('beachhero.upload_quota:' || p_owner::text, 0);
$$;
revoke all on function beachhero_private.upload_lock_key(uuid) from public, anon, authenticated;

-- 'ok' | 'exists' | 'draft_bytes' | 'account_bytes'. Serialised per owner, so two uploads cannot both
-- pass a check that only one fits.
create function beachhero_private.upload_admission(p_owner uuid, p_path text, p_size bigint)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_limits beachhero_private.upload_limits%rowtype;
  v_draft boolean;
  v_draft_bytes bigint;
  v_account_bytes bigint;
begin
  perform pg_catalog.pg_advisory_xact_lock(beachhero_private.upload_lock_key(p_owner));
  select * into v_limits from beachhero_private.upload_limits;
  if exists (select 1 from storage.objects where bucket_id = 'media' and name = p_path) then
    return 'exists';
  end if;
  select exists (select 1 from public.media m where m.storage_path = p_path and m.owner_id = p_owner
                  and m.status = 'draft' and m.deleting_at is null) into v_draft;
  select coalesce(sum(beachhero_private.object_size(o.metadata)), 0) into v_draft_bytes
    from public.media m join storage.objects o on o.bucket_id = 'media' and o.name = m.storage_path
   where m.owner_id = p_owner and m.status = 'draft' and m.deleting_at is null;
  select coalesce(sum(beachhero_private.object_size(o.metadata)), 0) into v_account_bytes
    from storage.objects o
   where o.bucket_id = 'media' and o.name like p_owner::text || '/%' and o.name not like '%/rendition-%';
  if v_draft and v_draft_bytes + p_size > v_limits.max_draft_bytes then return 'draft_bytes'; end if;
  if v_account_bytes + p_size > v_limits.max_account_bytes then return 'account_bytes'; end if;
  return 'ok';
end;
$$;
revoke all on function beachhero_private.upload_admission(uuid, text, bigint) from public, anon, authenticated;

-- The courtesy check the upload route runs BEFORE it writes a byte: a draft that already has its file
-- (the second PUT) or one that would break a limit is refused without reading the body.
create function public.upload_admission(p_media_id uuid, p_size bigint)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_path text;
begin
  if v_uid is null then raise exception 'sign in required' using errcode = '28000'; end if;
  if p_size is null or p_size < 1 then raise exception 'size required' using errcode = '22023'; end if;
  select storage_path into v_path from public.media
   where id = p_media_id and owner_id = v_uid and status = 'draft' and deleting_at is null;
  if not found then return 'not_found'; end if;
  return beachhero_private.upload_admission(v_uid, v_path, p_size);
end;
$$;
revoke all on function public.upload_admission(uuid, bigint) from public, anon, authenticated;
grant execute on function public.upload_admission(uuid, bigint) to authenticated;

-- The enforcing triggers: a refused row writes nothing (53400, configuration_limit_exceeded).
create function public.media_draft_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_max integer;
begin
  if new.status <> 'draft' then return new; end if;
  perform pg_catalog.pg_advisory_xact_lock(beachhero_private.upload_lock_key(new.owner_id));
  select max_drafts into v_max from beachhero_private.upload_limits;
  if (select count(*) from public.media m
       where m.owner_id = new.owner_id and m.status = 'draft' and m.deleting_at is null) >= v_max then
    raise exception 'draft limit reached' using errcode = '53400';
  end if;
  return new;
end;
$$;
revoke all on function public.media_draft_limit() from public, anon, authenticated;
create trigger media_draft_limit before insert on public.media
  for each row execute function public.media_draft_limit();

create function beachhero_private.enforce_upload_quota() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_result text;
begin
  if new.bucket_id <> 'media' or new.name !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
     or new.name like '%/rendition-%' then
    return new;
  end if;
  v_result := beachhero_private.upload_admission(split_part(new.name, '/', 1)::uuid, new.name,
    beachhero_private.object_size(new.metadata));
  if v_result not in ('ok', 'exists') then
    raise exception 'upload limit reached: %', v_result using errcode = '53400';
  end if;
  return new;
end;
$$;
revoke all on function beachhero_private.enforce_upload_quota() from public, anon, authenticated;
create trigger enforce_upload_quota before insert on storage.objects
  for each row execute function beachhero_private.enforce_upload_quota();

-- Draft expiry (operator timer, login bh_sweep). The window is at least one hour whatever the caller
-- passes, so a draft being uploaded right now is never taken.
create function beachhero_private.stale_drafts(p_older interval, p_limit integer default 100)
returns table (media_id uuid) language sql stable security definer set search_path = '' as $$
  select m.id from public.media m
   where m.status = 'draft' and m.created_at < pg_catalog.now() - greatest(p_older, interval '1 hour')
   order by m.created_at limit greatest(1, least(p_limit, 500));
$$;

-- 'marked' (the draft now leaves every view and takes no upload), 'skip' (no longer a stale draft)
-- or 'gone'.
create function beachhero_private.expire_draft_begin(p_media_id uuid, p_older interval)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_media public.media%rowtype;
begin
  select * into v_media from public.media where id = p_media_id for update;
  if not found then return 'gone'; end if;
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(v_media.owner_id));
  if v_media.status <> 'draft' or v_media.created_at >= pg_catalog.now() - greatest(p_older, interval '1 hour') then
    return 'skip';
  end if;
  if v_media.deleting_at is null then
    update public.media set deleting_at = pg_catalog.now() where id = p_media_id;
  end if;
  return 'marked';
end;
$$;

create function beachhero_private.expire_draft_files(p_media_id uuid)
returns table (kind text, object_id uuid) language sql stable security definer set search_path = '' as $$
  select 'original'::text, o.id
    from public.media m
    join storage.objects o on o.bucket_id = 'media' and o.name in (m.storage_path, m.quarantine_path)
   where m.id = p_media_id and m.status = 'draft' and m.deleting_at is not null
  union all
  select 'rendition'::text, o.id
    from public.media m
    join beachhero_private.media_renditions r on r.media_id = m.id
    join storage.objects o on o.bucket_id = 'media' and (o.id = r.object_id or o.name = r.storage_path)
   where m.id = p_media_id and m.status = 'draft' and m.deleting_at is not null;
$$;

create function beachhero_private.expire_draft_file_removed(p_media_id uuid, p_object_id uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_removed integer;
begin
  perform 1 from public.media m where m.id = p_media_id and m.status = 'draft' and m.deleting_at is not null;
  if not found then raise exception 'draft not being expired' using errcode = 'P0002'; end if;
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

create function beachhero_private.expire_draft_finish(p_media_id uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_media public.media%rowtype;
begin
  select * into v_media from public.media where id = p_media_id for update;
  if not found then return 'gone'; end if;
  if v_media.status <> 'draft' or v_media.deleting_at is null then
    raise exception 'draft not being expired' using errcode = '55000';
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
  beachhero_private.stale_drafts(interval, integer), beachhero_private.expire_draft_begin(uuid, interval),
  beachhero_private.expire_draft_files(uuid), beachhero_private.expire_draft_file_removed(uuid, uuid),
  beachhero_private.expire_draft_finish(uuid)
  from public, anon, authenticated, beachhero_media_reader;
grant execute on function
  beachhero_private.stale_drafts(interval, integer), beachhero_private.expire_draft_begin(uuid, interval),
  beachhero_private.expire_draft_files(uuid), beachhero_private.expire_draft_file_removed(uuid, uuid),
  beachhero_private.expire_draft_finish(uuid)
  to beachhero_sweeper;

-- Publication limits. One row per attempt; rows older than a day are pruned by the next attempt.
create table beachhero_private.publication_attempts (
  id bigint generated always as identity primary key,
  owner_id uuid not null,
  media_id uuid not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  outcome text
);
create index publication_attempts_owner on beachhero_private.publication_attempts (owner_id, started_at desc);
revoke all on beachhero_private.publication_attempts from public, anon, authenticated, beachhero_media_reader;

-- 'ok' | 'busy' (this account already has an attempt running) | 'cooldown' (this media failed for good
-- recently) | 'rate' (too many attempts this hour). The caller reports the result with
-- finish_publication_attempt; an attempt that never reports is treated as over after 5 minutes. An
-- attempt reported as 'deferred' (the project-wide slot was busy, nothing ran) does not count toward the cap.
create function beachhero_private.begin_publication_attempt(p_owner uuid, p_media uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(beachhero_private.upload_lock_key(p_owner));
  delete from beachhero_private.publication_attempts where started_at < pg_catalog.now() - interval '1 day';
  if exists (select 1 from beachhero_private.publication_attempts
              where owner_id = p_owner and finished_at is null and started_at > pg_catalog.now() - interval '5 minutes') then
    return 'busy';
  end if;
  if exists (select 1 from beachhero_private.publication_attempts
              where owner_id = p_owner and media_id = p_media
                and outcome in ('unreadable', 'too_long', 'photo_unreadable', 'photo_resolution')
                and finished_at > pg_catalog.now() - interval '30 minutes') then
    return 'cooldown';
  end if;
  if (select count(*) from beachhero_private.publication_attempts
       where owner_id = p_owner and started_at > pg_catalog.now() - interval '1 hour'
         and outcome is distinct from 'deferred') >= 12 then
    return 'rate';
  end if;
  insert into beachhero_private.publication_attempts (owner_id, media_id) values (p_owner, p_media);
  return 'ok';
end;
$$;

create function beachhero_private.finish_publication_attempt(p_owner uuid, p_media uuid, p_outcome text)
returns void language sql volatile security definer set search_path = '' as $$
  update beachhero_private.publication_attempts set finished_at = pg_catalog.now(), outcome = left(p_outcome, 40)
   where id = (select id from beachhero_private.publication_attempts
                where owner_id = p_owner and media_id = p_media and finished_at is null
                order by started_at desc limit 1);
$$;

revoke all on function beachhero_private.begin_publication_attempt(uuid, uuid),
  beachhero_private.finish_publication_attempt(uuid, uuid, text) from public, anon, authenticated, beachhero_media_reader;
grant execute on function beachhero_private.begin_publication_attempt(uuid, uuid),
  beachhero_private.finish_publication_attempt(uuid, uuid, text) to beachhero_clip_verifier;
