-- HERO-19 follow-up: atomic audited triage + immutable report provenance.
-- Resolving/dismissing a report does NOT imply media takedown.

create or replace function public.moderation_reports_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  triage_ctx text := coalesce(nullif(current_setting('beachhero.triaging_report', true), ''), '');
begin
  if tg_op = 'UPDATE' then
    if new.reporter_id is distinct from old.reporter_id
       or new.target_table is distinct from old.target_table
       or new.target_id is distinct from old.target_id
       or new.reason is distinct from old.reason
       or new.details is distinct from old.details
       or new.created_at is distinct from old.created_at then
      raise exception 'moderation report provenance fields are immutable';
    end if;

    if new.status is distinct from old.status and triage_ctx is distinct from '1' then
      raise exception 'report status may only change via triage_moderation_report';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists moderation_reports_guard on public.moderation_reports;
create trigger moderation_reports_guard
  before update on public.moderation_reports
  for each row execute function public.moderation_reports_guard();

create or replace function public.triage_moderation_report(
  p_report_id uuid,
  p_status public.report_status,
  p_notes text default null
)
returns public.moderation_reports
language plpgsql
security definer
set search_path = public
as $$
declare
  report public.moderation_reports%rowtype;
  notes_clean text := nullif(left(btrim(coalesce(p_notes, '')), 2000), '');
  actor uuid := auth.uid();
begin
  if actor is null then
    raise exception 'authentication required';
  end if;
  if not public.is_moderator() then
    raise exception 'moderator role required';
  end if;
  if p_status is null then
    raise exception 'status is required';
  end if;

  select * into report
  from public.moderation_reports
  where id = p_report_id
  for update;

  if not found then
    raise exception 'report not found';
  end if;

  if report.status = p_status then
    raise exception 'report already has status %', p_status;
  end if;

  -- Mark trusted triage context for the provenance/status guard.
  perform set_config('beachhero.triaging_report', '1', true);

  update public.moderation_reports
  set status = p_status
  where id = p_report_id
  returning * into report;

  insert into public.moderation_actions (
    moderator_id, action_type, target_table, target_id, notes
  ) values (
    actor,
    'report_triage',
    'moderation_reports',
    p_report_id,
    coalesce(
      notes_clean,
      format('status → %s (report triage; not a media takedown)', p_status::text)
    )
  );

  return report;
exception
  when others then
    -- Ensure any status change is rolled back with the failed audit insert.
    raise;
end;
$$;

revoke all on function public.triage_moderation_report(uuid, public.report_status, text) from public;
grant execute on function public.triage_moderation_report(uuid, public.report_status, text) to authenticated;

comment on function public.triage_moderation_report(uuid, public.report_status, text) is
  'Moderator-only atomic status+audit triage. Does not perform media takedown.';

comment on function public.moderation_reports_guard() is
  'Blocks provenance mutation and direct status updates outside triage_moderation_report.';
