-- HERO-16: Lifetime Shakas and 30-day clip activity on public profiles.
--
-- Published captures are deleted after their retention (20261210050000, at least 30 days), and the
-- delete cascades to their Shaka rows. A Lifetime total that only read surviving rows would shrink
-- every month, so when the expiry job deletes a capture it adds that capture's Shaka count to one
-- number per account. Nothing else survives: no capture id, day, caption, beach, file or reacting
-- account. Clip activity covers only the last 30 Costa Rica days, which retention always keeps, so
-- it is read from live rows and nothing is stored for it.
--
-- One rule decides what counts toward Lifetime Shakas: a published capture that had a verified
-- public copy, not hidden, and not being deleted (an item the expiry job itself has marked while due
-- still counts until the job removes it, and its count is then archived in the same transaction).
--   * unlike, or a reacting account being deleted, lowers the total while the capture is live;
--   * a repeated Shaka or publication adds nothing (one row per account and capture; published_at
--     is set once);
--   * expiry moves the capture's Shaka count into the archive, exactly once;
--   * a hidden capture never counts, and is not archived if it expires hidden;
--   * a capture the owner deletes leaves the total, as the privacy page says deleting removes it;
--   * deleting the account removes its archived total at once (and the account row cascades);
--   * a hidden profile keeps its total, like its captures, but public_profile answers nothing.
-- History deleted before this migration is not reconstructed: the archive starts empty.
--
-- Why an item is being deleted is stored here too, in the same transaction that first enables the
-- archive step, so no expiry run (the previous release's worker included, which calls these same
-- functions) can ever archive an owner-deleted capture: `deleting_at` alone cannot tell an owner's
-- deletion from the expiry job's claim, and an owner-deleted capture whose expiry date passed while its
-- cleanup was pending would otherwise count again and be archived for good. The cause is written with
-- the same locked row transition that sets `deleting_at`:
--   * the expiry job records 'expiry' only when it is the one that marks the item;
--   * the owner's request records 'owner', also over a pending expiry claim (the owner's choice wins);
--   * an account deletion, a draft expiry, or any mark made before this migration has no cause.
-- Only a published item that is not being deleted, or one claimed by expiry while due, counts and is
-- archived. No cause means it does not count (conservative; an owner deletion is never resurrected).
-- Retries change nothing: neither function rewrites the cause of an item it did not mark, and
-- finish_media_deletion / expire_media_finish delete the row, which cascades to its cause. The table
-- travels with every database backup, so a restore brings back each item with its cause. The deploy
-- stops and verifies the expiry timer and service before migrating, so no claim is in flight.

create table beachhero_private.profile_shaka_archive (
  account_id uuid primary key references beachhero_private.accounts(id) on delete cascade,
  shakas bigint not null check (shakas > 0)
);
alter table beachhero_private.profile_shaka_archive enable row level security;
revoke all on beachhero_private.profile_shaka_archive from public, anon, authenticated, beachhero_media_reader;

-- The Costa Rica calendar day of a publication time (no DST, independent of the session zone).
create function beachhero_private.activity_day(p_published timestamptz)
returns date language sql stable set search_path = '' as $$
  select (p_published at time zone 'America/Costa_Rica')::date;
$$;
revoke all on function beachhero_private.activity_day(timestamptz) from public, anon, authenticated, beachhero_media_reader;

create table beachhero_private.media_deletion_causes (
  media_id uuid primary key references public.media (id) on delete cascade,
  cause text not null check (cause in ('expiry', 'owner'))
);
alter table beachhero_private.media_deletion_causes enable row level security;
revoke all on beachhero_private.media_deletion_causes
  from public, anon, authenticated, beachhero_media_reader, beachhero_sweeper;

-- Same as 20261210050000, plus the cause when this call is the one that marks the item.
create or replace function beachhero_private.expire_media_begin(p_media_id uuid)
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
    -- The row was live, so any older cause is stale.
    insert into beachhero_private.media_deletion_causes as c (media_id, cause) values (p_media_id, 'expiry')
    on conflict (media_id) do update set cause = 'expiry';
  end if;
  return 'marked';
