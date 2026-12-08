-- HERO-19: a retried upload keeps the beach, date and caption the owner corrected before pressing
-- Try again. The first attempt saves the draft row; when its file transfer fails and the owner edits
-- the form, the retry reuses the same media id and must carry the new details onto that row.
--
-- Owners only have column privilege on caption (RLS media_update_own), so the three fields are applied
-- together here, in one locked statement, and only to the caller's own, active, still-editable draft:
-- never to a published, moderator-hidden or deleting item, nor to anyone else's.
--
-- Returns:
--   'updated'    the draft now carries the given details
--   'unchanged'  already published with exactly these details; nothing to change
--   'published'  already published with other details; nothing changed (the caller tells the owner)
--   'hidden'     hidden by a moderator; nothing changed
--   'deleting'   a deletion has started; nothing changed
--   'not_found'  no such item for this caller (absent, or another account's); nothing changed
-- Raises 28000 without an active session, 22023 for a future capture date, and lets the beach foreign
-- key (23503) and caption length check (23514) speak for themselves.
create function public.update_own_draft_details(
  p_media_id uuid, p_beach_id text, p_captured_on date, p_caption text
) returns text language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_media public.media%rowtype;
begin
  if v_uid is null then raise exception 'sign in required' using errcode = '28000'; end if;
  -- Same owner lock as publishing and uploads, so an account deletion cannot interleave.
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(v_uid));
  if not beachhero_private.account_active(v_uid) then
    raise exception 'active account required' using errcode = '28000';
  end if;
  -- media_before_write checks the date only on insert; repeat it for this update.
  if p_captured_on is null or p_captured_on > (pg_catalog.now() at time zone 'utc')::date + 1 then
    raise exception 'captured_on cannot be in the future' using errcode = '22023';
  end if;

  select * into v_media from public.media where id = p_media_id and owner_id = v_uid for update;
  if not found then return 'not_found'; end if;
  if v_media.deleting_at is not null then return 'deleting'; end if;
  if v_media.status = 'published'
     and (v_media.beach_id, v_media.captured_on, v_media.caption)
         is not distinct from (p_beach_id, p_captured_on, p_caption) then
    return 'unchanged';
  end if;
  if v_media.status <> 'draft' then return v_media.status; end if;

  update public.media
     set beach_id = p_beach_id, captured_on = p_captured_on, caption = p_caption
   where id = p_media_id;
  return 'updated';
end;
$$;

revoke all on function public.update_own_draft_details(uuid, text, date, text) from public, anon, authenticated;
grant execute on function public.update_own_draft_details(uuid, text, date, text) to authenticated;
