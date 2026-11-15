-- HERO-19 reporting compatibility only. Reports do not change publication or moderation.
-- CREATE OR REPLACE preserves the existing signature, owner, ACL and comment.
begin;
set local lock_timeout = '3s';

create or replace function public.submit_media_report(
  p_media_id uuid,
  p_reason text,
  p_details text default null
)
returns public.moderation_reports
language plpgsql
security definer
set search_path = public
as $$
declare
  reason_clean text := left(btrim(coalesce(p_reason, '')), 200);
  details_clean text := nullif(left(btrim(coalesce(p_details, '')), 2000), '');
  media_exists boolean;
  report public.moderation_reports%rowtype;
begin
  if auth.uid() is null then
    raise exception 'authentication required';
  end if;
  if reason_clean = '' then
    raise exception 'report reason is required';
  end if;

  select exists (
    select 1 from public.media_assets m where m.id = p_media_id
  ) into media_exists;
  if not media_exists then
    raise exception 'media not found';
  end if;

  -- Reporter must have public eligibility, ownership, moderation, or private authorization.
  if not exists (
    select 1
    from public.media_assets m
    where m.id = p_media_id
      and (
        public.public_media_eligible(m.id)
        or m.photographer_id = auth.uid()
        or public.is_moderator()
        or public.surfer_can_view_media(m.id)
      )
  ) then
    raise exception 'media not found';
  end if;

  insert into public.moderation_reports (
    reporter_id, target_table, target_id, reason, details, status
  ) values (
    auth.uid(), 'media_assets', p_media_id, reason_clean, details_clean, 'open'
  )
  returning * into report;

  return report;
end;
$$;

commit;
