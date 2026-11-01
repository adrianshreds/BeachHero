-- BeachHero HERO-5: deny-by-default RLS

alter table public.profiles enable row level security;
alter table public.user_roles enable row level security;
alter table public.beaches enable row level security;
alter table public.surf_sessions enable row level security;
alter table public.footage_search_requests enable row level security;
alter table public.surf_drops enable row level security;
alter table public.media_assets enable row level security;
alter table public.referral_tokens enable row level security;
alter table public.footage_candidates enable row level security;
alter table public.identity_claims enable row level security;
alter table public.beachhero_connection_ledger enable row level security;
alter table public.surfhero_monthly_standings enable row level security;
alter table public.moderation_reports enable row level security;
alter table public.moderation_actions enable row level security;
alter table public.session_audit_events enable row level security;

-- Force RLS for table owners as well
alter table public.profiles force row level security;
alter table public.user_roles force row level security;
alter table public.surf_sessions force row level security;
alter table public.footage_search_requests force row level security;
alter table public.surf_drops force row level security;
alter table public.media_assets force row level security;
alter table public.referral_tokens force row level security;
alter table public.footage_candidates force row level security;
alter table public.identity_claims force row level security;
alter table public.beachhero_connection_ledger force row level security;
alter table public.moderation_reports force row level security;
alter table public.moderation_actions force row level security;
alter table public.session_audit_events force row level security;

-- Profiles
create policy profiles_select_own_or_public_display
  on public.profiles for select
  using (
    id = auth.uid()
    or public.is_moderator()
    or id in (
      select photographer_id from public.media_assets
      where visibility = 'public' and moderation_status = 'approved' and status = 'ready'
    )
  );

create policy profiles_update_own
  on public.profiles for update
  using (id = auth.uid())
  with check (id = auth.uid());

-- Roles: users read own roles; moderators manage
create policy user_roles_select_own
  on public.user_roles for select
  using (user_id = auth.uid() or public.is_moderator());

create policy user_roles_insert_own_non_moderator
  on public.user_roles for insert
  with check (
    user_id = auth.uid()
    and role in ('surfer', 'photographer')
  );

create policy user_roles_moderator_all
  on public.user_roles for all
  using (public.is_moderator())
  with check (public.is_moderator());

-- Beaches: public read for public beaches
create policy beaches_public_read
  on public.beaches for select
  using (is_public = true or public.is_moderator());

create policy beaches_moderator_write
  on public.beaches for all
  using (public.is_moderator())
  with check (public.is_moderator());

-- Surf sessions: owner only (+ moderator). Never readable by other surfers/photographers.
create policy surf_sessions_owner_select
  on public.surf_sessions for select
  using (surfer_id = auth.uid() or public.is_moderator());

create policy surf_sessions_owner_insert
  on public.surf_sessions for insert
  with check (
    surfer_id = auth.uid()
    and public.has_role('surfer')
    and source in ('self_reported', 'native_geofence')
    and purpose = 'surf_hours'
  );

create policy surf_sessions_owner_update
  on public.surf_sessions for update
  using (surfer_id = auth.uid() or public.is_moderator())
  with check (surfer_id = auth.uid() or public.is_moderator());

create policy surf_sessions_owner_delete_draft
  on public.surf_sessions for delete
  using (
    (surfer_id = auth.uid() and status = 'draft')
    or public.is_moderator()
  );

-- Footage search: owner private; no photographer read of approx times
create policy footage_search_owner_select
  on public.footage_search_requests for select
  using (surfer_id = auth.uid() or public.is_moderator());

create policy footage_search_owner_insert
  on public.footage_search_requests for insert
  with check (
    surfer_id = auth.uid()
    and public.has_role('surfer')
    and purpose = 'media_discovery'
    and consent_at is not null
  );

create policy footage_search_owner_update
  on public.footage_search_requests for update
  using (surfer_id = auth.uid() or public.is_moderator())
  with check (surfer_id = auth.uid() or public.is_moderator());

-- Surf drops: owner photographer
create policy surf_drops_owner_all
  on public.surf_drops for all
  using (photographer_id = auth.uid() or public.is_moderator())
  with check (
    (photographer_id = auth.uid() and public.has_role('photographer'))
    or public.is_moderator()
  );

create policy surf_drops_public_metadata_via_media
  on public.surf_drops for select
  using (
    photographer_id = auth.uid()
    or public.is_moderator()
    or exists (
      select 1 from public.media_assets m
      where m.surf_drop_id = surf_drops.id
        and m.visibility = 'public'
        and m.moderation_status = 'approved'
        and m.status = 'ready'
    )
  );

-- Media assets
create policy media_assets_owner_all
  on public.media_assets for all
  using (photographer_id = auth.uid() or public.is_moderator())
  with check (
    (photographer_id = auth.uid() and public.has_role('photographer'))
    or public.is_moderator()
  );

create policy media_assets_public_read
  on public.media_assets for select
  using (
    (
      visibility = 'public'
      and moderation_status = 'approved'
      and status = 'ready'
    )
    or photographer_id = auth.uid()
    or public.is_moderator()
    or exists (
      select 1 from public.footage_candidates c
      where c.media_asset_id = media_assets.id
        and c.surfer_id = auth.uid()
        and c.authorization_status = 'visible_to_surfer'
    )
  );

