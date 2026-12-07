-- HERO-3: a Shaka can only be added to a capture people can actually open.
--
-- Discovery, counts and rankings already hide a published capture that has no
-- validated public rendition (20261207110000). Adding a reaction applies the
-- same rule on the server, so an ordinary call cannot record a vote against an
-- id the public cannot see, and a rejected addition never appears once the
-- public copy is prepared. Existing reactions are kept, and removing one stays
-- possible for any published capture that is not being deleted.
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
