-- HERO-45 lane 2: source only; parent owns migration execution and plan checks.
-- Report detail previously re-sent the anchor's stored target_table (arbitrary,
-- immutable reporter text that may exceed 5 KB) in a PostgREST filter URL.
-- This RPC takes only report UUIDs: the server resolves the anchor's immutable
-- (target_table, target_id) and returns one bounded page of that target's
-- reports plus an exact total. Grouping is identical to moderation_report_groups
-- (C-collated full target_table + target_id). No status filter, no mutation.
-- Uses moderation_reports_target_page_idx (md5(target_table), target_id, id).
create function public.moderation_report_detail_page(
  p_report_id uuid,
  p_after_report_id uuid default null
) returns jsonb
language plpgsql stable security invoker
set search_path = pg_catalog, public
as $$
declare
  result jsonb;
begin
  if auth.uid() is null or not public.is_moderator() then
    raise exception 'moderator authentication required' using errcode = '42501';
  end if;
  if not exists (select 1 from public.moderation_reports where id = p_report_id) then
    raise exception 'report not found' using errcode = '22023';
  end if;

  -- One statement snapshot: total and page agree.
  select jsonb_build_object(
    'total_reports', (
      select count(*) from public.moderation_reports r
      where md5(r.target_table) = md5(a.target_table) and r.target_id = a.target_id
        and r.target_table collate "C" = a.target_table collate "C"),
    'reports', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'reason', p.reason, 'details', p.details, 'status', p.status,
        'created_at', p.created_at, 'updated_at', p.updated_at) order by p.id)
      from (
        select r.id, r.reason, r.details, r.status, r.created_at, r.updated_at
        from public.moderation_reports r
        where md5(r.target_table) = md5(a.target_table) and r.target_id = a.target_id
          and r.target_table collate "C" = a.target_table collate "C"
          and (p_after_report_id is null or r.id > p_after_report_id)
        order by r.id
        limit 21
      ) p), '[]'::jsonb))
  into result
  from public.moderation_reports a where a.id = p_report_id;
  return result;
end;
$$;
revoke all on function public.moderation_report_detail_page(uuid, uuid) from public, anon;
grant execute on function public.moderation_report_detail_page(uuid, uuid) to authenticated;
comment on function public.moderation_report_detail_page(uuid, uuid) is
  'Moderator-only: reports sharing the anchor report''s exact (target_table, target_id), 20 per page plus sentinel by report UUID, with exact total. Takes no target text. Omits reporter identity and target_table.';
