-- HERO-17: explicit, independently verified identity claims. Matching and
-- referrals are discovery context only; authenticated writes use audited RPCs.

alter table public.identity_claims
  add column verification_method text,
  add column verified_by uuid references public.profiles(id),
  add column verified_at timestamptz;

create index identity_claims_surfer_media_history
  on public.identity_claims(surfer_id, media_asset_id, created_at, id);

create table public.identity_claim_events (
  id uuid primary key default gen_random_uuid(),
  claim_id uuid not null references public.identity_claims(id) on delete cascade,
  actor_id uuid references public.profiles(id),
  action text not null check (action in (
    'request', 'approve', 'reject', 'revoke', 'dispute',
    'resolve_approved', 'resolve_rejected', 'legacy_approval_revoked'
  )),
  from_status public.claim_status,
  to_status public.claim_status not null,
  note text,
  verification_method text check (
    verification_method in ('recognized_details', 'direct_confirmation')
  ),
  created_at timestamptz not null default now()
);

create index identity_claim_events_history
  on public.identity_claim_events(claim_id, created_at, id);

alter table public.identity_claim_events enable row level security;
alter table public.identity_claim_events force row level security;
create policy identity_claim_events_participants_select
  on public.identity_claim_events for select
  using (exists (
    select 1 from public.identity_claims c
    where c.id = identity_claim_events.claim_id
      and (c.surfer_id = auth.uid() or c.photographer_id = auth.uid()
           or public.is_moderator())
  ));

-- Keep historical rows and their original notes, but never carry an approval
-- or score into the stricter contract without independent verification evidence.
-- resolved is terminal revoked; unlike disputed it cannot conflict with an
-- existing legacy requested/disputed claim for the same surfer and media.
insert into public.identity_claim_events(
  claim_id, action, from_status, to_status, note
)
select id, 'legacy_approval_revoked', status, 'resolved',
  'Legacy approval revoked: independent verification evidence was not recorded.'
from public.identity_claims
where status = 'approved';

update public.identity_claims
set status = 'resolved', decided_at = now()
where status = 'approved';

update public.beachhero_connection_ledger l
set status = 'reversed', reversed_at = now(),
    reversal_reason = 'legacy_claim_without_independent_verification'
where l.status = 'active'
  and exists (
    select 1 from public.identity_claims c
    where c.id = l.claim_id and c.status <> 'approved'
  );

alter table public.identity_claims
  add constraint identity_claims_verification_method check (
    verification_method in ('recognized_details', 'direct_confirmation')
  ),
  add constraint identity_claims_verification_complete check (
    (verification_method is null and verified_by is null and verified_at is null)
    or (verification_method is not null and verified_by is not null and verified_at is not null)
  ),
  add constraint identity_claims_approved_independently check (
    status <> 'approved' or (
      surfer_id <> photographer_id
      and verified_by is not null and verified_by <> surfer_id
      and verified_at is not null and verification_method is not null
      and photographer_note is not null
      and char_length(btrim(photographer_note)) between 1 and 2000
    )
  );

-- Table grants are a second boundary in addition to RLS: neither an ordinary
-- participant nor a dual-role moderator can bypass the transition RPCs.
drop policy if exists identity_claims_surfer_insert on public.identity_claims;
drop policy if exists identity_claims_surfer_update_safe on public.identity_claims;
drop policy if exists identity_claims_photographer_decide on public.identity_claims;
drop policy if exists identity_claims_moderator_update on public.identity_claims;
drop policy if exists identity_claims_photographer_update on public.identity_claims;
revoke all on public.identity_claims from public, anon, authenticated;
grant select on public.identity_claims to authenticated;
revoke all on public.identity_claim_events from public, anon, authenticated;
grant select on public.identity_claim_events to authenticated;
grant all on public.identity_claim_events to service_role;

