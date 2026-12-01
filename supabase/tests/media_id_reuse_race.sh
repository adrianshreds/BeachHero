#!/usr/bin/env bash
# TES-3: two real sessions. One deletes a hidden upload (or its whole account)
# and has not committed; the other inserts a record with the same media id for
# another owner and waits. Once the deletion commits the insert must be refused,
# or the deletion's cleanup could remove the new owner's hidden file.
# Synthetic users only; run against a disposable database: media_id_reuse_race.sh <url>
set -euo pipefail
url="$1"
sql() { PGAPPNAME="${2:-tes3_race}" timeout 60 psql "$url" -X -q -At -v ON_ERROR_STOP=1 <<< "$1"; }
media() {
  echo "insert into public.media_assets(id,photographer_id,beach_id,media_type,storage_bucket,storage_path,visibility,moderation_status,status,capture_local_date,declared_byte_size,content_type)
    values ('$1','$2',(select id from public.beaches where is_public order by id limit 1),'photo','media-private','$2/'||gen_random_uuid()||'.jpg','private','removed','ready',current_date,1024,'image/jpeg');"
}
for isolation in "read committed" "repeatable read"; do
  for deletion in account upload; do
    read -r owner other id < <(sql "select gen_random_uuid()||' '||gen_random_uuid()||' '||gen_random_uuid()")
    sql "insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
      select u,'authenticated','authenticated',u||'@example.test','{}','{}',now(),now() from unnest(array['$owner','$other']::uuid[]) u;
      $(media "$id" "$owner")"
    if [ "$deletion" = account ]; then remove="delete from auth.users where id='$owner'"; else remove="delete from public.media_assets where id='$id'"; fi
    # Holds its deletion until the other session is seen waiting for it.
    sql "begin; $remove; select pg_advisory_lock(7503);
      do \$\$ begin
        for i in 1..300 loop
          perform pg_stat_clear_snapshot();
          if exists (select 1 from pg_stat_activity where application_name='tes3_reuse' and wait_event_type='Lock') then return; end if;
          perform pg_sleep(0.1);
        end loop;
        raise exception 'the second session never waited';
      end \$\$; commit;" tes3_deleter > /dev/null &
    deleter=$!
    if out="$(sql "do \$\$ begin
        for i in 1..300 loop
          if exists (select 1 from pg_locks where locktype='advisory' and objid=7503 and granted) then return; end if;
          perform pg_sleep(0.1);
        end loop;
        raise exception 'the first session never started';
      end \$\$;
      begin isolation level $isolation; select 1 from public.beaches limit 1; $(media "$id" "$other") commit;" tes3_reuse 2>&1)"; then
      echo "FAIL: $isolation, $deletion: the media id was used again"; exit 1
    fi
    wait "$deleter"
    case "$out" in *"this media id was already used"*) ;; *) echo "FAIL: $isolation, $deletion: $out"; exit 1 ;; esac
    [ "$(sql "select count(*) from public.media_assets where id='$id'")" = 0 ] || { echo "FAIL: record exists"; exit 1; }
    sql "delete from auth.users where id in ('$owner','$other'); delete from public.account_storage_cleanups where user_id in ('$owner','$other');"
    echo "ok: $isolation, $deletion: refused after waiting"
  done
done
