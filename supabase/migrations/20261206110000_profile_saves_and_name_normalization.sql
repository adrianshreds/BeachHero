-- Forward migration for the HERO-8 profile follow-up. 20261206100000 is unchanged; this one
-- brings every database that has it to the same final state, whichever of three histories
-- it came from, and is safe to apply more than once:
--   * the original four-argument form of 20261206100000,
--   * a clean install (20261206100000 then this file),
--   * a local snapshot whose 20261206100000 was edited in place to the corrected content
--     (six-argument save, swaps column, extra terms) and already recorded as applied.
-- Profiles, usernames, bios, avatars, Instagram handles, hidden state and earlier
-- two-argument calls are untouched: only functions, policy terms and grants change.

-- Spanish terms are also compared with k read as c and v as u; English terms are not, so
-- names such as kunta or cys are not read as English words.
alter table beachhero_private.name_policy_terms
  add column if not exists swaps boolean not null default false;
update beachhero_private.name_policy_terms set swaps = true
where kind in ('contains', 'whole') and term in ('hijueputa', 'hijoputa', 'hijodeputa', 'putamadre', 'malparido', 'gonorrea', 'mierda', 'cabron', 'pendejo', 'pendeja', 'culero', 'maricon', 'chingada', 'chingar', 'mamaguevo', 'mamahuevo', 'pedofilo', 'pederasta', 'puta', 'putas', 'puto', 'putos', 'verga', 'vergas', 'pene', 'marica', 'maricas', 'violador', 'violadores', 'chinga');
insert into beachhero_private.name_policy_terms (term, kind) values ('kunt', 'whole'), ('kunts', 'whole')
on conflict (term, kind) do nothing;

-- The text a name is judged on: case folded and look-alike digits read as letters
-- (1 is both i and l, so both readings are returned). Stretched spellings are read
-- back the way they were meant, by general rules rather than per-word exceptions:
--   * three or more of a letter count as one, two or three ("fuuuck", "niggger", "kkkk");
--   * a doubled vowel counts as one ("fuuck", "shiit");
--   * a doubled consonant at the end counts as one ("fagg", "slutt").
-- An ordinary doubled consonant inside a word (penne, putto, rappe, mass) is left
-- alone, so those names are judged as written. Terms are matched against every reading.
create or replace function beachhero_private.name_readings(p_part text)
returns text[] language plpgsql immutable set search_path = '' as $$
declare
  v_base text[] := '{}';
  v_out text[] := '{}';
  v_source text;
  v_letter text;
  v_text text;
  v_stretch text;
  v_vowels text;
begin
  foreach v_source in array array[p_part, pg_catalog.regexp_replace(p_part, '^[0-9]+|[0-9]+$', '', 'g')] loop
    foreach v_letter in array array['i', 'l'] loop
      v_base := v_base || pg_catalog.translate(pg_catalog.replace(v_source, '1', v_letter), '034578', 'oeastb');
    end loop;
  end loop;
  foreach v_text in array v_base loop
    foreach v_stretch in array array[
      v_text,
      pg_catalog.regexp_replace(v_text, '(.)\1{2,}', '\1', 'g'),
      pg_catalog.regexp_replace(v_text, '(.)\1{2,}', '\1\1', 'g'),
      pg_catalog.regexp_replace(v_text, '(.)\1{3,}', '\1\1\1', 'g')
    ] loop
      v_vowels := pg_catalog.regexp_replace(v_stretch, '([aeiou])\1+', '\1', 'g');
      v_out := v_out || v_stretch || v_vowels
        || pg_catalog.regexp_replace(v_stretch, '([b-df-hj-np-tv-z])\1$', '\1')
        || pg_catalog.regexp_replace(v_vowels, '([b-df-hj-np-tv-z])\1$', '\1');
    end loop;
  end loop;
  return coalesce((select pg_catalog.array_agg(distinct r) from pg_catalog.unnest(v_out) as r where r <> ''), '{}');
end;
$$;

-- 'ok', 'reserved' or 'inappropriate'. Spanish terms (swaps) are also compared with k read
-- as c and v read as u, on both sides, for the usual Spanish spelling swaps.
create or replace function beachhero_private.profile_name_check(p_name text)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  v_parts text[] := pg_catalog.array_remove(pg_catalog.regexp_split_to_array(pg_catalog.lower(coalesce(p_name, '')), '[_.]+'), '');
  v_part text;
  v_reading text;
  v_run text := '';
  v_candidates text[] := '{}';
  v_checked text;
  v_allow text;
  v_i int;