end;
$$;

-- Same as 20261203100400, plus the owner cause, recorded on every request (also a retry, and also over a
-- pending expiry claim) while the row is locked.
create or replace function public.begin_media_deletion(p_media_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_media public.media%rowtype;
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(v_uid));
  if not beachhero_private.account_active(v_uid) then
    raise exception 'active account required' using errcode = '42501';
  end if;
  select * into v_media from public.media where id = p_media_id for update;
  if not found or v_media.owner_id <> v_uid then
    raise exception 'media not found' using errcode = 'P0002';
  end if;
  if v_media.deleting_at is null then
    update public.media set deleting_at = now() where id = p_media_id;
  end if;
  insert into beachhero_private.media_deletion_causes as c (media_id, cause) values (p_media_id, 'owner')
  on conflict (media_id) do update set cause = 'owner';
  if v_media.quarantine_path is not null and exists (
    select 1 from storage.objects o where o.bucket_id = 'media' and o.name = v_media.quarantine_path
  ) then
    return v_media.quarantine_path;
  end if;
  return v_media.storage_path;
end;
$$;

-- The counting rule above, for one row. A verified public copy is a rendition row with an object;
-- the file itself may already be gone while the expiry job is removing the item. A marked item counts
-- only while due and claimed by the expiry job (cause 'expiry'); no cause means it does not count.
create function beachhero_private.media_counts_toward_activity(
  p_status text, p_deleting timestamptz, p_published timestamptz, p_expires timestamptz, p_media_id uuid
)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_status = 'published'
    and (p_deleting is null
      or (beachhero_private.media_expiry_due(p_status, p_published, p_expires)
          and exists (select 1 from beachhero_private.media_deletion_causes c
                       where c.media_id = p_media_id and c.cause = 'expiry')))
    and exists (select 1 from beachhero_private.media_renditions r
                 where r.media_id = p_media_id and r.object_id is not null);
$$;
revoke all on function beachhero_private.media_counts_toward_activity(text, timestamptz, timestamptz, timestamptz, uuid)
  from public, anon, authenticated, beachhero_media_reader;

-- Account deletion removes the archive immediately, even when file or identity cleanup needs retrying.
create function beachhero_private.clear_activity_on_account_deletion()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from beachhero_private.profile_shaka_archive where account_id = new.user_id;
  return new;
end;
$$;
revoke all on function beachhero_private.clear_activity_on_account_deletion() from public, anon, authenticated;
create trigger clear_activity_on_account_deletion
  after insert on public.account_deletions
  for each row execute function beachhero_private.clear_activity_on_account_deletion();

