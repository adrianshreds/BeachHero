create index media_pending_hides_idx on public.media (hidden_at desc, id desc)
  where status = 'hidden' and deleting_at is null
    and quarantine_path is not null and storage_path <> quarantine_path;

-- Use the caller's media read policies and return only display and cursor fields.
create function public.pending_hidden_media(
  p_before_hidden_at timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 51
)
returns table (id uuid, kind text, caption text, hidden_at timestamptz)
language plpgsql
stable
security invoker
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_moderator() then
    raise exception 'moderator only' using errcode = '42501';
  end if;
  if (p_before_hidden_at is null) <> (p_before_id is null) then
    raise exception 'both cursor fields are required' using errcode = '22023';
  end if;

  return query
    select m.id, m.kind, m.caption, m.hidden_at
      from public.media m
     where m.status = 'hidden'
       and m.deleting_at is null
       and m.quarantine_path is not null
       and m.storage_path <> m.quarantine_path
       and (p_before_hidden_at is null or (m.hidden_at, m.id) < (p_before_hidden_at, p_before_id))
     order by m.hidden_at desc, m.id desc
     limit least(greatest(coalesce(p_limit, 51), 1), 101);
end;
$$;

revoke all on function public.pending_hidden_media(timestamptz, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.pending_hidden_media(timestamptz, uuid, integer) to authenticated;
