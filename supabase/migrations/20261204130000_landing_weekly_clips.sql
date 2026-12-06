-- Public discovery returns winning clips and aggregate counts, never voters.
create function public.landing_weekly_clips()
returns table (beach_id text, media_id uuid, shaka_count bigint)
language sql stable security definer set search_path = '' as $$
  select distinct on (m.beach_id) m.beach_id, m.id, count(*)
  from public.media m
  join beachhero_private.shaka_reactions r on r.media_id = m.id
  where m.kind = 'clip' and m.status = 'published' and m.deleting_at is null
    and r.reacted_at >= pg_catalog.statement_timestamp() - interval '168 hours'
    and r.reacted_at <= pg_catalog.statement_timestamp()
  group by m.beach_id, m.id
  order by m.beach_id, count(*) desc, m.published_at desc, m.id asc;
$$;

revoke all on function public.landing_weekly_clips() from public, anon, authenticated;
grant execute on function public.landing_weekly_clips() to anon, authenticated;
