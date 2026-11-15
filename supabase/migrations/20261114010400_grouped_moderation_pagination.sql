-- HERO-45: source only; parent owns migration execution and query-plan validation.
-- moderation_reports.target_table is unconstrained text written by any signed-in
-- reporter (moderation_reports_insert_auth), immutable afterwards
-- (moderation_reports_guard). Every stored value, however hostile, empty or long,
-- must stay listed with exact counts. Therefore:
--  * groups are ordered by a bounded key (md5(target_table), target_id) with the
--    full C-collated target_table only as a collision tie-break, so the index
--    never holds an unbounded string (btree entries are size limited);
--  * the cursor is one report UUID from the last displayed group. The server
--    resolves its immutable target; no table string travels in the URL or RPC;
--  * returned strings are bounded: target_table and each of at most 10 reasons
--    are cut to 200 characters with explicit truncation flags.
-- Index is built without CONCURRENTLY (migration transaction): it briefly
-- blocks writes to moderation_reports while it builds. No status filter is added.
create index moderation_reports_target_page_idx
  on public.moderation_reports (md5(target_table), target_id, id);

create function public.moderation_report_groups(
  p_after_report_id uuid default null
) returns jsonb
language plpgsql stable security invoker
set search_path = pg_catalog, public
as $$
declare
  result jsonb;
  after_hash text;
  after_id uuid;
  after_table text;
begin
  if auth.uid() is null or not public.is_moderator() then
    raise exception 'moderator authentication required' using errcode = '42501';
  end if;
  if p_after_report_id is not null then
    select md5(r.target_table), r.target_id, r.target_table
      into after_hash, after_id, after_table
    from public.moderation_reports r where r.id = p_after_report_id;
    if not found then
      -- Never guess a position: an unknown cursor would silently skip groups.
      raise exception 'cursor report not found' using errcode = '22023';
    end if;
  end if;

  -- Loose index scan: seek one distinct target at a time, at most 21 times.
  -- Aggregate only those targets; a prolific target is never split/truncated.
  with recursive targets as (
    (select r.target_table, r.target_id, md5(r.target_table) as target_hash, 1 as position
     from public.moderation_reports r
     where p_after_report_id is null or
       (md5(r.target_table), r.target_id, r.target_table collate "C")
         > (after_hash, after_id, after_table collate "C")
     order by md5(r.target_table), r.target_id, r.target_table collate "C"
     limit 1)
    union all
    select n.target_table, n.target_id, n.target_hash, t.position + 1
    from targets t
    cross join lateral (
      select r.target_table, r.target_id, md5(r.target_table) as target_hash
      from public.moderation_reports r
      where (md5(r.target_table), r.target_id, r.target_table collate "C")
        > (t.target_hash, t.target_id, t.target_table collate "C")
      order by md5(r.target_table), r.target_id, r.target_table collate "C"
      limit 1
    ) n
    where t.position < 21
  ), groups as (
    select t.*, a.report_count, a.active_count, a.report_id,
      a.distinct_reason_count, a.reasons
    from targets t
    cross join lateral (
      -- Counts cover every report of the target; only the emitted reason list
      -- is capped (10 distinct reasons, each at most 200 characters), with an
      -- exact distinct total and per-reason truncation flag so the UI is truthful.
      select sum(reason_count)::bigint as report_count,
        sum(reason_active)::bigint as active_count,
        min(first_id)::uuid as report_id,
        count(*)::bigint as distinct_reason_count,
        coalesce(jsonb_agg(jsonb_build_object(
          'reason', left(reason, 200),
          'truncated', char_length(reason) > 200
        ) order by first_id) filter (where reason_rank <= 10), '[]'::jsonb) as reasons
      from (
        select per_reason.*,
          row_number() over (order by per_reason.first_id) as reason_rank
        from (
          select r.reason, count(*) as reason_count,
            count(*) filter (where r.status in ('open','in_review')) as reason_active,
            min(r.id::text collate "C") as first_id
          from public.moderation_reports r
          where md5(r.target_table) = t.target_hash and r.target_id = t.target_id
            and r.target_table collate "C" = t.target_table collate "C"
          group by r.reason
        ) per_reason
      ) reasons
    ) a
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'target_table', left(g.target_table, 200),
    'target_table_truncated', char_length(g.target_table) > 200,
    'target_id', g.target_id,
    'report_id', g.report_id, 'report_count', g.report_count,
    'active_count', g.active_count,
    'distinct_reason_count', g.distinct_reason_count, 'reasons', g.reasons
  ) order by g.position), '[]'::jsonb) into result from groups g;
  return result;
end;
$$;
revoke all on function public.moderation_report_groups(uuid) from public, anon;
grant execute on function public.moderation_report_groups(uuid) to authenticated;
comment on function public.moderation_report_groups(uuid) is
  'Moderator-only 20-group keyset page plus sentinel; cursor is a report UUID of the last displayed group. Exact per-target counts in one statement snapshot; every stored target_table listed. target_table and up to 10 reasons capped at 200 chars with flags. No report details or identities returned.';
