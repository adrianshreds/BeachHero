-- Many cheap accounts can add up. Until an account has published one capture (which proves the file
-- decodes and survives the public-copy step), everything it stores is capped at one clip. A real
-- photographer is not affected: the first publish lifts the cap and the account limits apply.
alter table beachhero_private.upload_limits
  add column max_unproven_bytes bigint not null default 150000000 check (max_unproven_bytes >= 150000000);

create or replace function beachhero_private.upload_admission(p_owner uuid, p_path text, p_size bigint)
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
  if v_account_bytes + p_size > v_limits.max_unproven_bytes
     and not exists (select 1 from public.media m where m.owner_id = p_owner and m.published_at is not null) then
    return 'account_bytes';
  end if;
  return 'ok';
end;
$$;
