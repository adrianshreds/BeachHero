-- HERO-12 follow-up: no self-review for SurfHero eligibility decisions.
-- Dual-role owners may create/confirm their own sessions; another moderator must review.

create or replace function public.review_surf_session_eligibility(
  p_session_id uuid,
  p_decision text,
  p_review_notes text default null,
  p_start_at timestamptz default null,
  p_end_at timestamptz default null
)
returns public.surf_sessions
language plpgsql
security definer
set search_path = public
as $$
declare
  sess public.surf_sessions%rowtype;
  decision text := lower(trim(p_decision));
  next_start timestamptz;
  next_end timestamptz;
  minutes integer;
  times_changed boolean;
begin
  if auth.uid() is null then
    raise exception 'authentication required';
  end if;

  if not public.is_moderator() then
    raise exception 'only moderators can review surf session eligibility';
  end if;

  if decision not in ('eligible', 'rejected', 'needs_review', 'corrected') then
    raise exception 'decision must be eligible, rejected, needs_review, or corrected';
  end if;

  select * into sess
  from public.surf_sessions
  where id = p_session_id
  for update;

  if not found then
    raise exception 'surf session not found';
  end if;

  -- Conflict of interest: dual-role owners may confirm, but never adjudicate themselves.
  if sess.surfer_id = auth.uid() then
    raise exception 'moderators cannot review their own surf sessions';
  end if;

  if sess.confirmation = 'no' and decision = 'eligible' then
    raise exception 'cannot mark eligible a session the surfer denied';
  end if;

  next_start := coalesce(p_start_at, sess.start_at);
  next_end := coalesce(p_end_at, sess.end_at);
  if next_end <= next_start then
    raise exception 'end_at must be after start_at';
  end if;

  times_changed :=
    next_start is distinct from sess.start_at
    or next_end is distinct from sess.end_at;

  if decision = 'eligible' then
    if sess.confirmation is distinct from 'yes' then
      raise exception 'only surfer-confirmed (yes) sessions may be marked eligible';
    end if;
    if sess.status not in ('submitted', 'needs_review') then
      raise exception
        'only submitted or needs_review confirmed sessions may be marked eligible';
    end if;
    if times_changed then
      raise exception
        'eligible decisions cannot change surfing times; use corrected then require surfer reconfirmation';
    end if;
    if sess.confirmed_beach_id is null
       or sess.confirmed_local_surf_date is null
       or sess.confirmed_start_at is null
       or sess.confirmed_end_at is null
       or sess.beach_id is distinct from sess.confirmed_beach_id
       or sess.local_surf_date is distinct from sess.confirmed_local_surf_date
       or sess.start_at is distinct from sess.confirmed_start_at
       or sess.end_at is distinct from sess.confirmed_end_at then
      raise exception
        'session evidence no longer matches the surfer confirmation; require reconfirmation';
    end if;
  end if;

  minutes := public.reported_surf_minutes(next_start, next_end);

  perform set_config('beachhero.reviewing_surf_session', '1', true);

  if decision = 'eligible' then
    if (extract(epoch from (next_end - next_start)) / 3600.0) > 18
       and coalesce(p_review_notes, '') = '' then
      raise exception 'unusually long sessions require review notes before eligibility';
    end if;

    -- Approve exactly the surfer-confirmed window. Never rewrite fingerprint.
    update public.surf_sessions
    set
      status = 'eligible',
      eligible_minutes = minutes,
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      review_notes = p_review_notes
    where id = sess.id
    returning * into sess;

  elsif decision = 'rejected' then
    update public.surf_sessions
    set
      start_at = next_start,
      end_at = next_end,
      status = 'rejected',
      eligible_minutes = 0,
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      review_notes = coalesce(p_review_notes, review_notes)
    where id = sess.id
    returning * into sess;

  elsif decision = 'corrected' then
    -- Apply moderator times and clear surfer Yes/fingerprint until they reconfirm.
    update public.surf_sessions
    set
      start_at = next_start,
      end_at = next_end,
      confirmation = 'pending',
      confirmed_at = null,
      confirmed_beach_id = null,
      confirmed_local_surf_date = null,
      confirmed_start_at = null,
      confirmed_end_at = null,
      status = 'corrected',
      eligible_minutes = 0,
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      review_notes = coalesce(p_review_notes, 'Moderator corrected session times.')
    where id = sess.id
    returning * into sess;

  else
    -- needs_review: optional time change also clears confirmation authenticity.
    update public.surf_sessions
    set
      start_at = next_start,
      end_at = next_end,
      confirmation = case
        when times_changed then 'pending'::public.surf_session_confirmation
        else confirmation
      end,
      confirmed_at = case when times_changed then null else confirmed_at end,
      confirmed_beach_id = case when times_changed then null else confirmed_beach_id end,
      confirmed_local_surf_date = case
        when times_changed then null else confirmed_local_surf_date
      end,
      confirmed_start_at = case when times_changed then null else confirmed_start_at end,
      confirmed_end_at = case when times_changed then null else confirmed_end_at end,
      status = 'needs_review',
      eligible_minutes = 0,
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      review_notes = coalesce(p_review_notes, review_notes)
    where id = sess.id
    returning * into sess;
  end if;

  perform set_config('beachhero.reviewing_surf_session', '', true);

  insert into public.moderation_actions (
    moderator_id, action_type, target_table, target_id, notes
  ) values (
    auth.uid(),
    'surf_session_' || decision,
    'surf_sessions',
    sess.id,
    p_review_notes
  );

  return sess;
end;
$$;

revoke all on function public.review_surf_session_eligibility(uuid, text, text, timestamptz, timestamptz)
  from public;
grant execute on function public.review_surf_session_eligibility(uuid, text, text, timestamptz, timestamptz)
  to authenticated;


comment on function public.review_surf_session_eligibility(uuid, text, text, timestamptz, timestamptz) is
  'Moderator review RPC. No self-review; eligible cannot change times; corrected clears surfer Yes until reconfirm.';
