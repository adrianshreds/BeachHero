-- TES-3: a media id is used once, and an account deletion is recorded before it
-- is attempted.
--
-- 1. Media ids are chosen by the client. A hidden original lives at
--    `hidden/<media id>/`, and the cleanup of a deleted account (or a second
--    request deleting the same hidden upload) removes that folder by id. If the
--    id could be used again, a late or repeated cleanup could remove another
--    person's file. Every id is now registered when its record is inserted and
--    never released, so no cleanup, however late, can meet a new owner.
--    The primary key decides, not a query: an insert that waited for a
--    concurrent deletion is refused at every isolation level. The id and the
--    owner of an existing record cannot change either.
--
-- 2. Migration 20261130110000 records a deletion only if its trigger runs. The
--    app now writes the record first, through a function that refuses when the
--    trigger (or the rule above) is missing or disabled, and does not ask Auth
--    to delete anything unless that succeeded. Until the deletion happens the
--    record is an intent (deleted_at is null): it is not due, and it is never
--    removed by a refused deletion, so there is no moment without a record.
--    The trigger still adds every media id at the moment of deletion.
--
-- Ids only. No existing policy, client grant or function changes.
-- Authored for disposable local / CI stacks. Applying it to a hosted project
-- is a release decision. Rollback: supabase/rollbacks/20261201110000_tes_account_cleanup_intent.down.sql

begin;
set local lock_timeout = '3s';

-- "if not exists": the rollback keeps the registered ids.
create table if not exists public.used_media_ids (
  media_id uuid primary key
);

alter table public.used_media_ids enable row level security;
-- No client or service access: written by the trigger below only.
revoke all on table public.used_media_ids from public, anon, authenticated, service_role;

comment on table public.used_media_ids is
  'TES-3: every media id ever used, kept after the record is deleted so it is never used again. No API access.';

create or replace function public.register_media_id()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  insert into public.used_media_ids (media_id) values (new.id) on conflict do nothing;
  if not found then
    raise exception 'this media id was already used' using errcode = 'unique_violation';
  end if;
  return null;
end;
$$;

revoke all on function public.register_media_id() from public, anon, authenticated, service_role;

create or replace function public.keep_media_identity()
returns trigger
language plpgsql
set search_path = pg_catalog, public, pg_temp
as $$
begin
  raise exception 'a media record keeps its id and its owner' using errcode = 'check_violation';
end;
$$;

revoke all on function public.keep_media_identity() from public, anon, authenticated, service_role;

-- AFTER INSERT: an upsert that only updates must not count as a second use.
-- Creating it waits for writers, so the backfill below sees every older record.
drop trigger if exists media_assets_register_id on public.media_assets;
create trigger media_assets_register_id
  after insert on public.media_assets
  for each row execute function public.register_media_id();

drop trigger if exists media_assets_keep_identity on public.media_assets;
create trigger media_assets_keep_identity
  before update on public.media_assets
  for each row
  when (old.id is distinct from new.id or old.photographer_id is distinct from new.photographer_id)
  execute function public.keep_media_identity();

insert into public.used_media_ids (media_id)
select id from public.media_assets
union
select unnest(media_ids) from public.account_storage_cleanups
union
-- Legacy: a hidden original whose record is already gone still occupies its id.
select split_part(o.name, '/', 2)::uuid
from storage.objects o
where o.bucket_id = 'media-private'
  and o.name ~* '^hidden/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
on conflict do nothing;

-- Null: the deletion was requested and has not been recorded as done.
alter table public.account_storage_cleanups alter column deleted_at drop not null;

comment on column public.account_storage_cleanups.deleted_at is
  'Null while only an intent: written before the account deletion is attempted.';

create or replace function public.prepare_account_storage_cleanup(p_user_id uuid)
returns uuid[]
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  ids uuid[];
begin
  if not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception 'account not found' using errcode = 'P0002';
  end if;
  -- Fail closed: without these the deletion could not be cleaned up safely.
  if (
    select count(*)
    from pg_trigger t
    where t.tgenabled in ('O', 'A')
      and (t.tgrelid, t.tgfoid) in (
        ('public.profiles'::regclass, 'public.record_account_storage_cleanup()'::regprocedure),
        ('public.media_assets'::regclass, 'public.register_media_id()'::regprocedure),
        ('public.media_assets'::regclass, 'public.keep_media_identity()'::regprocedure)
      )
  ) <> 3 then
    raise exception 'account cleanup is not available' using errcode = 'object_not_in_prerequisite_state';
  end if;

  insert into public.account_storage_cleanups as c (user_id, media_ids, deleted_at)
  values (
    p_user_id,
    coalesce((select array_agg(m.id) from public.media_assets m where m.photographer_id = p_user_id), '{}'),
    null
  )
  on conflict (user_id) do update
    set media_ids = array(select unnest(c.media_ids) union select unnest(excluded.media_ids)),
        deleted_at = null,
        check_after = now()
  returning c.media_ids into ids;
  return ids;
end;
$$;

revoke all on function public.prepare_account_storage_cleanup(uuid) from public, anon, authenticated, service_role;
grant execute on function public.prepare_account_storage_cleanup(uuid) to service_role;

comment on function public.prepare_account_storage_cleanup(uuid) is
  'TES-3: records what an account has stored before its deletion is attempted. Refuses when the deletion could not be recorded. Service role only.';

-- Only accounts Auth no longer has: an intent of an account that stays is not due.
create or replace function public.due_account_storage_cleanups(p_after uuid default null, p_limit integer default 100)
returns setof uuid
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select c.user_id
  from public.account_storage_cleanups c
  where c.check_after <= now()
    and (p_after is null or c.user_id > p_after)
    and not exists (select 1 from auth.users u where u.id = c.user_id)
  order by c.user_id
  limit least(greatest(p_limit, 1), 100);
$$;

revoke all on function public.due_account_storage_cleanups(uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.due_account_storage_cleanups(uuid, integer) to service_role;

comment on function public.due_account_storage_cleanups(uuid, integer) is
  'TES-3: deleted accounts whose Storage cleanup is due, by id. Service role only.';

commit;
