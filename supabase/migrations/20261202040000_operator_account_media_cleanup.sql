-- The operator lists file paths for the account being deleted. The Data API
-- needs SELECT on the returned column and the owner filter even with RLS bypass.
grant select (owner_id, storage_path) on public.media to service_role;

-- Finalize only a marked account after Storage removal. This keeps direct
-- media DELETE privileges out of the operator's required grants.
create function public.finish_account_media_deletion(p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer;
begin
  if p_user_id is null then
    raise exception 'user id is required' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(public.media_owner_lock_key(p_user_id));

  if exists (select 1 from auth.users where id = p_user_id)
    and not exists (select 1 from public.account_deletions where user_id = p_user_id) then
    raise exception 'account deletion has not started' using errcode = '55000';
  end if;
  if exists (
    select 1 from storage.objects
    where bucket_id = 'media' and name like p_user_id::text || '/%'
  ) then
    raise exception 'files remain in the account folder' using errcode = '55000';
  end if;

  delete from public.media where owner_id = p_user_id and deleting_at is not null;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.finish_account_media_deletion(uuid) from public, anon, authenticated;
grant execute on function public.finish_account_media_deletion(uuid) to service_role;
