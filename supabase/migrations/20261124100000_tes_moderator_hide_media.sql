-- TES-3: moderator hide for reported media (simple MVP).
--
-- One audited, moderator-only operation that takes a media item out of every
-- public surface and can resolve the report that prompted it:
-- - media_assets.moderation_status -> 'removed'. public_media_eligible() is
--   false from that commit on, so the gallery view, the app content proxy and
--   the service-role resolver stop serving it on the next request.
-- - owner_publication_block_on_unavailable (20261111140000) marks the owner's
--   publication blocked, so the owner cannot republish this asset.
-- - media_assets_public_takedown (HERO-15) renames any legacy media-public
--   object so path-bound Storage URLs fail.
-- - one moderation_actions 'media_hide' row; the given report (if still open
--   or in review) is resolved with its own 'report_triage' row, inside the
--   same transaction as the hide.
-- Retrying on already-hidden media changes nothing and writes no new audit.
-- Bytes are retained in media-private (owner folder, never anon-readable).
--
-- Authored for disposable local / CI stacks. Applying it to a hosted project
-- is a release decision. Rollback: supabase/rollbacks/20261124100000_tes_moderator_hide_media.down.sql

create or replace function public.moderator_hide_media(
  p_media_id uuid,
  p_report_id uuid default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
set lock_timeout = '3s'
as $$
declare
  actor uuid := auth.uid();
  m public.media_assets%rowtype;
  r public.moderation_reports%rowtype;
  notes_clean text := nullif(left(btrim(coalesce(p_notes, '')), 2000), '');
  report_status_out text := null;
begin
  if actor is null then
    raise exception 'authentication required';
  end if;
  if not public.is_moderator() then
    raise exception 'moderator role required';
  end if;
  if notes_clean is null then
    raise exception 'hide reason is required';
  end if;

  -- Media first, then report (same order for every caller).
  select * into m from public.media_assets where id = p_media_id for update;
  if not found then
    raise exception 'media not found';
  end if;

  if p_report_id is not null then
    select * into r from public.moderation_reports where id = p_report_id for update;
    if not found or r.target_table <> 'media_assets' or r.target_id <> p_media_id then
      raise exception 'report not found for this media';
    end if;
  end if;

  if m.moderation_status = 'removed' then
    return jsonb_build_object(
      'media_id', m.id,
      'outcome', 'already_hidden',
      'report_status', case when p_report_id is null then null else r.status::text end
    );
  end if;

  update public.media_assets
  set moderation_status = 'removed'
  where id = p_media_id;

  insert into public.moderation_actions (moderator_id, action_type, target_table, target_id, notes)
  values (actor, 'media_hide', 'media_assets', p_media_id, notes_clean);

  if p_report_id is not null then
    report_status_out := r.status::text;
    if r.status in ('open', 'in_review') then
      perform set_config('beachhero.triaging_report', '1', true);
      update public.moderation_reports set status = 'resolved' where id = p_report_id;
      insert into public.moderation_actions (moderator_id, action_type, target_table, target_id, notes)
      values (actor, 'report_triage', 'moderation_reports', p_report_id,
              format('status -> resolved (media hidden): %s', notes_clean));
      report_status_out := 'resolved';
    end if;
  end if;

  return jsonb_build_object('media_id', p_media_id, 'outcome', 'hidden', 'report_status', report_status_out);
end;
$$;

revoke all on function public.moderator_hide_media(uuid, uuid, text) from public, anon, service_role;
grant execute on function public.moderator_hide_media(uuid, uuid, text) to authenticated;

comment on function public.moderator_hide_media(uuid, uuid, text) is
  'TES-3: moderator-only audited hide. Sets moderation_status=removed (ineligible everywhere, owner publication blocked), optionally resolves the triggering report. Idempotent.';
