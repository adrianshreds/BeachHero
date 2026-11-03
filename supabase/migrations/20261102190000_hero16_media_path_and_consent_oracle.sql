-- HERO-16 follow-up: stop client-visible Storage paths on media_assets and
-- revoke direct authenticated EXECUTE on the consent-check oracle.
--
-- * media_assets SELECT is owner/moderator only. Authorized surfers and guests
--   use footage_inbox / media_public_gallery + app proxies — never raw paths.
-- * footage_candidate_share_allowed is service_role / definer-internal only.
-- * footage_inbox inlines live-consent checks so it no longer needs client EXECUTE.

-- ---------------------------------------------------------------------------
-- media_assets: no surfer/anon path or provenance SELECT
-- ---------------------------------------------------------------------------

drop policy if exists media_assets_owner_select on public.media_assets;
drop policy if exists media_assets_public_read on public.media_assets;

create policy media_assets_owner_select
  on public.media_assets for select
  using (
    photographer_id = auth.uid()
    or public.is_moderator()
  );

comment on policy media_assets_owner_select on public.media_assets is
  'Photographers manage own rows (incl. Storage paths). Moderators full read. Surfers/guests use safe views + proxies — never raw storage_path/storage_bucket.';

-- ---------------------------------------------------------------------------
-- Consent oracle: no direct authenticated EXECUTE
-- ---------------------------------------------------------------------------

revoke all on function public.footage_candidate_share_allowed(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.footage_candidate_share_allowed(uuid, uuid)
  to service_role;

comment on function public.footage_candidate_share_allowed(uuid, uuid) is
  'Internal/service consent check for authorize RPC and trusted delivery. Not client-callable.';

-- ---------------------------------------------------------------------------
-- footage_inbox: inline consent (no client-facing oracle dependency)
-- ---------------------------------------------------------------------------

drop view if exists public.footage_inbox;
create view public.footage_inbox
with (security_invoker = false)
as
select
  c.id as candidate_id,
  c.authorization_status,
  c.created_at,
  c.updated_at,
  m.media_type,
  m.capture_local_date,
  coalesce(nullif(btrim(p.display_name), ''), 'BeachHero member') as photographer_display_name,
  b.slug as beach_slug,
  b.name as beach_name,
  (
    c.authorization_status = 'visible_to_surfer'
    and m.status = 'ready'
    and m.moderation_status is distinct from 'rejected'
    and m.moderation_status is distinct from 'removed'
    and exists (
      select 1
      from public.profiles pr
      where pr.id = c.surfer_id
        and pr.matching_opt_in is true
    )
    and c.search_request_id is not null
    and exists (
      select 1
      from public.footage_search_requests r
      where r.id = c.search_request_id
        and r.surfer_id = c.surfer_id
        and r.consent_at is not null
        and r.status is distinct from 'cancelled'
        and r.purpose = 'media_discovery'
        and r.source = 'self_reported'
    )
  ) as preview_available
from public.footage_candidates c
join public.media_assets m on m.id = c.media_asset_id
join public.profiles p on p.id = m.photographer_id
join public.beaches b on b.id = m.beach_id
where c.surfer_id = auth.uid();

revoke all on public.footage_inbox from public, anon;
grant select on public.footage_inbox to authenticated;

comment on view public.footage_inbox is
  'Minimal Your Footage inbox. preview_available requires visible_to_surfer + live matching consent; no Storage paths.';
