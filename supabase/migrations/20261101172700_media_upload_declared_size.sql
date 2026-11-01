-- HERO-9 follow-up: persist declared upload size/type so finalize can verify Storage bytes.

alter table public.media_assets
  add column if not exists declared_byte_size bigint,
  add column if not exists content_type text;

alter table public.media_assets
  drop constraint if exists media_assets_declared_byte_size_check;

alter table public.media_assets
  add constraint media_assets_declared_byte_size_check
  check (
    declared_byte_size is null
    or declared_byte_size > 0
  );

comment on column public.media_assets.declared_byte_size is
  'Byte size declared at prepare time; finalize must match Storage object size.';
comment on column public.media_assets.content_type is
  'MIME type declared at prepare time; finalize must match Storage content type.';