create or replace function public.identity_claims_guard()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  media_photographer uuid;
begin
  -- Invoker is the RPC owner for security-definer RPC statements. Unlike the
  -- old definer guard, a direct caller cannot inherit postgres privileges here.
  if current_user not in ('postgres', 'supabase_admin', 'service_role') then
    raise exception 'identity claims must be changed through claim RPCs';
  end if;

  if tg_op = 'UPDATE' and (
    new.surfer_id is distinct from old.surfer_id
    or new.photographer_id is distinct from old.photographer_id
    or new.media_asset_id is distinct from old.media_asset_id
    or new.candidate_id is distinct from old.candidate_id
    or new.created_at is distinct from old.created_at
  ) then
    raise exception 'cannot rebind identity claim participants, media, or provenance';
  end if;

  select photographer_id into media_photographer
  from public.media_assets where id = new.media_asset_id;
  if media_photographer is null
     or new.photographer_id is distinct from media_photographer then
    raise exception 'identity claim photographer must own the media';
  end if;

  if new.status = 'approved' then
    if new.surfer_id = new.photographer_id
       or new.verified_by is null or new.verified_by = new.surfer_id
       or new.verified_at is null
       or new.verification_method is null
       or new.verification_method not in ('recognized_details', 'direct_confirmation')
       or nullif(btrim(new.photographer_note), '') is null then
      raise exception 'approval requires independent verification evidence';
    end if;
    if not exists (
      select 1 from public.user_roles r
      where r.user_id = new.verified_by
        and ((r.role = 'photographer' and new.verified_by = new.photographer_id)
          or (r.role = 'moderator' and new.verified_by <> new.photographer_id))
    ) then
      raise exception 'approval requires the photographer or an unrelated moderator';
    end if;
  end if;
  return new;
end;
$$;

-- Internal eligibility check. Lock consent/provenance before candidate so
-- concurrent opt-out/cancel/removal (which locks those rows then candidates)
-- cannot race an approval based on stale consent or media eligibility.
create function public.lock_identity_claim_candidate(
  p_candidate_id uuid,
  p_surfer_id uuid
)
returns public.media_assets
language plpgsql
security definer
set search_path = public
as $$
declare
  initial_candidate public.footage_candidates%rowtype;
  candidate public.footage_candidates%rowtype;
  media public.media_assets%rowtype;
  drop_row public.surf_drops%rowtype;
  request_row public.footage_search_requests%rowtype;
  initial_drop_id uuid;
  opt_in boolean;
begin
  select * into initial_candidate from public.footage_candidates
  where id = p_candidate_id and surfer_id = p_surfer_id;
  if not found then
    raise exception 'claim candidate is unavailable';
  end if;

  select matching_opt_in into opt_in from public.profiles
  where id = p_surfer_id for share;
  if coalesce(opt_in, false) is not true then
    raise exception 'claim requires live matching consent';
  end if;

  select * into request_row from public.footage_search_requests
  where id = initial_candidate.search_request_id for share;
  if not found or request_row.surfer_id is distinct from p_surfer_id
     or request_row.consent_at is null or request_row.status = 'cancelled'
     or request_row.purpose <> 'media_discovery'
     or request_row.source <> 'self_reported' then
    raise exception 'claim requires a live consented discovery request';
  end if;

  select surf_drop_id into initial_drop_id from public.media_assets
  where id = initial_candidate.media_asset_id;
  select * into drop_row from public.surf_drops
  where id = initial_drop_id for share;
  if not found or drop_row.status <> 'ready' then
    raise exception 'claim media is unavailable';
  end if;

  select * into media from public.media_assets
  where id = initial_candidate.media_asset_id for share;
  if not found or media.status <> 'ready'
     or media.moderation_status in ('rejected', 'removed')
     or media.surf_drop_id is distinct from drop_row.id
     or media.photographer_id is distinct from drop_row.photographer_id
     or media.beach_id is distinct from drop_row.beach_id
     or media.beach_id is distinct from request_row.beach_id
     or not (drop_row.capture_start_at < request_row.approx_end_at
             and request_row.approx_start_at < drop_row.capture_end_at) then
    raise exception 'claim media is unavailable';
  end if;

  select * into candidate from public.footage_candidates
  where id = p_candidate_id for update;
  if not found
     or candidate.surfer_id is distinct from initial_candidate.surfer_id
     or candidate.media_asset_id is distinct from initial_candidate.media_asset_id
     or candidate.search_request_id is distinct from initial_candidate.search_request_id
     or candidate.authorization_status <> 'visible_to_surfer'
     or candidate.authorized_at is null then
    raise exception 'claim requires photographer-authorized footage';
  end if;
  return media;
