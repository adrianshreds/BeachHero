-- BeachHero scaled-back MVP (Linear TES-1 to TES-4).
--
-- One schema for the whole MVP:
--   * a signed-in photographer uploads a photo or short clip into a private
--     Storage path and publishes it once, tagged with a beach and a date;
--   * anyone (signed out included) finds published media by beach and date,
--     opens it and plays/seeks clips through the app;
--   * signed-in viewers report media; moderators hide it (audited);
--   * only the owner can change their own media (never after a moderator hid
--     it) and only the owner can delete it, hidden or not. Deletion is two-step
--     and retryable: begin_media_deletion() takes the item out of every view,
--     the Storage API removes the bytes, finish_media_deletion() drops the row
--     only once the bytes are really gone. The moderation audit survives.
--
-- Out of scope here on purpose: GPS, surf sessions, hours, ranks, identity
-- claims, matching and shakas.

-- ---------------------------------------------------------------------------
-- Profiles (one per auth user). is_moderator is never writable by users.
-- ---------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text check (display_name is null or char_length(display_name) between 1 and 60),
  is_moderator boolean not null default false,
  created_at timestamptz not null default now()
);

create function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id) values (new.id) on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create function public.is_moderator()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select p.is_moderator from public.profiles p where p.id = auth.uid()),
    false
  );
$$;

-- ---------------------------------------------------------------------------
-- Beaches (reference data, readable by everyone).
-- ---------------------------------------------------------------------------
create table public.beaches (
  id text primary key check (id ~ '^[a-z0-9-]{2,40}$'),
  name text not null check (char_length(name) between 2 and 80),
  created_at timestamptz not null default now()
);

insert into public.beaches (id, name) values
  ('dominical', 'Playa Dominical'),
  ('uvita', 'Playa Uvita'),
  ('pavones', 'Pavones'),
  ('santa-teresa', 'Santa Teresa'),
  ('tamarindo', 'Tamarindo')
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Media: one row per uploaded photo or clip.
-- ---------------------------------------------------------------------------
create table public.media (
  id uuid primary key default gen_random_uuid(),
  -- restrict: an account cannot be deleted while it still owns media rows, so
  -- bytes are never orphaned. scripts/delete-account.mts removes bytes, rows,
  -- then the user.
  owner_id uuid not null default auth.uid() references auth.users (id) on delete restrict,
  beach_id text not null references public.beaches (id),
  captured_on date not null check (captured_on >= date '2000-01-01'),
  kind text not null check (kind in ('photo', 'clip')),
  content_type text not null,
  storage_path text not null unique,
  byte_size bigint check (byte_size is null or byte_size > 0),
  caption text check (caption is null or char_length(caption) <= 280),
  status text not null default 'draft' check (status in ('draft', 'published', 'hidden')),
  published_at timestamptz,
  hidden_at timestamptz,
  hidden_by uuid references auth.users (id) on delete set null,
  hidden_reason text,
  -- Set when the owner starts deleting: the item leaves every view at once and
  -- the row stays until the Storage API has removed the bytes.
  deleting_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint media_kind_content_type check (
    (kind = 'photo' and content_type in ('image/jpeg', 'image/png', 'image/webp'))
    or (kind = 'clip' and content_type in ('video/mp4', 'video/webm', 'video/quicktime'))
  ),
  -- Bytes live at <owner>/<media id>.<ext>; the owner is part of the path so
  -- Storage policies can bind every object to exactly one owner and one row.
  constraint media_storage_path_shape check (
    storage_path ~ ('^' || owner_id::text || '/' || id::text || '\.(jpg|png|webp|mp4|webm|mov)$')
  ),
  constraint media_published_at check (status = 'draft' or published_at is not null),
  constraint media_hidden_fields check (
    (status = 'hidden') = (hidden_at is not null and hidden_reason is not null)
  )
);

create index media_public_gallery_idx
  on public.media (beach_id, captured_on, published_at desc)
  where status = 'published' and deleting_at is null;
create index media_owner_idx on public.media (owner_id, created_at desc);

