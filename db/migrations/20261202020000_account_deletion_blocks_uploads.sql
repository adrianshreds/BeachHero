-- TES-3: account cleanup racing the owner's own uploads.
--
-- scripts/lib/account-cleanup.mts marks the owner's media, removes the stored
-- files, deletes the rows and then the Auth user. Without a gate, an upload the
-- owner has in flight can add a draft row or a stored file after the cleanup
-- has looked, so the file is left behind with no row or the user deletion
-- fails. begin_account_deletion closes the gate first:
--   * it records the owner in account_deletions and marks their media in one
--     transaction, under an exclusive per-owner advisory lock;
--   * every new draft row and every Storage upload for that owner takes the
--     same lock in shared mode and is refused once the owner is recorded.
-- An insert or upload already in progress holds the shared lock until it
-- commits, so the cleanup waits for it and then sees its row or file. One
-- that starts later waits for the cleanup's transaction and is then refused.

create table public.account_deletions (
  user_id uuid primary key references auth.users (id) on delete cascade,
  started_at timestamptz not null default now()
);
alter table public.account_deletions enable row level security;
revoke all on public.account_deletions from public, anon, authenticated;
-- No policies: only the service role and the functions below touch it.

create function public.media_owner_lock_key(p_owner uuid)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select hashtextextended('beachhero.media_owner:' || p_owner::text, 0);
$$;

-- Operator only (service role). Safe to call again; a user who is already gone
-- has nothing left that can upload.
create function public.begin_account_deletion(p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_marked integer;
begin
  if p_user_id is null then
    raise exception 'user id is required' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(public.media_owner_lock_key(p_user_id));
  if exists (select 1 from auth.users where id = p_user_id) then
    insert into public.account_deletions (user_id) values (p_user_id)
    on conflict (user_id) do nothing;
  end if;
  update public.media set deleting_at = now()
   where owner_id = p_user_id and deleting_at is null;
  get diagnostics v_marked = row_count;
  return v_marked;
end;
$$;

create function public.media_owner_not_leaving()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock_shared(public.media_owner_lock_key(new.owner_id));
  if exists (select 1 from public.account_deletions where user_id = new.owner_id) then
    raise exception 'this account is being deleted' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger media_owner_not_leaving
  before insert on public.media
  for each row execute function public.media_owner_not_leaving();

-- Storage INSERT policy predicate. Volatile because it takes the shared lock;
-- the check itself is unchanged apart from refusing owners being deleted.
create or replace function public.media_object_uploadable(p_name text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    return false;
  end if;
  perform pg_advisory_xact_lock_shared(public.media_owner_lock_key(v_uid));
  return exists (
      select 1 from public.media m
      where m.storage_path = p_name and m.owner_id = v_uid
        and m.status = 'draft' and m.deleting_at is null
    )
    and not exists (select 1 from public.account_deletions d where d.user_id = v_uid);
end;
$$;

revoke all on function
  public.media_owner_lock_key(uuid),
  public.begin_account_deletion(uuid),
  public.media_owner_not_leaving()
  from public, anon, authenticated;
grant execute on function public.begin_account_deletion(uuid) to service_role;
