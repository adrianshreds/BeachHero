#!/usr/bin/env bash
# Private rehearsal of deploy/recovery/restore-proof.sh on throwaway PostgreSQL 17 containers (Docker, no published
# port except a loopback one for the migrations, synthetic data only, everything removed at the end).
#
# It builds a primary with WAL archiving and the real migrations, takes a base backup, then commits an "owner
# deletion" AFTER the backup (a synthetic row; ids only), and runs the capture. Then it restores the backup in
# several ways and expects:
#   complete       full archive, default target                -> PROVEN, the deletion is included, release works
#   insufficient   archive missing the committed tail           -> REFUSED (the deleted row is back in that copy)
#   missing        no record / no session                      -> REFUSED
#   wrong history  PITR fork before the final position         -> REFUSED
#                  a stale copy that went on writing on the SAME timeline past the final position -> REFUSED (fence)
#                  another cluster carrying a forged fence row -> REFUSED (system identifier)
#                  a forged nonce in the record                -> REFUSED
#   capture        refuses while another session is connected or a prepared transaction is pending, while the final
#                  segment is not archived, and while the backup repository (pgBackRest info, a stand-in here) is behind;
#                  a retry in the same session then succeeds and still restores the logins blocked by earlier attempts
#   enforcement    systemd units (user manager) shaped like beachhero.service and beachhero-media-expiry.service:
#                  skipped while the marker exists, failed by gate-check while the session is open, run after release
# Usage (repository root, Docker running): deploy/recovery/restore-proof.rehearsal.sh [evidence-dir]
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
PROOF=$ROOT/deploy/recovery/restore-proof.sh
IMAGE=${BEACHHERO_TEST_POSTGRES_IMAGE:-postgres:17}
EVIDENCE=${1:-}
export PATH=/home/adrian/.local/share/mise/installs/node/22/bin:$PATH
W=$(mktemp -d /tmp/bh-restore-proof.XXXXXX); chmod 0777 "$W"
TAG=bhrp$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')
PASS=0; FAIL=0
UNITDIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/systemd/user
cleanup() {
  for c in P R Q; do docker rm -f "$TAG-$c" >/dev/null 2>&1 || true; done
  docker run --rm -v "$W:/work" "$IMAGE" sh -c 'rm -rf /work/* /work/.[!.]*' >/dev/null 2>&1 || true
  rm -rf "$W"
  rm -f "$UNITDIR/$TAG-app.service" "$UNITDIR/$TAG-expiry.service"; systemctl --user daemon-reload 2>/dev/null || true
}
trap cleanup EXIT
ok() { PASS=$((PASS + 1)); echo "ok   $*"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL $*"; }
psqlc() { local c=$1; shift; docker exec -i "$TAG-$c" psql -X -q -At -v ON_ERROR_STOP=1 -U postgres -d beachhero "$@"; }
waitup() {   # container, want_recovery(f|t|any)
  for _ in $(seq 1 120); do
    r=$(docker exec "$TAG-$1" psql -X -At -U postgres -d beachhero -c "select pg_is_in_recovery()" 2>/dev/null || true)
    if [ -n "$r" ] && { [ "$2" = any ] || [ "$r" = "$2" ]; }; then return 0; fi
    if ! docker inspect "$TAG-$1" >/dev/null 2>&1; then break; fi
    sleep 0.5
  done
  echo "--- $1 did not come up as expected"; docker logs "$TAG-$1" 2>&1 | tail -20; return 1
}
# Restore the base backup into /work/<name> and start container R on it. $2 = archive dir, $3 = extra recovery settings
restore() {
  docker rm -f "$TAG-R" >/dev/null 2>&1 || true
  docker run --rm --user postgres -v "$W:/work" "$IMAGE" sh -c "rm -rf /work/$1 && cp -a /work/base /work/$1 && chmod 0700 /work/$1 \
    && ${4:-touch /work/$1/recovery.signal} && printf '%s\n' \"restore_command = 'cp /work/$2/%f %p'\" $3 >> /work/$1/postgresql.auto.conf"
  docker run -d --name "$TAG-R" --user postgres -e PGDATA="/work/$1" -v "$W:/work" "$IMAGE" postgres -D "/work/$1" \
    -c archive_mode=off -c listen_addresses='' -c max_prepared_transactions=5 >/dev/null
}
env_for() { echo "BH_PSQL=docker exec -i $TAG-$1 psql -U postgres -d beachhero"; }
proof() {   # container, state dir, args...
  local c=$1 d=$2; shift 2
  env "$(env_for "$c")" BH_RECOVERY_DIR="$d" BH_RESTORE_MARKER="$W/state-marker" BH_ARCHIVE_WAIT="${RP_WAIT:-60}" \
    BH_PGBACKREST="$W/fake-pgbackrest" "$PROOF" "$@"
}
expect_refused() {   # label, container, state dir, command, expected text
  local out; if out=$(proof "$2" "$3" "$4" 2>&1); then bad "$1: accepted ($out)"; return; fi
  if grep -q -- "$5" <<<"$out"; then ok "$1: refused ($(grep -m1 -o -- "$5.*" <<<"$out" | cut -c1-140))"; else bad "$1: refused for another reason: $out"; fi
}

echo "== primary with WAL archive and the real migrations ($IMAGE)"
install -d -m 0777 "$W/archive"
# Stand-in for 'pgbackrest --stanza=main info --output=json' (same JSON shape: stanza list, archive[].max): "good" reports the
# newest segment really in the archive directory, "behind" reports an old one.
echo good >"$W/fake-mode"
cat >"$W/fake-pgbackrest" <<FAKE
#!/bin/sh
[ "\$1 \$2" = "info --output=json" ] || exit 2
if [ "\$(cat $W/fake-mode)" = good ]; then max=\$(ls $W/archive | grep -E '^[0-9A-F]{24}\$' | sort | tail -1); else max=000000010000000000000001; fi
printf '[{"archive":[{"database":{"id":1,"repo-key":1},"id":"17-1","max":"%s","min":"000000010000000000000001"}],"name":"main","status":{"code":0}}]\n' "\$max"
FAKE
chmod 0755 "$W/fake-pgbackrest"
PW=$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')
docker run -d --name "$TAG-P" -p 127.0.0.1::5432 -e POSTGRES_PASSWORD="$PW" -e POSTGRES_DB=beachhero -v "$W:/work" "$IMAGE" \
  -c wal_level=replica -c archive_mode=on -c "archive_command=test ! -f /work/archive/%f && cp %p /work/archive/%f" \
  -c max_prepared_transactions=5 >/dev/null
waitup P f
PORT=$(docker port "$TAG-P" 5432/tcp | head -1 | sed 's/.*://')
for _ in $(seq 1 60); do BEACHHERO_ADMIN_DB_URL="postgresql://postgres:$PW@127.0.0.1:$PORT/beachhero" \
  node --experimental-strip-types "$ROOT/apps/web/scripts/db-migrate.mts" >"$W/migrate.log" 2>&1 && break; sleep 1; done
tail -1 "$W/migrate.log"
psqlc P <<'SQL'
create role bh_app login password 'rehearsal-only'; create role bh_better_auth_app login password 'rehearsal-only';
create role bh_sweep login password 'rehearsal-only';
create schema rehearsal;
create table rehearsal.items (id int primary key, note text);
insert into rehearsal.items values (1, 'kept'), (2, 'deleted by its owner after the backup'), (3, 'kept');
grant usage on schema rehearsal to bh_app; grant select on rehearsal.items to bh_app;
SQL
docker exec -u postgres "$TAG-P" pg_basebackup -U postgres -D /work/base -X stream -c fast
SEG=$(psqlc P -c "select pg_walfile_name(pg_switch_wal())")
for _ in $(seq 1 60); do [ "$(psqlc P -c "select coalesce(last_archived_wal, '') >= '$SEG' from pg_stat_archiver")" = t ] && break; sleep 0.5; done
PRE=$(psqlc P -c "select pg_current_wal_lsn()")
# The stale archive: everything up to here, nothing after.
docker exec -u postgres "$TAG-P" sh -c 'mkdir /work/archive-stale && cp /work/archive/* /work/archive-stale/'
psqlc P -c "delete from rehearsal.items where id = 2"
echo "owner deletion committed after the backup (position before it: $PRE)"

echo "== capture on the old primary"
S=$W/state; install -d -m 0700 "$S"
proof P "$S" begin >/dev/null
expect_refused "capture without the restore marker" P "$S" capture "restore marker"
touch "$W/state-marker"
docker exec -d "$TAG-P" psql -U postgres -d beachhero -c "select pg_sleep(600)"
docker exec -d -e PGPASSWORD=rehearsal-only "$TAG-P" psql -h 127.0.0.1 -U bh_app -d beachhero -c "select pg_sleep(600)"
sleep 1
expect_refused "capture while another session is connected" P "$S" capture "other database session"
[ "$(psqlc P -c "select count(*) from pg_stat_activity where usename = 'bh_app'")" = 0 ] && ok "the application login's session was ended" || bad "bh_app still connected"
[ "$(psqlc P -c "select rolcanlogin from pg_roles where rolname = 'bh_app'")" = f ] && ok "application logins stay blocked after a refused capture" || bad "bh_app can log in"
psqlc P -c "select pg_terminate_backend(pid) from pg_stat_activity where query like 'select pg_sleep%' and pid <> pg_backend_pid()" >/dev/null
psqlc P <<'SQL'
begin; insert into rehearsal.items values (9, 'prepared'); prepare transaction 'rehearsal';
SQL
expect_refused "capture while a prepared transaction is pending" P "$S" capture "prepared transaction"
psqlc P -c "rollback prepared 'rehearsal'"
chmod 0555 "$W/archive"   # the archiver cannot write: the final segment never reaches the archive
RP_WAIT=3 expect_refused "capture while the final segment cannot be archived" P "$S" capture "is not archived after"
[ ! -e "$S/final-position.$(cat "$S/session")" ] && ok "no record written by a refused capture" || bad "record written by a refused capture"
chmod 0777 "$W/archive"
echo behind >"$W/fake-mode"
expect_refused "capture while the backup repository is behind" P "$S" capture "pgBackRest repository archive max"
echo good >"$W/fake-mode"
# The logins stay blocked from the refused attempts; the retry below must still record them, so release restores them.
if out=$(proof P "$S" capture 2>&1); then ok "capture: $(grep -o 'CAPTURED.*' <<<"$out")"; else bad "capture: $out"; fi
REC=$(ls "$S"/final-position.*)
[ "$(stat -c %a "$REC")" = 400 ] && ok "record is read-only for its owner (0400)" || bad "record mode $(stat -c %a "$REC")"
grep -qx 'blocked_roles=bh_app bh_better_auth_app bh_sweep' "$REC" && ok "retried capture remembers the logins blocked by the refused attempts" || bad "blocked roles: $(grep blocked_roles "$REC")"
grep -qE '^archived=yes$' "$REC" && grep -qE '^repo_archive_max=[0-9A-F]{24}$' "$REC" && grep -q '^audit_checkpoint=.*never proof' "$REC" \
  && ok "record has archived=yes, the repository max $(sed -n 's/^repo_archive_max=//p' "$REC") and an audit-only checkpoint" || bad "record fields: $(grep -v nonce "$REC" | paste -sd' ')"
expect_refused "a second capture in the same session" P "$S" capture "already has a record"
if out=$(proof P "$S" verify 2>&1); then ok "the old primary itself verifies (same timeline): $(cut -c1-120 <<<"$out")"; else bad "old primary: $out"; fi
docker stop "$TAG-P" >/dev/null
SID=$(cat "$S/session"); NONCE=$(sed -n 's/^nonce=//p' "$REC"); SYSID=$(sed -n 's/^system_identifier=//p' "$REC")

echo "== enforcement units (user manager), session open, marker present"
install -d "$UNITDIR"
for u in app expiry; do cat >"$UNITDIR/$TAG-$u.service" <<U
[Unit]
Description=BeachHero restore-proof rehearsal ($u, shaped like the VPS unit)
ConditionPathExists=!$W/state-marker
[Service]
Type=oneshot
Environment=BH_RECOVERY_DIR=$S BH_RESTORE_MARKER=$W/state-marker
ExecStartPre=$PROOF gate-check
ExecStart=/bin/sh -c 'echo started >> $W/$u-started'
U
done
systemctl --user daemon-reload
unit_state() { systemctl --user show "$TAG-$1.service" -p ConditionResult -p Result --value | paste -sd' '; }
for u in app expiry; do
  systemctl --user start "$TAG-$u.service" 2>/dev/null || true
  [ ! -e "$W/$u-started" ] && ok "$u unit with the marker present: not started ($(unit_state $u))" || bad "$u started under the marker"
done
rm "$W/state-marker"
for u in app expiry; do
  systemctl --user reset-failed "$TAG-$u.service" 2>/dev/null || true
  systemctl --user start "$TAG-$u.service" 2>/dev/null && bad "$u start succeeded with an open session" || true
  [ ! -e "$W/$u-started" ] && ok "$u unit with the marker gone but the session unproven: refused by gate-check ($(unit_state $u))" || bad "$u started with an open session"
done
touch "$W/state-marker"

echo "== insufficient: the archive misses the committed tail"
restore r-stale archive-stale ""; waitup R f
expect_refused "restore short of the final position" R "$S" verify "before the final position"
expect_refused "restore short of the final position (fence)" R "$S" verify "fence row of this session is missing"
[ "$(psqlc R -c "select count(*) from rehearsal.items where id = 2")" = 1 ] && ok "why: in that copy the owner's deleted row is back" || bad "stale copy lacks the row"
expect_refused "release of an unproven restore" R "$S" release "not proven"

echo "== wrong history: point-in-time fork before the final position"
restore r-fork archive "\"recovery_target_lsn = '$PRE'\" \"recovery_target_action = 'promote'\""; waitup R f
psqlc R -c "insert into rehearsal.items values (7, 'written on the fork')"
expect_refused "fork before the final position" R "$S" verify "before the final position"

echo "== wrong history: stale copy that kept writing on the same timeline past the final position"
restore r-same archive "" "true"; waitup R f
FINAL=$(sed -n 's/^final_lsn=//p' "$REC")
for _ in $(seq 1 40); do
  [ "$(psqlc R -c "select pg_current_wal_lsn() >= '$FINAL'::pg_lsn")" = t ] && break
  psqlc R -c "insert into rehearsal.items select 100 + coalesce(max(id), 0), 'filler' from rehearsal.items; select pg_switch_wal()" >/dev/null
done
psqlc R -c "select 'same-timeline copy now at ' || pg_current_wal_lsn() || ' on timeline ' || substr(pg_walfile_name(pg_current_wal_lsn()), 1, 8)"
expect_refused "same timeline, position passed, never had the fence" R "$S" verify "fence row of this session is missing"

echo "== wrong history: another cluster with a forged fence row"
docker run -d --name "$TAG-Q" -e POSTGRES_PASSWORD="$PW" -e POSTGRES_DB=beachhero -p 127.0.0.1::5432 "$IMAGE" >/dev/null; waitup Q f
QPORT=$(docker port "$TAG-Q" 5432/tcp | head -1 | sed 's/.*://')
for _ in $(seq 1 60); do BEACHHERO_ADMIN_DB_URL="postgresql://postgres:$PW@127.0.0.1:$QPORT/beachhero" \
  node --experimental-strip-types "$ROOT/apps/web/scripts/db-migrate.mts" >/dev/null 2>&1 && break; sleep 1; done
psqlc Q -c "insert into beachhero_private.restore_fences (session_id, nonce) values ('$SID', '$NONCE')"
for _ in $(seq 1 40); do
  [ "$(psqlc Q -c "select pg_current_wal_lsn() >= '$FINAL'::pg_lsn")" = t ] && break
  psqlc Q -c "set client_min_messages = warning; create table if not exists f (x int); insert into f values (1); select pg_switch_wal()" >/dev/null
done
expect_refused "another cluster" Q "$S" verify "wrong cluster"

echo "== complete: full archive, default target"
restore r-full archive ""; waitup R f
expect_refused "forged nonce in the record" R "$(install -d -m 0700 "$W/state-forged" && cp "$S/session" "$W/state-forged/" \
  && sed "s/^nonce=.*/nonce=$(printf 'f%.0s' $(seq 1 64))/" "$REC" >"$W/state-forged/$(basename "$REC")" \
  && chmod 0400 "$W/state-forged/$(basename "$REC")" && echo "$W/state-forged")" verify "fence row of this session is missing"
install -d -m 0700 "$W/state-nocapture"; proof R "$W/state-nocapture" begin >/dev/null
expect_refused "no record for the open session" R "$W/state-nocapture" verify "no final-position record"
expect_refused "no session at all" R "$W/state-none" verify "no open recovery session"
if out=$(proof R "$S" verify 2>&1); then ok "complete restore: $out"; else bad "complete restore: $out"; fi
[ "$(psqlc R -c "select count(*) from rehearsal.items where id = 2")" = 0 ] && ok "the owner deletion made after the backup is included" || bad "deleted row is back"
[ "$(psqlc R -c "select rolcanlogin from pg_roles where rolname = 'bh_app'")" = f ] && ok "the restored copy keeps application logins blocked until release" || bad "bh_app login open before release"
for u in app expiry; do systemctl --user start "$TAG-$u.service" 2>/dev/null || true; done
[ ! -e "$W/app-started" ] && [ ! -e "$W/expiry-started" ] && ok "proven but not released: units still not started" || bad "a unit started before release"
rm "$W/state-marker"
if out=$(proof R "$S" release 2>&1); then ok "release: $(grep -o 'RELEASED.*' <<<"$out")"; else bad "release: $out"; fi
[ "$(psqlc R -c "select rolcanlogin from pg_roles where rolname = 'bh_app'")" = t ] && ok "application logins restored" || bad "bh_app still blocked"
[ "$(psqlc R -c "select released_at is not null from beachhero_private.restore_fences where session_id = '$SID'")" = t ] && ok "fence marked released" || bad "fence not released"
REL=$S/released.$SID
[ "$(stat -c %a "$REL" 2>/dev/null)" = 400 ] && grep -qE '^verified_switchpoint=[0-9A-F]+/[0-9A-F]+$' "$REL" && grep -qE '^verified_timeline=[0-9]+$' "$REL" \
  && ok "release keeps what verify saw: $(grep -E '^(verified|recorded)_' "$REL" | paste -sd' ')" || bad "released file: $(cat "$REL" 2>&1 | paste -sd' ')"
for u in app expiry; do
  systemctl --user reset-failed "$TAG-$u.service" 2>/dev/null || true
  systemctl --user start "$TAG-$u.service" && [ -e "$W/$u-started" ] && ok "$u unit starts after release" || bad "$u unit did not start after release"
done
expect_refused "a released session cannot be verified again" R "$S" verify "no open recovery session"

echo; echo "restore-proof rehearsal: $PASS passed, $FAIL failed"
if [ -n "$EVIDENCE" ]; then mkdir -p "$EVIDENCE"; sed 's/^nonce=.*/nonce=(redacted)/' "$REC" >"$EVIDENCE/sample-record.txt"; cp "$REL" "$EVIDENCE/sample-released.txt" 2>/dev/null; chmod 0644 "$EVIDENCE"/sample-*.txt 2>/dev/null || true; fi
[ "$FAIL" = 0 ]