-- Same as 20261210050000, plus the archive step just before the row (and, by cascade, its Shakas)
-- goes. The owner lock is shared with account deletion's exclusive lock, so an account being deleted
-- is never archived again after its total was cleared.
create or replace function beachhero_private.expire_media_finish(p_media_id uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_owner uuid;
  v_media public.media%rowtype;
  v_shakas bigint;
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
  if beachhero_private.account_active(v_media.owner_id)
     and beachhero_private.media_counts_toward_activity(v_media.status, v_media.deleting_at,
           v_media.published_at, v_media.expires_at, v_media.id) then
    select count(*) into v_shakas from beachhero_private.shaka_reactions s where s.media_id = p_media_id;
    if v_shakas > 0 then
      insert into beachhero_private.profile_shaka_archive as a (account_id, shakas)
      values (v_media.owner_id, v_shakas)
      on conflict (account_id) do update set shakas = a.shakas + excluded.shakas;
    end if;
  end if;
  delete from public.media where id = p_media_id;
  return 'expired';
end;
$$;
revoke all on function beachhero_private.expire_media_finish(uuid) from public, anon, authenticated, beachhero_media_reader;
grant execute on function beachhero_private.expire_media_finish(uuid) to beachhero_sweeper;

-- The profile, its capture page, Lifetime Shakas and 30 days of clip activity, in one snapshot, so a
-- concurrent rename cannot pair one account's numbers with another account's profile. Activity covers
-- the 30 Costa Rica days ending today (today minus 29 through today). Each day counts its clips and
-- lists at most 20 the public can open now (id, beach, caption, capture day); a counted clip whose
-- public copy is damaged is counted without any detail.
drop function public.public_profile(text, date, timestamptz, uuid, uuid);
create function public.public_profile(
  p_username text, p_before_date date default null, p_before_time timestamptz default null,
  p_before_id uuid default null, p_credit_capture uuid default null
)
returns table (username text, bio text, avatar_version uuid, captures jsonb, instagram text,
  lifetime_shakas bigint, activity_today date, activity jsonb)
language sql stable security definer set search_path = '' as $$
  select p.username, p.bio, a.version, coalesce((
    select pg_catalog.jsonb_agg(c order by c.captured_on desc, c.published_at desc, c.id desc)
    from (
      select m.id, m.kind, m.caption, b.name as beach, m.captured_on, m.published_at
      from public.media m join public.beaches b on b.id = m.beach_id
      where m.owner_id = p.id and m.status = 'published' and m.deleting_at is null
        and public.media_public_ready(m.id)
        and ((p_before_date is null and p_before_time is null and p_before_id is null)
          or (m.captured_on, m.published_at, m.id) < (p_before_date, p_before_time, p_before_id))
      order by m.captured_on desc, m.published_at desc, m.id desc
      limit 25
    ) c
  ), '[]'::jsonb),
  p.instagram_handle,
  (coalesce((select x.shakas from beachhero_private.profile_shaka_archive x where x.account_id = p.id), 0)
    + (select count(*) from public.media m
        join beachhero_private.shaka_reactions s on s.media_id = m.id
        where m.owner_id = p.id
          and beachhero_private.media_counts_toward_activity(m.status, m.deleting_at, m.published_at, m.expires_at, m.id))
  )::bigint,
  t.today,
  coalesce((
    select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('day', g.day, 'clips', g.clips, 'available', g.available)
             order by g.day)
    from (
      select l.day, count(*)::integer as clips,
        coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'id', l.id, 'beach', l.beach, 'caption', l.caption, 'captured_on', l.captured_on)
            order by l.published_at desc, l.id desc) filter (where l.ready and l.rank <= 20), '[]'::jsonb) as available
      from (
        select m.id, b.name as beach, m.caption, m.captured_on, m.published_at, r.day, r.ready,
               pg_catalog.row_number() over (partition by r.day, r.ready order by m.published_at desc, m.id desc) as rank
          from public.media m
          join public.beaches b on b.id = m.beach_id
          cross join lateral (select beachhero_private.activity_day(m.published_at) as day,
                                     public.media_public_ready(m.id) as ready) r
          where m.owner_id = p.id and m.kind = 'clip'
            and m.published_at >= ((t.today - 29)::timestamp at time zone 'America/Costa_Rica')
            and beachhero_private.media_counts_toward_activity(m.status, m.deleting_at, m.published_at, m.expires_at, m.id)
            and r.day between t.today - 29 and t.today
      ) l
      group by l.day
    ) g
  ), '[]'::jsonb)
  from public.profiles p
  left join beachhero_private.profile_avatars a on a.account_id = p.id
  cross join lateral (select (pg_catalog.now() at time zone 'America/Costa_Rica')::date as today) t
  where p.username = p_username and not p.public_profile_hidden and beachhero_private.account_active(p.id)
    and (p_credit_capture is null or exists (
      select 1 from public.media m where m.id = p_credit_capture and m.owner_id = p.id
        and m.status = 'published' and m.deleting_at is null and public.media_public_ready(m.id)
    ));
$$;
revoke all on function public.public_profile(text, date, timestamptz, uuid, uuid) from public, anon, authenticated;
grant execute on function public.public_profile(text, date, timestamptz, uuid, uuid) to anon, authenticated;

create index media_owner_published_idx on public.media (owner_id, published_at) where published_at is not null;