-- Referral tokens: photographer owns; authenticated users may resolve active tokens by id after server validates hash
create policy referral_tokens_owner_all
  on public.referral_tokens for all
  using (photographer_id = auth.uid() or public.is_moderator())
  with check (
    (photographer_id = auth.uid() and public.has_role('photographer'))
    or public.is_moderator()
  );

create policy referral_tokens_active_prefill_read
  on public.referral_tokens for select
  using (
    photographer_id = auth.uid()
    or public.is_moderator()
    or (
      auth.uid() is not null
      and status = 'active'
      and revoked_at is null
      and expires_at > now()
    )
  );

-- Candidates: surfer sees only authorized; photographer sees candidates on own media (without search request times)
create policy footage_candidates_surfer_select
  on public.footage_candidates for select
  using (
    (
      surfer_id = auth.uid()
      and authorization_status = 'visible_to_surfer'
    )
    or public.is_moderator()
    or exists (
      select 1 from public.media_assets m
      where m.id = footage_candidates.media_asset_id
        and m.photographer_id = auth.uid()
    )
  );

create policy footage_candidates_service_insert
  on public.footage_candidates for insert
  with check (
    public.is_moderator()
    or surfer_id = auth.uid()
  );

create policy footage_candidates_update_auth
  on public.footage_candidates for update
  using (
    public.is_moderator()
    or exists (
      select 1 from public.media_assets m
      where m.id = footage_candidates.media_asset_id
        and m.photographer_id = auth.uid()
    )
  )
  with check (
    public.is_moderator()
    or exists (
      select 1 from public.media_assets m
      where m.id = footage_candidates.media_asset_id
        and m.photographer_id = auth.uid()
    )
  );

-- Claims
create policy identity_claims_participants_select
  on public.identity_claims for select
  using (
    surfer_id = auth.uid()
    or photographer_id = auth.uid()
    or public.is_moderator()
  );

create policy identity_claims_surfer_insert
  on public.identity_claims for insert
  with check (
    surfer_id = auth.uid()
    and public.has_role('surfer')
    and status = 'requested'
  );

create policy identity_claims_photographer_update
  on public.identity_claims for update
  using (
    photographer_id = auth.uid()
    or surfer_id = auth.uid()
    or public.is_moderator()
  )
  with check (
    photographer_id = auth.uid()
    or surfer_id = auth.uid()
    or public.is_moderator()
  );

-- Ledger: photographers see own active entries; public aggregates via view; no private session times
create policy beachhero_ledger_select
  on public.beachhero_connection_ledger for select
  using (
    photographer_id = auth.uid()
    or surfer_id = auth.uid()
    or public.is_moderator()
    or status = 'active'
  );

create policy beachhero_ledger_moderator_write
  on public.beachhero_connection_ledger for all
  using (public.is_moderator())
  with check (public.is_moderator());

-- SurfHero standings readable publicly; writes via service role / moderator
create policy surfhero_standings_public_read
  on public.surfhero_monthly_standings for select
  using (true);

create policy surfhero_standings_moderator_write
  on public.surfhero_monthly_standings for all
  using (public.is_moderator())
  with check (public.is_moderator());

-- Reports
create policy moderation_reports_insert_auth
  on public.moderation_reports for insert
  with check (auth.uid() is not null and reporter_id = auth.uid());

create policy moderation_reports_select
  on public.moderation_reports for select
  using (reporter_id = auth.uid() or public.is_moderator());

create policy moderation_reports_moderator_update
  on public.moderation_reports for update
  using (public.is_moderator())
  with check (public.is_moderator());

create policy moderation_actions_moderator_all
  on public.moderation_actions for all
  using (public.is_moderator())
  with check (public.is_moderator());

create policy session_audit_owner_or_mod
  on public.session_audit_events for select
  using (
    public.is_moderator()
    or exists (
      select 1 from public.surf_sessions s
      where s.id = session_audit_events.surf_session_id
        and s.surfer_id = auth.uid()
    )
  );

create policy session_audit_insert_trusted
  on public.session_audit_events for insert
  with check (
    public.is_moderator()
    or exists (
      select 1 from public.surf_sessions s
      where s.id = session_audit_events.surf_session_id
        and s.surfer_id = auth.uid()
    )
  );

-- Fix ledger award conflict target for partial unique index
create or replace function public.award_beachhero_point_on_claim_approval()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_beach_id uuid;
  v_capture_date date;
begin
  if new.status = 'approved'
     and (tg_op = 'INSERT' or old.status is distinct from 'approved') then
    select m.beach_id, m.capture_local_date
      into v_beach_id, v_capture_date
    from public.media_assets m
    where m.id = new.media_asset_id;

    insert into public.beachhero_connection_ledger (
      surfer_id,
      photographer_id,
      beach_id,
      capture_local_date,
      claim_id,
      points,
      status
    )
    values (
      new.surfer_id,
      new.photographer_id,
      v_beach_id,
      v_capture_date,
      new.id,
      1,
      'active'
    )
    on conflict (surfer_id, photographer_id, beach_id, capture_local_date)
      where (status = 'active')
    do nothing;
  end if;

  if tg_op = 'UPDATE'
     and new.status in ('rejected', 'resolved')
     and old.status = 'approved' then
    update public.beachhero_connection_ledger
    set status = 'reversed',
        reversed_at = now(),
        reversal_reason = 'claim_status_' || new.status::text
    where claim_id = new.id
      and status = 'active';
  end if;

  return new;
end;
$$;