begin
  -- Whole name, separators removed, for reserved and brand names.
  foreach v_reading in array beachhero_private.name_readings(pg_catalog.array_to_string(v_parts, '')) loop
    if exists (select 1 from beachhero_private.name_policy_terms where kind = 'reserved' and term = v_reading)
       or exists (select 1 from beachhero_private.name_policy_terms where kind = 'brand' and pg_catalog.strpos(v_reading, term) > 0)
    then return 'reserved'; end if;
  end loop;

  -- Each part on its own, plus every run of one- and two-character parts joined
  -- ("f_u_c_k"), so spacing a word out does not hide it.
  for v_i in 1 .. coalesce(pg_catalog.array_length(v_parts, 1), 0) loop
    v_part := v_parts[v_i];
    v_candidates := v_candidates || beachhero_private.name_readings(v_part);
    if pg_catalog.char_length(v_part) <= 2 then
      v_run := v_run || v_part;
      if v_i = pg_catalog.array_length(v_parts, 1) or pg_catalog.char_length(v_parts[v_i + 1]) > 2 then
        if pg_catalog.char_length(v_run) > pg_catalog.char_length(v_part) then
          v_candidates := v_candidates || beachhero_private.name_readings(v_run);
        end if;
        v_run := '';
      end if;
    else
      v_run := '';
    end if;
  end loop;

  foreach v_reading in array v_candidates loop
    if exists (select 1 from beachhero_private.name_policy_terms where kind = 'staffpart' and term = v_reading) then
      return 'reserved';
    end if;
    v_checked := v_reading;
    for v_allow in select term from beachhero_private.name_policy_terms where kind = 'allow' loop
      v_checked := pg_catalog.replace(v_checked, v_allow, '_');
    end loop;
    if exists (
      select 1 from beachhero_private.name_policy_terms t
      where (t.kind = 'contains' and (pg_catalog.strpos(v_checked, t.term) > 0
              or (t.swaps and pg_catalog.strpos(pg_catalog.translate(v_checked, 'kv', 'cu'), pg_catalog.translate(t.term, 'kv', 'cu')) > 0)))
         or (t.kind = 'whole' and (t.term = v_checked
              or (t.swaps and pg_catalog.translate(t.term, 'kv', 'cu') = pg_catalog.translate(v_checked, 'kv', 'cu'))))
    ) then return 'inappropriate'; end if;
  end loop;
  return 'ok';
end;
$$;

-- The four-argument form from the first version of 20261206100000 goes; the six-argument
-- form replaces it. The older two-argument call still resolves to it through defaults.
drop function if exists public.save_public_profile(text, text, text, boolean);
-- Each detail is changed only when its flag says so, so a form that is out of date
-- (another tab removed the handle, renamed or edited the bio) sends and commits only
-- what its owner touched and cannot write the rest back:
--   p_change_username / p_change_bio default to true, so the earlier two-argument
--   call (username and bio) works as before; p_change_instagram defaults to false so
--   it can neither erase nor publish a saved handle. An empty p_instagram with
--   p_change_instagram true removes it.
-- The owner row is locked before the saved username is read, so two saves of one
-- account run one after the other and the "name already yours" exception is judged
-- against the latest name, never a name another save just gave up.
create or replace function public.save_public_profile(
  p_username text, p_bio text, p_instagram text default null, p_change_instagram boolean default false,
  p_change_username boolean default true, p_change_bio boolean default true
)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_username text := pg_catalog.btrim(p_username);
  v_bio text := nullif(pg_catalog.btrim(pg_catalog.replace(pg_catalog.replace(p_bio, E'\r\n', E'\n'), E'\r', E'\n'), E' \t\n'), '');
  v_handle text;
  v_current text;
begin
  if v_owner is null then return 'inactive'; end if;
  -- An explicit NULL is not "no": refuse it before anything is read or written.
  if p_change_username is null or p_change_bio is null or p_change_instagram is null then
    return 'invalid_request';
  end if;
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(v_owner));
  if not beachhero_private.account_active(v_owner) then return 'inactive'; end if;

  if p_change_username then
    if v_username is null or v_username collate pg_catalog."C" !~ '^[A-Za-z][A-Za-z0-9_]{2,29}$' then
      return 'invalid';
    end if;
    v_username := pg_catalog.lower(v_username collate pg_catalog."C");
  end if;
  if p_change_bio and pg_catalog.char_length(v_bio) > 280 then return 'bio_invalid'; end if;
  if p_change_instagram then
    if nullif(pg_catalog.btrim(p_instagram, E' \t\r\n'), '') is null then
      v_handle := null;
    else
      v_handle := beachhero_private.clean_instagram_handle(p_instagram);
      if v_handle is null then return 'instagram_invalid'; end if;
    end if;
  end if;

  -- NO KEY UPDATE conflicts with another save of this row but not with the foreign-key
  -- checks of uploads, so it serializes profile saves only.
  select username into v_current from public.profiles where id = v_owner for no key update;
  if not found then return 'inactive'; end if;
  if not p_change_username then
    -- Nothing to change a username for: a save that carries none needs one on file.
    if v_current is null then return 'invalid'; end if;
    v_username := v_current;
  elsif v_current is distinct from v_username then
    -- A name that is already yours stays yours when you edit something else. A new name
    -- must pass the reserved list and the policy.
    case beachhero_private.profile_name_check(v_username)
      when 'reserved' then return 'reserved';
      when 'inappropriate' then return 'inappropriate';
      else null;
    end case;
  end if;

  -- Details that are not being changed are left out of the row's new version, whatever else
  -- has happened to it since this call began.
  update public.profiles set
    username = v_username,
    bio = case when p_change_bio then v_bio else bio end,
    instagram_handle = case when p_change_instagram then v_handle else instagram_handle end
  where id = v_owner;
  return case when found then 'saved' else 'inactive' end;
exception
  when unique_violation then return 'taken';
  when check_violation then return 'invalid';
end;
$$;

revoke all on function beachhero_private.name_readings(text), beachhero_private.profile_name_check(text)
  from public, anon, authenticated;
revoke all on function public.save_public_profile(text, text, text, boolean, boolean, boolean)
  from public, anon, authenticated;
grant execute on function public.save_public_profile(text, text, text, boolean, boolean, boolean) to authenticated;
