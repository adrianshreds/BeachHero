-- Reactions belong to canonical accounts and are never exposed as individual rows.
create table beachhero_private.shaka_reactions (
  account_id uuid not null references beachhero_private.accounts(id) on delete cascade,
  media_id uuid not null references public.media(id) on delete cascade,
  reacted_at timestamptz not null default pg_catalog.clock_timestamp(),
  primary key (account_id, media_id)
);
alter table beachhero_private.shaka_reactions enable row level security;
revoke all on beachhero_private.shaka_reactions from public, anon, authenticated;
create index shaka_reactions_media_time_idx
  on beachhero_private.shaka_reactions (media_id, reacted_at);

-- Revoking an account removes its reactions immediately, even when Storage or
-- identity cleanup needs retrying. The account FK also covers direct removal.
create function beachhero_private.clear_shakas_on_account_deletion()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from beachhero_private.shaka_reactions where account_id = new.user_id;
  return new;
end;
$$;
revoke all on function beachhero_private.clear_shakas_on_account_deletion() from public, anon, authenticated;
create trigger clear_shakas_on_account_deletion
  after insert on public.account_deletions
  for each row execute function beachhero_private.clear_shakas_on_account_deletion();

-- Match media's guest visibility rule even for owners and moderators.
create function public.capture_shakas(p_media_id uuid)
returns table (shaka_count bigint, viewer_has_shaka boolean)
language sql stable security definer set search_path = '' as $$
  select count(r.media_id), coalesce(bool_or(r.account_id = auth.uid()), false)
  from public.media m
  left join beachhero_private.shaka_reactions r on r.media_id = m.id
  where m.id = p_media_id and m.status = 'published' and m.deleting_at is null
  group by m.id;
$$;

-- Lock the actor using the existing deletion lock, then lock the capture
-- against visibility changes. Concurrent requests for one actor serialize,
-- and a repeated add keeps its original reaction time.
create function public.set_capture_shaka(p_media_id uuid, p_active boolean)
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
    for share;
  if not found then return; end if;

  if p_active then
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

-- One positive-count highlight for a beach. The rolling window is measured
-- at statement start and includes the reaction exactly 12 hours earlier.
create function public.beach_shaka_highlight(p_beach_id text)
returns table (media_id uuid, shaka_count bigint)
language sql stable security definer set search_path = '' as $$
  select m.id, count(*)
  from public.media m
  join beachhero_private.shaka_reactions r on r.media_id = m.id
  where m.beach_id = p_beach_id and m.status = 'published' and m.deleting_at is null
    and r.reacted_at >= pg_catalog.statement_timestamp() - interval '12 hours'
    and r.reacted_at <= pg_catalog.statement_timestamp()
  group by m.id
  order by count(*) desc, m.published_at desc, m.id asc
  limit 1;
$$;
revoke all on function public.capture_shakas(uuid), public.set_capture_shaka(uuid, boolean),
  public.beach_shaka_highlight(text) from public, anon, authenticated;
grant execute on function public.capture_shakas(uuid), public.beach_shaka_highlight(text) to anon, authenticated;
grant execute on function public.set_capture_shaka(uuid, boolean) to authenticated;