end;
$$;

revoke all on function public.lock_identity_claim_candidate(uuid, uuid)
  from public, anon, authenticated, service_role;

create function public.request_identity_claim(
  p_candidate_id uuid,
  p_surfer_message text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  actor uuid := auth.uid();
  media public.media_assets%rowtype;
  claim_id uuid;
  message text := nullif(btrim(p_surfer_message), '');
begin
  if actor is null or not public.has_role('surfer') then
    raise exception 'surfer authentication required';
  end if;
  if char_length(message) > 2000 then
    raise exception 'claim message must be at most 2000 characters';
  end if;

  select * into media
  from public.lock_identity_claim_candidate(p_candidate_id, actor);
  if media.photographer_id = actor then
    raise exception 'cannot claim your own media';
  end if;

  -- Serialize all-state duplicate handling without deleting legacy duplicates
  -- or replacing the existing partial unique index over open claims.
  perform pg_advisory_xact_lock(hashtextextended(
    'identity_claim:' || actor::text || ':' || media.id::text, 0
  ));
  select c.id into claim_id from public.identity_claims c
  where c.surfer_id = actor and c.media_asset_id = media.id
  order by c.created_at, c.id limit 1;
  if found then
    return claim_id;
  end if;

  insert into public.identity_claims(
    surfer_id, photographer_id, media_asset_id, candidate_id, surfer_message
  ) values (actor, media.photographer_id, media.id, p_candidate_id, message)
  returning id into claim_id;

  insert into public.identity_claim_events(
    claim_id, actor_id, action, to_status, note
  ) values (claim_id, actor, 'request', 'requested', message);
  return claim_id;
end;
$$;

create function public.transition_identity_claim(
  p_claim_id uuid,
  p_action text,
  p_note text default null,
  p_verification_method text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  actor uuid := auth.uid();
  claim public.identity_claims%rowtype;
  media public.media_assets%rowtype;
  next_status public.claim_status;
  from_status public.claim_status;
  private_note text := nullif(btrim(p_note), '');
  method text := nullif(btrim(p_verification_method), '');
  affects_beachhero boolean := false;
begin
  if actor is null then
    raise exception 'authentication required';
  end if;
  if private_note is null or char_length(private_note) > 2000 then
    raise exception 'a private explanation of 1 to 2000 characters is required';
  end if;

  -- Non-locking auth read so we can take the connection advisory lock before any
  -- claim row lock. FOR UPDATE first deadlocks with sibling ledger retarget FK checks.
  select * into claim from public.identity_claims
  where id = p_claim_id
    and (surfer_id = actor or photographer_id = actor or public.is_moderator());
  if not found then
    raise exception 'claim is unavailable';
  end if;
  from_status := claim.status;

  case p_action
    when 'approve', 'reject' then
      if actor <> claim.photographer_id or actor = claim.surfer_id
         or not public.has_role('photographer') or claim.status <> 'requested' then
        raise exception 'only the independent photographer may decide a requested claim';
      end if;
      next_status := case p_action when 'approve' then 'approved'::public.claim_status
                     else 'rejected'::public.claim_status end;
    when 'revoke' then
      if actor not in (claim.surfer_id, claim.photographer_id)
         or claim.status not in ('requested', 'approved', 'rejected', 'disputed') then
        raise exception 'only a participant may revoke an active claim';
      end if;
      next_status := 'resolved';
    when 'dispute' then
      if actor <> claim.surfer_id or claim.status not in ('approved', 'rejected') then
        raise exception 'only the surfer may dispute an approved or rejected claim';
      end if;
      next_status := 'disputed';
    when 'resolve_approved', 'resolve_rejected' then
      if not public.is_moderator()
         or actor in (claim.surfer_id, claim.photographer_id)
         or claim.status <> 'disputed' then
        raise exception 'only an unrelated moderator may resolve a disputed claim';
      end if;
      next_status := case p_action when 'resolve_approved' then 'approved'::public.claim_status
                     else 'rejected'::public.claim_status end;
    else
      raise exception 'unknown claim action';
  end case;

  if next_status = 'approved' then
    if method is null or method not in ('recognized_details', 'direct_confirmation') then
      raise exception 'independent recognition or direct confirmation is required';
    end if;
    if claim.surfer_id = claim.photographer_id or actor = claim.surfer_id then
      raise exception 'cannot verify your own identity claim';
    end if;
    select * into media
    from public.lock_identity_claim_candidate(claim.candidate_id, claim.surfer_id);
    if media.id is distinct from claim.media_asset_id
       or media.photographer_id is distinct from claim.photographer_id then
      raise exception 'original claim provenance is no longer valid';
    end if;
  elsif method is not null then
    raise exception 'verification method is only valid for approval';
  end if;

  affects_beachhero :=
    (next_status = 'approved' and from_status is distinct from 'approved')
    or (from_status = 'approved' and next_status is distinct from 'approved');

  if affects_beachhero then
    if media.id is null then
      select * into media from public.media_assets where id = claim.media_asset_id;
    end if;
    perform pg_advisory_xact_lock(hashtextextended(
      'beachhero_connection:'
        || claim.surfer_id::text || ':'
        || claim.photographer_id::text || ':'
        || media.beach_id::text || ':'
        || coalesce(media.capture_local_date::text, ''),
      0
    ));
  end if;

  select * into claim from public.identity_claims
  where id = p_claim_id
  for update;
  if not found then
    raise exception 'claim is unavailable';
  end if;
  if claim.status is distinct from from_status then
    raise exception 'claim changed concurrently; retry the transition';
  end if;

  update public.identity_claims
  set status = next_status,
      photographer_note = private_note,
      decided_at = now(),
      verification_method = case when next_status = 'approved' then method else null end,
      verified_by = case when next_status = 'approved' then actor else null end,
      verified_at = case when next_status = 'approved' then now() else null end
  where id = claim.id;

  insert into public.identity_claim_events(
    claim_id, actor_id, action, from_status, to_status, note, verification_method
  ) values (claim.id, actor, p_action, from_status, next_status, private_note, method);
  return claim.id;
end;
$$;

revoke all on function public.request_identity_claim(uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function public.transition_identity_claim(uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.request_identity_claim(uuid, text) to authenticated;
grant execute on function public.transition_identity_claim(uuid, text, text, text) to authenticated;

-- One active BeachHero point per unique connection. Entering or leaving
-- approved status reconciles from live qualifying approved claims.
-- transition_identity_claim takes the connection advisory lock before claim
-- row locks so concurrent authenticated sibling revoke/dispute/re-approve
-- cannot leave an orphan active row, a stale claim_id, or deadlock on FK
-- retargets. Privileged direct UPDATEs that skip the RPC are outside that
-- lock order and may still deadlock under concurrent sibling mutations.
create or replace function public.award_beachhero_point_on_claim_approval()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  media public.media_assets%rowtype;
  entering_approved boolean := false;
  leaving_approved boolean := false;
  backing_claim_id uuid;
  active_ledger_id uuid;
begin
  entering_approved :=
    new.status = 'approved'
    and (tg_op = 'INSERT' or old.status is distinct from 'approved');
  leaving_approved :=
    tg_op = 'UPDATE'
    and old.status = 'approved'
    and new.status is distinct from 'approved';

  if not entering_approved and not leaving_approved then
    return new;
  end if;

  select * into media from public.media_assets where id = new.media_asset_id;

  if entering_approved then
    if media.photographer_id is distinct from new.photographer_id
       or new.surfer_id = new.photographer_id
       or new.verified_by is null or new.verified_by = new.surfer_id
       or new.verified_at is null or new.verification_method is null
       or nullif(btrim(new.photographer_note), '') is null then
      raise exception 'refusing BeachHero award without independent verification';
    end if;
  end if;

  -- Transaction-level serialization for this unique connection. Without it,
  -- concurrent leave-approved paths can each observe a sibling still approved,
  -- retarget/skip based on claim_id ownership, and commit an active point whose
  -- backing claim is no longer approved.
  perform pg_advisory_xact_lock(hashtextextended(
    'beachhero_connection:'
      || new.surfer_id::text || ':'
      || new.photographer_id::text || ':'
      || media.beach_id::text || ':'
      || coalesce(media.capture_local_date::text, ''),
    0
  ));

  select c.id into backing_claim_id
  from public.identity_claims c
  join public.media_assets m on m.id = c.media_asset_id
  where c.status = 'approved'
    and c.surfer_id = new.surfer_id
    and c.photographer_id = new.photographer_id
    and m.beach_id = media.beach_id
    and m.capture_local_date is not distinct from media.capture_local_date
    and c.verified_by is not null
    and c.verified_by is distinct from c.surfer_id
    and c.verified_at is not null
    and c.verification_method is not null
    and nullif(btrim(c.photographer_note), '') is not null
  order by c.verified_at desc nulls last, c.created_at desc, c.id desc
  limit 1;

  if backing_claim_id is not null then
    select l.id into active_ledger_id
    from public.beachhero_connection_ledger l
    where l.status = 'active'
      and l.surfer_id = new.surfer_id
      and l.photographer_id = new.photographer_id
      and l.beach_id = media.beach_id
      and l.capture_local_date is not distinct from media.capture_local_date
    for update;

    if active_ledger_id is not null then
      -- Preserve audit identity; keep claim_id on a qualifying approved claim.
      update public.beachhero_connection_ledger
      set claim_id = backing_claim_id
      where id = active_ledger_id
        and claim_id is distinct from backing_claim_id;
    else
      insert into public.beachhero_connection_ledger(
        surfer_id, photographer_id, beach_id, capture_local_date, claim_id, points, status
      ) values (
        new.surfer_id, new.photographer_id, media.beach_id,
        media.capture_local_date, backing_claim_id, 1, 'active'
      )
      on conflict (surfer_id, photographer_id, beach_id, capture_local_date)
        where (status = 'active') do nothing;

      -- Another session may have inserted while we held the lock only briefly
      -- around earlier work; retarget if the active row backs a stale claim.
      update public.beachhero_connection_ledger
      set claim_id = backing_claim_id
      where status = 'active'
        and surfer_id = new.surfer_id
        and photographer_id = new.photographer_id
        and beach_id = media.beach_id
        and capture_local_date is not distinct from media.capture_local_date
        and claim_id is distinct from backing_claim_id;
    end if;
  else
    update public.beachhero_connection_ledger
    set status = 'reversed',
        reversed_at = now(),
        reversal_reason = 'claim_status_' || new.status::text
    where status = 'active'
      and surfer_id = new.surfer_id
      and photographer_id = new.photographer_id
      and beach_id = media.beach_id
      and capture_local_date is not distinct from media.capture_local_date;
  end if;

  return new;
end;
$$;

comment on table public.identity_claim_events is
  'Private claim audit trail: participants and moderators only; immutable to clients.';
comment on function public.request_identity_claim(uuid, text) is
  'Surfer claim request for live photographer-authorized footage; idempotent across all prior states.';
comment on function public.transition_identity_claim(uuid, text, text, text) is
  'Audited participant and unrelated-moderator transitions; explicit independent evidence required for approval.';
comment on column public.identity_claims.verification_method is
  'Independent recognition or direct confirmation; time overlap/referrals never verify identity.';
