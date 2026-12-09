-- Clips at every catalogue beach: the 54 placed surf spots of apps/web/src/data/surf-spots/cr-pacific.json
-- become BeachHero beaches beside the five that already exist, so a signed-in person can publish a photo or clip
-- at any of the 59 and a guest can browse each one's gallery.
--
-- * Ids are the catalogue's stable spot ids and names are its reviewed labels (Punta Burica, across the border
--   in Panama, included as labelled). apps/web/scripts/catalogue-beaches.test.mts fails if this list and the
--   catalogue ever drift apart. The three catalogue entries without a placed point (Caldera Jetty, Quepos Bombie,
--   Drake's Bay) are not beaches.
-- * The five existing rows keep their ids and names. Nothing is updated or deleted: every capture, check-in,
--   link such as /gallery?beach=uvita, and profile keeps pointing at the same beach.
-- * Check-ins stay where they are today. check_in_enabled is true for the five only, and both the guest totals
--   (beach_activity) and the one place a check-in is written (save_check_in) require it, so a direct caller
--   cannot check in at a new beach. A later change can switch more beaches on with an update, not a migration
--   of this function.
-- * No coordinates are stored: positions stay in the reviewed catalogue file the app ships.
-- * Grants are unchanged: beaches stays readable by everyone and writable by nobody but the owner role; the two
--   replaced functions keep their exact signatures, owners and grants (re-stated below).
-- * Additive and replay-safe: running this file again changes nothing. There is no down script; reverting only
--   the app keeps these rows (see DEVELOPMENT.md, "Catalogue beaches").

alter table public.beaches add column if not exists check_in_enabled boolean not null default false;

update public.beaches set check_in_enabled = true
where id in ('dominical', 'uvita', 'pavones', 'santa-teresa', 'tamarindo') and not check_in_enabled;

insert into public.beaches (id, name) values
  ('ollie-s-point-w469237087', 'Ollie''s Point'),
  ('witches-rock-r11803796', 'Witches Rock'),
  ('playa-del-coco-w104449687', 'Playa Del Coco'),
  ('playa-flamingo-w90493942', 'Playa Flamingo'),
  ('playa-brasilito-w90453614', 'Playa Brasilito'),
  ('playa-grande-r6905150', 'Playa Grande'),
  ('playa-langosta-r6905153', 'Playa Langosta'),
  ('playa-avellanas-w518442272', 'Avellanas'),
  ('playa-negra-r6997819', 'Playa Negra'),
  ('marbella-n6418229042', 'Marbella'),
  ('ostional-w430734091', 'Ostional'),
  ('playa-nosara-w411846810', 'Nosara'),
  ('playa-chacarita-w529283856', 'Playa Chacarita'),
  ('playa-boca-de-barranca-w363530536', 'Boca Barranca'),
  ('playa-guiones-w468979654', 'Guiones'),
  ('samara-w54645026', 'Samara'),
  ('tivives-w384430258', 'Tivives'),
  ('camaronal-w469277427', 'Camaronal'),
  ('playa-coyote-w469266719', 'Playa Coyote'),
  ('playa-caletas-w1143701147', 'Playa Caletas'),
  ('playa-manzanillo-w932522418', 'Playa Manzanillo'),
  ('herradura-r9697993', 'Herradura'),
  ('playa-cedro-w932628137', 'Cedros'),
  ('playa-del-carmen-w378235947', 'Playa Carmen'),
  ('playa-escondida-w1390268841', 'Playa Escondida'),
  ('playa-jaco-r14467835', 'Playa Jaco'),
  ('punta-barigona-w19778914', 'Punta Barigona'),
  ('mal-pais-w932044135', 'Mal Pais'),
  ('roca-loca-n3062303233', 'Roca Loca'),
  ('playa-hermosa-n390096365', 'Playa Hermosa'),
  ('playa-hermosa-w25925238', 'Playa Hermosa South'),
  ('boca-tusubres-w359659887', 'Boca Tusubres'),
  ('playa-esterillos-oeste-w1086829186', 'Playa Esterillos'),
  ('playa-bejuco-w320578997', 'Bejuco'),
  ('boca-damas-w410673406', 'Boca Damas'),
  ('quepos-jetty-w670571278', 'Quepos Jetty'),
  ('playitas-w150318739', 'Playitas'),
  ('manuel-antonio-w25440208', 'Manuel Antonio'),
  ('playa-el-rey-n5209513554', 'Playa El Rey'),
  ('dominicalito-r13566460', 'Dominicalito'),
  ('punta-dominical-w162630062', 'Punta Dominical'),
  ('playa-hermosa-osa-peninsula-r14207463', 'Playa Hermosa - Osa Peninsula'),
  ('playa-ballena-r13511281', 'Playa Ballena'),
  ('rio-sierpe-rivermouth-w622457177', 'Rio Sierpe Rivermouth'),
  ('punta-rio-claro-n2717560854', 'Punta Río Claro'),
  ('zancudo-w75000887', 'Zancudo'),
  ('rio-claro-rivermouth-w87551421', 'Rio Claro Rivermouth'),
  ('carate-w162719988', 'Carate'),
  ('playa-pan-dulce-w162630014', 'Pan Dulce'),
  ('matapalo-w505238674', 'Matapalo'),
  ('hog-hole-n1745562386', 'Hog Hole'),
  ('punta-banco-n7567875505', 'Punta Banco'),
  ('eclipse-w185575742', 'Eclipse'),
  ('punta-burica-n7567875499', 'Punta Burica')

on conflict (id) do nothing;

-- Guest totals: one row per beach that takes check-ins, as before for the five.
create or replace function public.beach_activity()
returns table (beach_id text, surfing integer, filming integer, lifetime_minutes integer)
language sql stable security definer set search_path = '' as $$
  select b.id,
    (count(c.account_id) filter (where c.activity = 'surfing'))::integer,
    (count(c.account_id) filter (where c.activity = 'filming'))::integer,
    (select (extract(epoch from lifetime) / 60)::integer from beachhero_private.check_in_settings)
  from public.beaches b
  left join beachhero_private.beach_check_ins c
    on c.beach_id = b.id and c.expires_at > pg_catalog.statement_timestamp()
      and beachhero_private.account_active(c.account_id)
  where b.check_in_enabled
  group by b.id;
$$;

-- The one place a check-in is written: the same as 20261211090000_check_in_durations.sql, except that the beach
-- must take check-ins.
create or replace function beachhero_private.save_check_in(p_beach_id text, p_activity text, p_hours integer)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  v_account uuid := auth.uid();
  v_lifetime interval;
  v_expires timestamptz;
begin
  if v_account is null then
    raise exception 'Active account required' using errcode = '42501';
  end if;
  -- The deletion lock: a check-in cannot slip in behind an account deletion.
  perform pg_catalog.pg_advisory_xact_lock(public.media_owner_lock_key(v_account));
  if not beachhero_private.account_active(v_account) then
    raise exception 'Active account required' using errcode = '42501';
  end if;
  if p_activity is null or p_activity not in ('surfing', 'filming')
      or not exists (select 1 from public.beaches where id = p_beach_id and check_in_enabled) then
    raise exception 'Choose a listed beach and activity' using errcode = '22023';
  end if;
  if p_hours is null then
    select least(s.lifetime, pg_catalog.make_interval(hours => beachhero_private.check_in_max_hours(p_activity)))
      into v_lifetime from beachhero_private.check_in_settings s;
  elsif p_hours between 1 and beachhero_private.check_in_max_hours(p_activity) then
    v_lifetime := pg_catalog.make_interval(hours => p_hours);
  else
    raise exception 'Choose 1 to % hours for this activity', beachhero_private.check_in_max_hours(p_activity)
      using errcode = '22023';
  end if;

  -- Expired rows have no further use. Skip any another transaction holds.
  delete from beachhero_private.beach_check_ins c where c.account_id in (
    select account_id from beachhero_private.beach_check_ins
    where expires_at <= pg_catalog.statement_timestamp()
    for update skip locked
  );

  -- Each confirmation starts a new lifetime from now.
  insert into beachhero_private.beach_check_ins (account_id, beach_id, activity, expires_at, hours)
  values (v_account, p_beach_id, p_activity, pg_catalog.clock_timestamp() + v_lifetime, p_hours)
  on conflict (account_id) do update
    set beach_id = excluded.beach_id, activity = excluded.activity, expires_at = excluded.expires_at, hours = excluded.hours
  returning expires_at into v_expires;
  return v_expires;
end;
$$;

-- create or replace keeps grants; re-stated so the intent is visible and a replay converges.
revoke all on function public.beach_activity() from public, anon, authenticated;
grant execute on function public.beach_activity() to anon, authenticated;
revoke all on function beachhero_private.save_check_in(text, text, integer) from public, anon, authenticated;