create function public.media_before_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- Allow one day of slack for photographers ahead of UTC.
    if new.captured_on > (now() at time zone 'utc')::date + 1 then
      raise exception 'captured_on cannot be in the future' using errcode = '22023';
    end if;
  else
    new.updated_at := now();
  end if;
  return new;
end;
$$;

create trigger media_before_write
  before insert or update on public.media
  for each row execute function public.media_before_write();

-- ---------------------------------------------------------------------------
-- Reports and moderation audit.
-- ---------------------------------------------------------------------------
create table public.reports (
  id uuid primary key default gen_random_uuid(),
  media_id uuid not null references public.media (id) on delete cascade,
  reporter_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  reason text not null check (reason in ('not_surf', 'privacy', 'inappropriate', 'spam', 'other')),
  details text check (details is null or char_length(details) <= 500),
  status text not null default 'open' check (status in ('open', 'actioned', 'dismissed')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references auth.users (id) on delete set null,
  -- One report per viewer per item makes retries and double-clicks harmless.
  constraint reports_one_per_reporter unique (media_id, reporter_id)
);

create index reports_open_idx on public.reports (created_at) where status = 'open';

-- The audit keeps plain ids (no foreign keys) so it survives the owner deleting
-- the media or their account.
create table public.moderation_actions (
  id bigint generated always as identity primary key,
  media_id uuid not null,
  media_owner_id uuid not null,
  report_id uuid,
  moderator_id uuid references auth.users (id) on delete set null,
  action text not null check (action in ('hide_media', 'dismiss_report')),
  reason text,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Privileges. Start from nothing, then grant only what each role needs.
-- ---------------------------------------------------------------------------
revoke all on table public.profiles, public.beaches, public.media, public.reports, public.moderation_actions
  from public, anon, authenticated;

grant select on table public.beaches to anon, authenticated;

grant select on table public.profiles to authenticated;
grant update (display_name) on table public.profiles to authenticated;

-- Signed-out visitors only ever see the public columns of published media.
grant select (id, beach_id, captured_on, kind, content_type, byte_size, caption, status, published_at, deleting_at)
  on table public.media to anon;
grant select on table public.media to authenticated;
grant insert (id, beach_id, captured_on, kind, content_type, storage_path, caption)
  on table public.media to authenticated;
grant update (caption) on table public.media to authenticated;
-- No direct DELETE: owners delete through begin/finish_media_deletion().

grant select on table public.reports to authenticated;
grant insert (media_id, reason, details) on table public.reports to authenticated;

grant select on table public.moderation_actions to authenticated;

-- ---------------------------------------------------------------------------
-- Row level security.
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.beaches enable row level security;
alter table public.media enable row level security;
alter table public.reports enable row level security;
alter table public.moderation_actions enable row level security;

create policy profiles_select_own on public.profiles
  for select to authenticated using (id = auth.uid());
create policy profiles_update_own on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

create policy beaches_read on public.beaches
  for select to anon, authenticated using (true);

create policy media_select_published on public.media
  for select to anon, authenticated using (status = 'published' and deleting_at is null);
create policy media_select_own on public.media
  for select to authenticated using (owner_id = auth.uid());
create policy media_select_moderator on public.media
  for select to authenticated using (public.is_moderator());

create policy media_insert_own_draft on public.media
  for insert to authenticated
  with check (owner_id = auth.uid() and status = 'draft');

-- Owners may edit the caption of their own media until a moderator hides it
-- or they start deleting it.
create policy media_update_own on public.media
  for update to authenticated
  using (owner_id = auth.uid() and status <> 'hidden' and deleting_at is null)
  with check (owner_id = auth.uid() and status <> 'hidden' and deleting_at is null);

create policy reports_select_own on public.reports
  for select to authenticated using (reporter_id = auth.uid());
create policy reports_select_moderator on public.reports
  for select to authenticated using (public.is_moderator());

create function public.media_is_reportable(p_media_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.media m
    where m.id = p_media_id and m.status = 'published' and m.deleting_at is null
      and m.owner_id <> auth.uid()
  );
$$;

create policy reports_insert_published on public.reports
  for insert to authenticated
  with check (
    reporter_id = auth.uid()
    and status = 'open'
    and public.media_is_reportable(media_id)
  );

create policy moderation_actions_select_moderator on public.moderation_actions
  for select to authenticated using (public.is_moderator());

-- ---------------------------------------------------------------------------
-- RPCs. All state transitions go through these; users cannot set status.
-- ---------------------------------------------------------------------------
create function public.publish_media(p_media_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_media public.media%rowtype;
  v_size bigint;
  v_mime text;
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;

  select * into v_media from public.media where id = p_media_id for update;
  if not found or v_media.owner_id <> v_uid then
    raise exception 'media not found' using errcode = 'P0002';
  end if;

  if v_media.deleting_at is not null then
    raise exception 'media is being deleted' using errcode = '55000';
  elsif v_media.status = 'published' then
    return 'already_published';
  elsif v_media.status = 'hidden' then
    raise exception 'media was hidden by a moderator' using errcode = '42501';
  end if;

  select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype'
    into v_size, v_mime
    from storage.objects o
   where o.bucket_id = 'media' and o.name = v_media.storage_path;
  if not found then
    raise exception 'upload not found' using errcode = 'P0002';
  end if;
  if v_mime is distinct from v_media.content_type then
    raise exception 'uploaded file type does not match' using errcode = '22023';
  end if;

  update public.media
     set status = 'published', published_at = now(), byte_size = v_size
   where id = v_media.id;
  return 'published';
end;
$$;

create function public.hide_media(p_media_id uuid, p_reason text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_status text;
  v_owner uuid;
begin
  if v_uid is null or not public.is_moderator() then
    raise exception 'moderator only' using errcode = '42501';
  end if;
  if char_length(v_reason) < 3 or char_length(v_reason) > 500 then
    raise exception 'a reason of 3 to 500 characters is required' using errcode = '22023';
  end if;

  select status, owner_id into v_status, v_owner from public.media where id = p_media_id for update;
  if not found then
    raise exception 'media not found' using errcode = 'P0002';
  end if;
  if v_status = 'hidden' then
    return 'already_hidden';
  elsif v_status <> 'published' then
    raise exception 'only published media can be hidden' using errcode = '22023';
  end if;

  update public.media
     set status = 'hidden', hidden_at = now(), hidden_by = v_uid, hidden_reason = v_reason
   where id = p_media_id;

  update public.reports
     set status = 'actioned', resolved_at = now(), resolved_by = v_uid
   where media_id = p_media_id and status = 'open';

  insert into public.moderation_actions (media_id, media_owner_id, moderator_id, action, reason)
  values (p_media_id, v_owner, v_uid, 'hide_media', v_reason);
  return 'hidden';
end;
$$;

create function public.dismiss_report(p_report_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_report public.reports%rowtype;
begin
  if v_uid is null or not public.is_moderator() then
    raise exception 'moderator only' using errcode = '42501';
  end if;
  select * into v_report from public.reports where id = p_report_id for update;
  if not found then
    raise exception 'report not found' using errcode = 'P0002';
  end if;
  if v_report.status <> 'open' then
    return 'already_resolved';
  end if;
  update public.reports
     set status = 'dismissed', resolved_at = now(), resolved_by = v_uid
   where id = p_report_id;
  insert into public.moderation_actions (media_id, media_owner_id, report_id, moderator_id, action)
  select v_report.media_id, m.owner_id, p_report_id, v_uid, 'dismiss_report'
    from public.media m where m.id = v_report.media_id;
  return 'dismissed';
end;
$$;

-- Step 1 of deletion (owner only, any status including hidden). Idempotent.
-- Returns the storage path the caller must remove through the Storage API.
create function public.begin_media_deletion(p_media_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_media public.media%rowtype;
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  select * into v_media from public.media where id = p_media_id for update;
  if not found or v_media.owner_id <> v_uid then
    raise exception 'media not found' using errcode = 'P0002';
  end if;
  if v_media.deleting_at is null then
    update public.media set deleting_at = now() where id = p_media_id;
  end if;
  return v_media.storage_path;
end;
$$;

-- Step 2 (owner only): drop the row, but only once the bytes are gone. If the
-- Storage removal failed, this refuses and the item stays out of every view,
-- marked for deletion, so the owner can retry. Idempotent.
create function public.finish_media_deletion(p_media_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_media public.media%rowtype;
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  select * into v_media from public.media where id = p_media_id for update;
  if not found then
    return 'already_deleted';
  end if;
  if v_media.owner_id <> v_uid then
    raise exception 'media not found' using errcode = 'P0002';
  end if;
  if v_media.deleting_at is null then
    raise exception 'deletion was not started' using errcode = '55000';
  end if;
  if exists (
    select 1 from storage.objects o
    where o.bucket_id = 'media' and o.name = v_media.storage_path
  ) then
    raise exception 'the stored file still exists' using errcode = '55000';
  end if;
  delete from public.media where id = p_media_id;
  return 'deleted';
end;
$$;

-- An owner may remove objects in their own folder that no live row needs:
-- objects of media they are deleting, or strays with no row at all.
create function public.media_object_deletable(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and split_part(p_name, '/', 1) = auth.uid()::text
    and not exists (
      select 1 from public.media m
      where m.storage_path = p_name and m.deleting_at is null
    );
$$;

-- Who may read bytes of live media: anyone if published, a moderator always,
-- the owner unless a moderator hid it. Storage's DELETE ... RETURNING also
-- needs read access, so deletable objects are readable by their owner.
create function public.media_object_readable(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    exists (
      select 1 from public.media m
      where m.storage_path = p_name
        and m.deleting_at is null
        and (
          m.status = 'published'
          or public.is_moderator()
          or (m.owner_id = auth.uid() and m.status <> 'hidden')
        )
    )
    or public.media_object_deletable(p_name);
$$;

create function public.media_content_path(p_media_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select m.storage_path from public.media m
  where m.id = p_media_id and m.deleting_at is null
    and public.media_object_readable(m.storage_path);
$$;

create function public.media_object_uploadable(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.media m
    where m.storage_path = p_name and m.owner_id = auth.uid()
      and m.status = 'draft' and m.deleting_at is null
  );
$$;

revoke all on function
  public.handle_new_user(),
  public.is_moderator(),
  public.media_is_reportable(uuid),
  public.publish_media(uuid),
  public.hide_media(uuid, text),
  public.dismiss_report(uuid),
  public.begin_media_deletion(uuid),
  public.finish_media_deletion(uuid),
  public.media_object_readable(text),
  public.media_content_path(uuid),
  public.media_object_uploadable(text),
  public.media_object_deletable(text),
  public.media_before_write()
  from public, anon, authenticated;

grant execute on function public.is_moderator() to authenticated;
grant execute on function public.media_is_reportable(uuid) to authenticated;
grant execute on function public.publish_media(uuid) to authenticated;
grant execute on function public.hide_media(uuid, text) to authenticated;
grant execute on function public.dismiss_report(uuid) to authenticated;
grant execute on function public.begin_media_deletion(uuid) to authenticated;
grant execute on function public.finish_media_deletion(uuid) to authenticated;
grant execute on function public.media_object_readable(text) to anon, authenticated;
grant execute on function public.media_content_path(uuid) to anon, authenticated;
grant execute on function public.media_object_uploadable(text) to authenticated;
grant execute on function public.media_object_deletable(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Storage: one private bucket. No public URLs, no overwrite.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'media', 'media', false, 52428800,
  array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'video/quicktime']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy media_objects_insert_own_draft on storage.objects
  for insert to authenticated
  with check (bucket_id = 'media' and public.media_object_uploadable(name));

create policy media_objects_read on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'media' and public.media_object_readable(name));

create policy media_objects_delete_own on storage.objects
  for delete to authenticated
  using (bucket_id = 'media' and public.media_object_deletable(name));
-- No UPDATE policy: uploaded bytes cannot be replaced, only removed by the
-- owner during deletion.
