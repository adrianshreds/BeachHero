#!/usr/bin/env bash
# Private rehearsal of deploy/recovery/restore-proof.sh (v2) and the runbook candidates in deploy/recovery/runbook/ on throwaway
# PostgreSQL 17 containers. Docker only, synthetic rows only, loopback port for the Node entry points, everything removed at the end.
#
# The rehearsal copy of the proof differs from the production file ONLY in the block between "production constants (BEGIN)" and
# "(END)" (checked below): paths under a private temporary directory, the cluster inside a container (each container plays one host
# with its data directory at /work/pgdata, port 5432), a pgBackRest stand-in with the installed 2.58 "info --output=json" layout
# (several db[] / archive[] entries, one of them another system on a later timeline) and systemd user-manager units shaped like the
# VPS ones. The production file itself is then run unchanged, as root, inside a postgres:17 container with a hostile environment.
#
#   pin and gate     missing pin = unsupported startup; first-install pin; a second pin refused; missing hooks refused
#   unbound source   wrong system, promoted stale copy, same-timeline older copy, unreachable source, repository down, no entry
#                    for this system: capture refused, nothing fenced or recorded
#   interlock        a concurrent deploy (the runbook lib.sh lock) refuses begin/capture; the marker refuses every runbook entry,
#                    also a first install without the proof tool; a pin without the tool refuses
#   capture          prepared transaction, archive down, repository behind: refused, no record; retry succeeds and the repository
#                    max comes from this system's entry (not the other system's later timeline)
#   after the fence  a new superuser connection, the application login, the real delete-account.mts, db-migrate.mts and
#                    provision-roles.sql are refused by the database; the runbook lock refuses; units skipped (marker) or refused
#                    (gate) also with the marker removed by hand
#   restore          no record, a running cluster that is not the fenced source, an incomplete archive (deleted row back,
#                    NOT PROVEN, gate and release refused), retry with the full archive (PROVEN, deletion included, still fenced)
#   release          refused when the installed guard or a hook is not the candidate; then reopens, moves the pin, units start
#   unsupported      missing pin, database down, a hand restore (new timeline), an old database image behind the repository:
#                    refused. LIMIT (expected): a whole-host rollback (pin, repository and database together) and a pre-HERO-16
#                    image (no hooks) are not detectable from inside the image: whole-host restore stays on hold.
#   production       the unchanged file: non-root refused; as root with a hostile environment (PATH, BASH_ENV, exported
#                    functions, PG*, fixture variables) it uses only its fixed paths, cluster, repository identity and checks.
# Usage (repository root, Docker running, systemd user manager): deploy/recovery/restore-proof.rehearsal.sh [evidence-dir]
#        needs apps/web dependencies (npm ci in apps/web) for the real migrations; TMPDIR=<disk dir> when /tmp is a small tmpfs
set -Eeuo pipefail
trap 'echo "ERROR: line $LINENO: $BASH_COMMAND" >&2' ERR
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
PROOF=$ROOT/deploy/recovery/restore-proof.sh
LIB=$ROOT/deploy/recovery/runbook/lib.sh
IMAGE=postgres:17
EVIDENCE=${1:-}
export PATH=/home/adrian/.local/share/mise/installs/node/22/bin:$PATH
W=$(mktemp -d "${TMPDIR:-/tmp}/bh-rp2.XXXXXX"); chmod 0755 "$W"   # TMPDIR on disk when /tmp is a small tmpfs
H=$W/host; SH=$W/shared
TAG=bhrp$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')
UNITDIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/systemd/user
PASS=0; FAIL=0; LIMITS=0
cleanup() {
  if [ -n "${KEEP_REHEARSAL:-}" ]; then echo "kept $W (containers $TAG-*)"; return 0; fi
  for c in P Q S1 S2 S3 PROD; do docker rm -f "$TAG-$c" >/dev/null 2>&1 || true; done
  docker run --rm -v "$W:/w" "$IMAGE" sh -c 'rm -rf /w/* /w/.[!.]*' >/dev/null 2>&1 || true
  rm -rf "$W"
  rm -rf "$UNITDIR/$TAG-app.service" "$UNITDIR/$TAG-expiry.service" "$UNITDIR/$TAG-app.service.d" "$UNITDIR/$TAG-expiry.service.d"
  systemctl --user daemon-reload 2>/dev/null || true
}
trap cleanup EXIT
ok() { PASS=$((PASS + 1)); echo "ok   $*"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL $*"; }
limit() { LIMITS=$((LIMITS + 1)); echo "LIMIT (expected) $*"; }
check() { local l=$1; shift; if "$@"; then ok "$l"; else bad "$l"; fi; }
pgx() { local c=$1; shift; docker exec -u postgres "$TAG-$c" "$@"; }
psqlc() { local c=$1 d=$2; shift 2; docker exec -i -u postgres "$TAG-$c" psql -X -q -At -v ON_ERROR_STOP=1 -h /var/run/postgresql -d "$d" "$@"; }
pg_up() { pgx "$1" pg_ctl -D /work/pgdata -l /work/pg.log -w -t 120 start >/dev/null; }
pg_down() { pgx "$1" pg_ctl -D /work/pgdata -m fast -w stop >/dev/null; }
host() { install -d -m 0777 "$W/vol-$1"; docker run -d --name "$TAG-$1" ${2:-} -v "$W/vol-$1:/work" -v "$SH:/shared" "$IMAGE" sleep infinity >/dev/null; }
target() { echo "$TAG-$1" >"$H/target"; }
wait_primary() { for _ in $(seq 1 240); do [ "$(psqlc "$1" postgres -c 'select pg_is_in_recovery()' 2>/dev/null)" = f ] && return 0; sleep 0.5; done; return 1; }
wait_archived() {   # container: switch and wait until that segment is in the archive
  local seg; seg=$(psqlc "$1" postgres -c "select pg_logical_emit_message(false, 'rehearsal', 'switch')" -c "select pg_walfile_name(pg_switch_wal())" | tail -1)
  for _ in $(seq 1 120); do [ -e "$SH/archive/$seg" ] && return 0; sleep 0.5; done; return 1
}
fenced_state() { psqlc P postgres -c "select datallowconn from pg_database where datname = 'beachhero'"; }
proof() { "$H/sbin/beachhero-restore-proof" "$@"; }
expect_refused() {   # label, expected ERE, command...
  local l=$1 e=$2 out; shift 2
  if out=$("$@" 2>&1); then bad "$l: accepted ($(tail -1 <<<"$out" | cut -c1-200))"; return 0; fi
  if grep -qE -- "$e" <<<"$out"; then ok "$l: refused ($(grep -m1 -oE -- "$e.*" <<<"$out" | cut -c1-170))"
  else bad "$l: refused for another reason: $(tr '\n' ' ' <<<"$out" | cut -c1-500)"; fi
}
expect_ok() {   # label, expected ERE, command...
  local l=$1 e=$2 out; shift 2
  if out=$("$@" 2>&1) && grep -qE -- "$e" <<<"$out"; then ok "$l: $(grep -m1 -oE -- "$e.*" <<<"$out" | cut -c1-170)"
  else bad "$l: $(tr '\n' ' ' <<<"$out" | cut -c1-500)"; fi
}
maint() { bash -c ". '$W/lib-test.sh'; maint_lock $1; echo LOCK-TAKEN"; }

echo "== rehearsal copy of the proof: only the production constants block is replaced"
install -d -m 0700 "$H" "$H/sbin" "$H/etc" "$H/data" "$H/run" "$H/current/deploy/recovery"
install -d -m 0777 "$SH" "$SH/archive" "$W/media"
echo 120 >"$H/archive-wait"
cat >"$W/test-constants" <<EOF
PATH=/usr/sbin:/usr/bin:/sbin:/bin; export PATH
MODE=rehearsal
DB=beachhero
PG_DATA=/work/pgdata
PG_SOCKET=/var/run/postgresql
PG_PORT=5432
PG_UNIT=rehearsal-container
PGBR_CONF=$H/pgbackrest.conf
PGBR_STANZA=main
PGBR_REPO=/shared/repo
STATE=$H/state
MARKER=$H/data/RESTORE-IN-PROGRESS
PIN=$H/etc/recovery-pin
LOCK=$H/run/maintenance.lock
INSTALLED=$H/sbin/beachhero-restore-proof
RELEASE_COPY=$H/current/deploy/recovery/restore-proof.sh
UNIT_DIR=$UNITDIR
GUARDED_UNITS="$TAG-app $TAG-expiry"
EXPIRY_UNIT=$TAG-expiry
EXPIRY_ENV=$H/etc/media-sweep.env
ARCHIVE_WAIT=\$(cat $H/archive-wait)
GATE_WAIT=3
RESTORE_WAIT=300
OWNER_UID=$(id -u)
need_owner() { :; }
sql() { docker exec -i -u postgres "\$(cat $H/target)" env -i PATH=/usr/lib/postgresql/17/bin:/usr/bin:/bin LC_ALL=C.UTF-8 psql -X -q -At -v ON_ERROR_STOP=1 -h "\$PG_SOCKET" -p "\$PG_PORT" -U postgres -d postgres "\$@"; }
pgbr() { $H/fake-pgbackrest --config="\$PGBR_CONF" --stanza="\$PGBR_STANZA" --repo1-path="\$PGBR_REPO" --repo=1 "\$@"; }
pg_can_read() { test -r "\$1"; }
unit_query() { systemctl --user "\$1" "\$2" 2>/dev/null || true; }
cluster_stop() { docker exec -u postgres "\$(cat $H/target)" pg_ctl -D "\$PG_DATA" -m fast -w stop >/dev/null; }
cluster_start() { docker exec -u postgres "\$(cat $H/target)" pg_ctl -D "\$PG_DATA" -l /work/pg.log -W start >/dev/null; }
cluster_restore() { pgbr --pg1-path="\$PG_DATA" --type=default --target-timeline="\$1" --delta restore; }
EOF
awk -v blk="$W/test-constants" '
  /^# >>> production constants \(BEGIN\)/ { print; while ((getline l < blk) > 0) print l; skip = 1; next }
  /^# <<< production constants \(END\)/ { skip = 0 }
  !skip { print }' "$PROOF" >"$H/sbin/beachhero-restore-proof"
chmod 0755 "$H/sbin/beachhero-restore-proof"
cp "$H/sbin/beachhero-restore-proof" "$H/current/deploy/recovery/restore-proof.sh"
strip() { sed '/^# >>> production constants (BEGIN)/,/^# <<< production constants (END)/d' "$1"; }
check "outside the constants block the rehearsal copy is byte-identical to the production file" \
  cmp -s <(strip "$PROOF") <(strip "$H/sbin/beachhero-restore-proof")
awk '
  /^# >>> recovery interlock constants \(BEGIN\)/ { print; print "BH_PROOF='"$H"'/sbin/beachhero-restore-proof"; print "BH_MARKER='"$H"'/data/RESTORE-IN-PROGRESS"
    print "BH_LOCK='"$H"'/run/maintenance.lock"; print "BH_PIN='"$H"'/etc/recovery-pin"; print "BH_REOPEN='"$H"'/state/reopen-pending"
    print "BH_STATE='"$H"'/state"; print "BH_PGBR_CONF='"$H"'/pgbackrest.conf"; skip = 1; next }
  /^# <<< recovery interlock constants \(END\)/ { skip = 0 }
  !skip { print }' "$LIB" >"$W/lib-test.sh"
check "runbook lib.sh rehearsal copy differs only in its interlock constants" \
  cmp -s <(sed '/^# >>> recovery interlock constants (BEGIN)/,/^# <<< recovery interlock constants (END)/d' "$LIB") \
         <(sed '/^# >>> recovery interlock constants (BEGIN)/,/^# <<< recovery interlock constants (END)/d' "$W/lib-test.sh")
printf '[global]\nrepo1-path=/shared/repo\nrepo1-retention-full=2\n\n[main]\npg1-path=/work/pgdata\n' >"$H/pgbackrest.conf"; chmod 0600 "$H/pgbackrest.conf"

# pgBackRest stand-in: checks the pinned --config/--stanza/--repo1-path on every call; "info --output=json" in the 2.58 layout with two
# db[] entries (another system with WAL on timeline 5, and this system), "restore" rebuilds /work/pgdata of the target from the base
# backup with the restore_command of $H/restore-source and the requested timeline, as pgBackRest writes them.
echo "good archive" >"$H/pgbr-mode"; echo archive >"$H/restore-source"; : >"$H/pgbr-args.log"
cat >"$H/fake-pgbackrest" <<FAKE
#!/bin/bash
set -euo pipefail
echo "\$*" >>$H/pgbr-args.log
cfg= st= repo=; for a; do case \$a in --config=*) cfg=\${a#*=};; --stanza=*) st=\${a#*=};; --repo1-path=*) repo=\${a#*=};; esac; done
[ "\$cfg" = $H/pgbackrest.conf ] && [ "\$st" = main ] && [ "\$repo" = /shared/repo ] && [[ " \$* " == *" --repo=1 "* ]] || { echo "stand-in: unpinned config, stanza, repository or repo selection" >&2; exit 9; }
case "\${@: -1}" in
  info)
    [[ " \$* " == *" --output=json "* ]] || exit 2
    read -r mode arg <$H/pgbr-mode
    [ "\$mode" != down ] || { echo "ERROR: [103]: unable to find a valid repository" >&2; exit 103; }
    sysid=\$(cat $H/pgbr-sysid); own=""
    case \$mode in
      good) max=\$(ls $SH/\$arg | grep -E '^[0-9A-F]{24}\$' | sort | tail -1);;
      fixed) max=\$arg;;
      no-entry) max="";;
    esac
    if [ -n "\$max" ]; then own=\$(printf ',\n      {\n        "database" : { "id" : 2, "repo-key" : 1 },\n        "id" : "17-2",\n        "max" : "%s",\n        "min" : "000000010000000000000001"\n      }' "\$max"); fi
    owndb=""; [ "\$mode" = no-entry ] || owndb=\$(printf ',\n      { "id" : 2, "repo-key" : 1, "system-id" : %s, "version" : "17" }' "\$sysid")
    cat <<JSON
[
  {
    "archive" : [
      {
        "database" : { "id" : 1, "repo-key" : 1 },
        "id" : "17-1",
        "max" : "000000050000000000000099",
        "min" : "000000010000000000000001"
      }\$own
    ],
    "backup" : [],
    "cipher" : "none",
    "db" : [
      { "id" : 1, "repo-key" : 1, "system-id" : 7000000000000000001, "version" : "17" }\$owndb
    ],
    "name" : "main",
    "repo" : [ { "cipher" : "none", "key" : 1, "status" : { "code" : 0, "message" : "ok" } } ],
    "status" : { "code" : 0, "lock" : { "backup" : { "held" : false } }, "message" : "ok" }
  }
]
JSON
    ;;
  restore)
    tli=; for a; do case \$a in --target-timeline=*) tli=\${a#*=};; esac; done
    [[ " \$* " == *" --type=default "* && " \$* " == *" --delta "* && " \$* " == *" --pg1-path=/work/pgdata "* && \$tli =~ ^[0-9]+\$ ]] || { echo "stand-in: unexpected restore options: \$*" >&2; exit 2; }
    src=\$(cat $H/restore-source)
    docker exec -u postgres "\$(cat $H/target)" sh -c "rm -rf /work/pgdata && cp -a /shared/base /work/pgdata && chmod 0700 /work/pgdata && touch /work/pgdata/recovery.signal && printf '%s\n' \"restore_command = 'cp /shared/\$src/%f %p'\" \"recovery_target_timeline = '\$tli'\" >>/work/pgdata/postgresql.auto.conf"
    ;;
  *) echo "stand-in: unsupported command" >&2; exit 2;;
esac
FAKE
chmod 0755 "$H/fake-pgbackrest"

echo "== the original primary P: WAL archive, the real migrations and logins ($IMAGE)"
PW=$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')
host P "-p 127.0.0.1::5432"
pgx P sh -c "printf '%s\n' '$PW' >/tmp/pw && initdb -D /work/pgdata -U postgres --auth-local=trust --auth-host=scram-sha-256 --pwfile=/tmp/pw >/dev/null && rm /tmp/pw"
docker exec -i -u postgres "$TAG-P" sh -c "cat >>/work/pgdata/postgresql.conf" <<'CONF'
listen_addresses = '*'
wal_level = replica
archive_mode = on
archive_command = 'test ! -f /shared/archive/%f && cp %p /shared/archive/%f'
max_prepared_transactions = 5
unix_socket_directories = '/var/run/postgresql'
CONF
pgx P sh -c "echo 'host all all all scram-sha-256' >>/work/pgdata/pg_hba.conf"
pg_up P
psqlc P postgres -c "create database beachhero"
PORT=$(docker port "$TAG-P" 5432/tcp | head -1 | sed 's/.*://')
ADMIN_URL="postgresql://postgres:$PW@127.0.0.1:$PORT/beachhero"
BEACHHERO_ADMIN_DB_URL=$ADMIN_URL node --experimental-strip-types "$ROOT/apps/web/scripts/db-migrate.mts" >"$W/migrate.log" 2>&1 || { cat "$W/migrate.log"; exit 1; }
tail -1 "$W/migrate.log"
docker exec -i -u postgres -e BEACHHERO_APP_PASSWORD=rehearsal-only -e BEACHHERO_AUTH_PASSWORD=rehearsal-only -e BEACHHERO_SWEEP_PASSWORD=rehearsal-only \
  "$TAG-P" psql -X -q -v ON_ERROR_STOP=1 -h /var/run/postgresql -d beachhero -f - <"$ROOT/db/provision-roles.sql" >/dev/null
psqlc P beachhero <<'SQL'
create schema rehearsal;
create table rehearsal.items (id int primary key, note text);
insert into rehearsal.items values (1, 'kept'), (2, 'deleted by its owner after the backup'), (3, 'kept');
grant usage on schema rehearsal to bh_app; grant select on rehearsal.items to bh_app;
SQL
SYSID=$(psqlc P postgres -c "select system_identifier from pg_control_system()"); echo "$SYSID" >"$H/pgbr-sysid"
pgx P pg_basebackup -h /var/run/postgresql -U postgres -D /shared/base -X stream -c fast
wait_archived P
pgx P sh -c 'mkdir /shared/archive-stale && cp /shared/archive/* /shared/archive-stale/'
psqlc P beachhero -c "delete from rehearsal.items where id = 2"
for _ in 1 2 3; do wait_archived P; done
echo "owner deletion committed after the base backup; system $SYSID"
target P

echo "== the unit hooks (user manager units shaped like beachhero.service and beachhero-media-expiry.service)"
install -d "$UNITDIR"
dropin() { install -d "$UNITDIR/$TAG-$1.service.d"; printf '[Unit]\nConditionPathExists=!%s\n[Service]\nExecStartPre=+%s gate-check\n' "$H/data/RESTORE-IN-PROGRESS" "$H/sbin/beachhero-restore-proof" >"$UNITDIR/$TAG-$1.service.d/restore-guard.conf"; }
for u in app expiry; do
  printf '[Unit]\nDescription=BeachHero restore-proof rehearsal (%s)\n[Service]\nType=oneshot\nExecStart=/bin/sh -c "echo started >> %s/%s-started"\n' "$u" "$W" "$u" >"$UNITDIR/$TAG-$u.service"
  dropin "$u"
done
systemctl --user daemon-reload
start_unit() { rm -f "$W/$1-started"; systemctl --user reset-failed "$TAG-$1.service" 2>/dev/null || true; systemctl --user start "$TAG-$1.service" 2>/dev/null || true; [ -e "$W/$1-started" ]; }
unit_why() { systemctl --user show "$TAG-$1.service" -p ConditionResult -p Result --value | paste -sd' '; }
units_down() { local u; for u in app expiry; do if start_unit $u; then bad "$1: $u unit started"; else ok "$1: $u unit not started ($(unit_why $u))"; fi; done; }
units_up() { local u; for u in app expiry; do if start_unit $u; then ok "$1: $u unit started"; else bad "$1: $u unit did not start ($(unit_why $u))"; fi; done; }

echo "== pin and startup gate"
expect_refused "gate-check without a pin (unsupported startup: no guard state)" "recovery pin .* missing: unsupported startup" proof gate-check
units_down "no pin"
expect_refused "runbook entry (migrate/rollback/delete-account) without a pin" "startup gate is closed" maint ""
expect_ok "first install pins the trusted primary" "PINNED: system $SYSID, timeline 1" proof pin
check "pin is root-only (here: owner-only) 0600 and names the pinned cluster and repository" \
  bash -c "[ \"\$(stat -c %a '$H/etc/recovery-pin')\" = 600 ] && grep -qx 'system_identifier=$SYSID' '$H/etc/recovery-pin' && grep -qx 'data_directory=/work/pgdata' '$H/etc/recovery-pin' && grep -qx 'repo_path=/shared/repo' '$H/etc/recovery-pin'"
expect_refused "a second pin" "a recovery pin already exists" proof pin
expect_ok "gate open on the pinned primary" "gate open: pinned system $SYSID on timeline 1" proof gate-check
mv "$UNITDIR/$TAG-expiry.service.d/restore-guard.conf" "$W/dropin.aside"
expect_refused "gate-check with a unit hook missing" "restore-guard hook of $TAG-expiry is missing" proof gate-check
mv "$W/dropin.aside" "$UNITDIR/$TAG-expiry.service.d/restore-guard.conf"
units_up "pinned, no recovery"

echo "== the single interlock: a concurrent deploy holds the maintenance lock"
bash -c ". '$W/lib-test.sh'; maint_lock nogate; touch '$W/deploy-holds'; exec sleep 20" &
HOLDER=$!
for _ in $(seq 1 40); do [ -e "$W/deploy-holds" ] && break; sleep 0.25; done
expect_refused "restore-guard on (begin) while a deploy runs" "another maintenance task holds" proof begin dry-run
expect_refused "a second runbook entry while a deploy runs" "another maintenance task holds" maint ""
kill "$HOLDER" 2>/dev/null || true; wait "$HOLDER" 2>/dev/null || true
expect_ok "recovery session opened (restore-guard on)" "recovery session [0-9a-f]{32} opened" proof begin dry-run
SID=$(sed -n 's/^session=//p' "$H/data/RESTORE-IN-PROGRESS")
check "marker is owner-only and holds the session" bash -c "[ \"\$(stat -c %a '$H/data/RESTORE-IN-PROGRESS')\" = 600 ] && grep -q '^format=beachhero-restore-marker-v2$' '$H/data/RESTORE-IN-PROGRESS'"
expect_refused "deploy (maint_lock nogate) under the marker" "restore guard is on" maint nogate
expect_refused "migrate/rollback/delete-account (maint_lock) under the marker" "restore guard is on" maint ""
mv "$H/sbin/beachhero-restore-proof" "$W/proof.aside"; mv "$H/etc/recovery-pin" "$W/pin.aside"
expect_refused "first-install deploy (no proof tool, no pin) under the marker" "restore guard is on" maint nogate
mv "$W/pin.aside" "$H/etc/recovery-pin"; mv "$H/data/RESTORE-IN-PROGRESS" "$W/marker.aside"
expect_refused "runbook entry with a pin but no proof tool" "exists but .* is missing" maint ""
mv "$W/marker.aside" "$H/data/RESTORE-IN-PROGRESS"; mv "$W/proof.aside" "$H/sbin/beachhero-restore-proof"
expect_refused "gate-check under the marker" "restore guard is on \(session $SID" proof gate-check
units_down "marker present"

echo "== Guard On incomplete: the expiry must be quiesced before capture"
printf 'BEACHHERO_SWEEP_DB_URL=synthetic\nBEACHHERO_MEDIA_EXPIRY=apply\n' >"$H/etc/media-sweep.env"; chmod 0600 "$H/etc/media-sweep.env"
expect_refused "quiesced: expiry mode still apply (Guard On interrupted before the dry-run switch)" "media expiry mode is 'apply'" proof quiesced
expect_refused "capture while the expiry mode is still apply" "media expiry mode is 'apply'.*run restore-guard.sh on again" proof capture
[ "$(fenced_state)" = t ] && [ ! -e "$H/state/final-position.$SID" ] && ok "nothing fenced or recorded by that refusal" || bad "fenced or recorded while the expiry was not quiesced"
sed -i 's/^BEACHHERO_MEDIA_EXPIRY=.*/BEACHHERO_MEDIA_EXPIRY=dry-run/' "$H/etc/media-sweep.env"; chmod 0666 "$H/etc/media-sweep.env"
expect_refused "capture while the expiry mode file is writable by others" "media-sweep.env is not a regular file of uid" proof capture
chmod 0600 "$H/etc/media-sweep.env"
expect_ok "quiesced after Guard On completes (mode dry-run, expiry stopped)" "expiry quiesced" proof quiesced

echo "== unbound or unavailable sources: capture refused, nothing fenced or recorded"
host Q
pgx Q sh -c "initdb -D /work/pgdata -U postgres -A trust >/dev/null && echo \"unix_socket_directories = '/var/run/postgresql'\" >>/work/pgdata/postgresql.conf"
pg_up Q; psqlc Q postgres -c "create database beachhero"
target Q; expect_refused "another cluster (wrong system identifier)" "not the pinned cluster: system identifier" proof capture
host S2
pgx S2 sh -c "cp -a /shared/base /work/pgdata && chmod 0700 /work/pgdata && touch /work/pgdata/recovery.signal && printf '%s\n' \"archive_mode = off\" \"restore_command = 'cp /shared/archive-stale/%f %p'\" >>/work/pgdata/postgresql.auto.conf"
pg_up S2; wait_primary S2
target S2; expect_refused "promoted stale copy (same system, timeline 2)" "timeline 2, pinned 1: a promoted copy" proof capture
host S1
pgx S1 sh -c "cp -a /shared/base /work/pgdata && chmod 0700 /work/pgdata && echo 'archive_mode = off' >>/work/pgdata/postgresql.auto.conf"
pg_up S1; wait_primary S1
target S1; expect_refused "older copy on the same timeline (behind the repository)" "behind the backup repository" proof capture
target P
pg_down P; expect_refused "unreachable source (old primary down)" "cannot reach the source cluster" proof capture; pg_up P
echo down >"$H/pgbr-mode"; expect_refused "repository unreadable" "cannot read the pgBackRest repository" proof capture
echo no-entry >"$H/pgbr-mode"; expect_refused "repository without an entry for this system (only another system's)" "has no entry for system $SYSID" proof capture
echo "good archive" >"$H/pgbr-mode"
check "after the refused captures: P still open, no record, no fence" bash -c "[ \"\$(docker exec -u postgres $TAG-P psql -At -h /var/run/postgresql -d postgres -c \"select datallowconn from pg_database where datname = 'beachhero'\")\" = t ] && [ ! -e '$H/state/final-position.$SID' ] && [ ! -e '$H/state/fenced.$SID' ]"
flock -o -x "$H/run/maintenance.lock" sleep 15 &
HOLDER=$!; sleep 1
expect_refused "capture while another maintenance task holds the lock" "another maintenance task holds" proof capture
kill "$HOLDER" 2>/dev/null || true; wait "$HOLDER" 2>/dev/null || true

echo "== capture on the bound primary"
psqlc P beachhero <<'SQL'
begin; insert into rehearsal.items values (9, 'prepared'); prepare transaction 'rehearsal';
SQL
expect_refused "capture with a prepared transaction" "prepared transaction" proof capture
[ "$(fenced_state)" = t ] && ok "nothing fenced by that refusal" || bad "fenced by a refused capture"
psqlc P beachhero -c "rollback prepared 'rehearsal'"
docker exec -d -u postgres "$TAG-P" psql -h /var/run/postgresql -d beachhero -c "select pg_sleep(600)"
docker exec -d -e PGPASSWORD=rehearsal-only "$TAG-P" psql -h 127.0.0.1 -U bh_app -d beachhero -c "select pg_sleep(600)"
sleep 1
chmod 0555 "$SH/archive"; echo 3 >"$H/archive-wait"
expect_refused "capture while the final segment cannot be archived" "is not archived after 3s" proof capture
chmod 0777 "$SH/archive"; echo 120 >"$H/archive-wait"
[ ! -e "$H/state/final-position.$SID" ] && [ "$(fenced_state)" = f ] && ok "no record after it; the database stays fenced by this session" || bad "after the archive refusal: record or no fence"
[ "$(psqlc P postgres -c "select count(*) from pg_stat_activity where datname = 'beachhero'")" = 0 ] && ok "the superuser and application sessions in the database were ended" || bad "sessions remain in beachhero"
echo "fixed 000000010000000000000001" >"$H/pgbr-mode"
expect_refused "capture while the repository entry is behind" "archive max of system $SYSID is 000000010000000000000001, short of the final segment" proof capture
echo "good archive" >"$H/pgbr-mode"
expect_ok "capture (retry in the same session)" "CAPTURED: session $SID, pinned system $SYSID" proof capture
REC=$H/state/final-position.$SID
check "record 0400 with archived=yes and an audit-only checkpoint" bash -c "[ \"\$(stat -c %a '$REC')\" = 400 ] && grep -qx 'archived=yes' '$REC' && grep -q '^audit_checkpoint=.*never proof' '$REC'"
RMAXREC=$(sed -n 's/^repo_archive_max=//p' "$REC")
[[ $RMAXREC == 00000001* ]] && ok "repository max taken from this system's entry ($RMAXREC), not the other system's 000000050000000000000099" || bad "repository max $RMAXREC"
expect_refused "a second capture in the same session" "already has a record" proof capture

echo "== writes after the fence, through every supported entry point"
expect_refused "new superuser connection to beachhero" "not currently accepting connections" psqlc P beachhero -c "select 1"
expect_refused "application login (bh_app)" "not currently accepting connections" docker exec -e PGPASSWORD=rehearsal-only "$TAG-P" psql -h 127.0.0.1 -U bh_app -d beachhero -c "select 1"
expect_refused "operator account deletion (delete-account.mts, database owner)" "not currently accepting connections" \
  env BEACHHERO_OPERATOR_DB_URL="$ADMIN_URL" BEACHHERO_MEDIA_ROOT="$W/media" node --experimental-strip-types "$ROOT/apps/web/scripts/delete-account.mts" 00000000-0000-4000-8000-000000000001
expect_refused "migration (db-migrate.mts)" "not currently accepting connections" env BEACHHERO_ADMIN_DB_URL="$ADMIN_URL" node --experimental-strip-types "$ROOT/apps/web/scripts/db-migrate.mts"
expect_refused "login provisioning (provision-roles.sql)" "not currently accepting connections" \
  docker exec -i -u postgres -e BEACHHERO_APP_PASSWORD=x -e BEACHHERO_AUTH_PASSWORD=x -e BEACHHERO_SWEEP_PASSWORD=x "$TAG-P" psql -X -q -v ON_ERROR_STOP=1 -h /var/run/postgresql -d beachhero -f - <"$ROOT/db/provision-roles.sql"
expect_refused "runbook entry (migrate.sh, delete-account.sh, rollback.sh lock)" "restore guard is on" maint ""
units_down "fenced, marker present"
mv "$H/data/RESTORE-IN-PROGRESS" "$W/marker.aside"
expect_refused "gate-check with the marker removed by hand" "fenced or missing" proof gate-check
expect_refused "runbook entry with the marker removed by hand" "startup gate is closed" maint ""
units_down "marker removed by hand"
mv "$W/marker.aside" "$H/data/RESTORE-IN-PROGRESS"
expect_ok "aborted incident: the untouched old primary verifies itself" "PROVEN \(verified final position\)" proof verify

echo "== restore"
mv "$REC" "$W/rec.aside"
expect_refused "restore without a record" "no final-position record" proof restore
mv "$W/rec.aside" "$REC"
target Q; expect_refused "restore while a cluster that is not the fenced source runs" "not the fenced source" proof restore
[ "$(psqlc Q postgres -c 'select 1')" = 1 ] && ok "that cluster was not stopped" || bad "Q was stopped"
target P; echo archive-stale >"$H/restore-source"
expect_refused "incomplete restore (archive misses the committed tail)" "NOT PROVEN: recovery left timeline 1 at .* before the final position" proof restore
[ "$(psqlc P beachhero -c "select count(*) from rehearsal.items where id = 2")" = 1 ] && ok "why: in that copy the owner's deleted row is back" || bad "stale copy lacks the row"
expect_refused "release of the incomplete restore" "NOT PROVEN" proof release
expect_refused "gate-check of the incomplete restore" "restore guard is on" proof gate-check
mv "$H/data/RESTORE-IN-PROGRESS" "$W/marker.aside"
expect_refused "gate-check of the incomplete restore, marker removed by hand" "timeline 2 is not the pinned 1" proof gate-check
units_down "incomplete restore, marker removed by hand"
mv "$W/marker.aside" "$H/data/RESTORE-IN-PROGRESS"
expect_refused "restore again while the failed copy runs" "stop it by hand" proof restore
pg_down P; echo archive >"$H/restore-source"
expect_ok "complete restore (full archive, default target, captured timeline)" "PROVEN \(verified final position\): system $SYSID" proof restore
grep -q -- "--type=default --target-timeline=1 --delta restore" "$H/pgbr-args.log" && ok "pgBackRest called with the pinned config, stanza, repository and --type=default --target-timeline=1 --delta" || bad "restore options: $(tail -1 "$H/pgbr-args.log")"
[ "$(fenced_state)" = f ] && ok "the restored copy is still fenced (replayed fence)" || bad "restored copy open"
units_down "proven, not released"

echo "== release"
cp "$H/sbin/beachhero-restore-proof" "$W/proof.good"; echo "# tampered" >>"$H/sbin/beachhero-restore-proof"
expect_refused "release with an installed guard that is not the candidate" "is not byte-identical" proof release
cp "$W/proof.good" "$H/sbin/beachhero-restore-proof"
mv "$UNITDIR/$TAG-app.service.d/restore-guard.conf" "$W/dropin.aside"
expect_refused "release with a unit hook missing" "restore-guard hook of $TAG-app is missing" proof release
mv "$W/dropin.aside" "$UNITDIR/$TAG-app.service.d/restore-guard.conf"
printf '[Unit]\nConditionPathExists=!%s\n' "$H/data/RESTORE-IN-PROGRESS" >"$UNITDIR/$TAG-app.service.d/restore-guard.conf"
expect_refused "release with a pre-HERO-16 hook (no gate-check)" "restore-guard hook of $TAG-app is missing or not the installed one" proof release
dropin app; systemctl --user daemon-reload
expect_ok "release" "RELEASED: session $SID proven and closed" proof release
NEWTLI=$(sed -n 's/^timeline=//p' "$H/etc/recovery-pin")
[ "$NEWTLI" -gt 1 ] && [ ! -e "$H/data/RESTORE-IN-PROGRESS" ] && [ "$(fenced_state)" = t ] && ok "pin moved to timeline $NEWTLI, marker removed, database reopened" || bad "after release: pin $NEWTLI, marker $(ls "$H/data")"
[ "$(psqlc P beachhero -c "select count(*) from rehearsal.items where id = 2")" = 0 ] && ok "the owner deletion made after the backup is included" || bad "deleted row is back"
REL=$H/state/released.$SID
check "released.<session> 0400 with what verify saw and the installed guard's hash" bash -c "[ \"\$(stat -c %a '$REL')\" = 400 ] && grep -qE '^verified_switchpoint=[0-9A-F]+/[0-9A-F]+$' '$REL' && grep -qx \"installed_sha256=\$(sha256sum '$H/sbin/beachhero-restore-proof' | cut -c1-64)\" '$REL'"
expect_ok "application login works again" "^1$" docker exec -e PGPASSWORD=rehearsal-only "$TAG-P" psql -At -h 127.0.0.1 -U bh_app -d beachhero -c "select 1"
expect_ok "gate open after release" "gate open: pinned system $SYSID on timeline $NEWTLI" proof gate-check
units_up "released"
check "release leaves reopen pending (owner-only) until restore-guard.sh off verified the timers" bash -c "[ \"\$(stat -c %a '$H/state/reopen-pending')\" = 600 ] && grep -qx 'session=$SID' '$H/state/reopen-pending'"
expect_refused "runbook entry while the timers are not verified back (reopen pending)" "restore release has not finished" maint ""
expect_refused "deploy while reopen pending" "restore release has not finished" maint nogate
expect_ok "restore-guard.sh (lock only) can still run to retry the timers" "LOCK-TAKEN" maint open
rm -f "$H/state/reopen-pending"
expect_ok "runbook entry after release and verified timers" "LOCK-TAKEN" maint ""

echo "== unsupported startups after the release"
mv "$H/etc/recovery-pin" "$W/pin.aside"
expect_refused "missing pin (guard state lost)" "recovery pin .* missing: unsupported startup" proof gate-check
units_down "missing pin"
mv "$W/pin.aside" "$H/etc/recovery-pin"
pg_down P
expect_refused "database down" "unreachable at /var/run/postgresql:5432 after 3s" proof gate-check
units_down "database down"
pg_up P
target S2; expect_refused "hand restore (another timeline, not proven)" "timeline 2 is not the pinned $NEWTLI" proof gate-check
target S1; expect_refused "old database image on timeline 1" "timeline 1 is not the pinned $NEWTLI" proof gate-check
target P
pg_down P; pgx P cp -a /work/pgdata /shared/snap; pg_up P
SNAPMAX=$(ls "$SH/archive" | grep -E '^[0-9A-F]{24}$' | sort | tail -1)
for _ in 1 2 3; do psqlc P beachhero -c "insert into rehearsal.items values ((select max(id) + 1 from rehearsal.items), 'after the snapshot')"; wait_archived P; done
host S3
pgx S3 sh -c "cp -a /shared/snap /work/pgdata && echo 'archive_mode = off' >>/work/pgdata/postgresql.auto.conf"
pg_up S3; wait_primary S3
target S3; expect_refused "database disk rolled back alone (same timeline, behind the repository)" "behind the backup repository" proof gate-check
echo "fixed $SNAPMAX" >"$H/pgbr-mode"
if proof gate-check >/dev/null 2>&1; then
  limit "whole-host rollback: database, pin and in-VPS repository rolled back together pass the in-image gate (nothing inside the image can tell); whole-host restore stays on hold"
else bad "whole-host rollback was refused (the rehearsal expected the documented limit)"; fi
echo "good archive" >"$H/pgbr-mode"; target P
rm -rf "$UNITDIR/$TAG-app.service.d"; systemctl --user daemon-reload
proof begin dry-run >/dev/null
if start_unit app; then limit "pre-HERO-16 host image (no hooks): the app unit starts even with a restore marker present; whole-host restore stays on hold"; else bad "the app unit without hooks did not start (the rehearsal expected the documented limit)"; fi
dropin app; systemctl --user daemon-reload
rm -f "$H/data/RESTORE-IN-PROGRESS"

echo "== production file, unchanged: strict configuration"
blk=$(sed -n '/^# >>> production constants (BEGIN)/,/^# <<< production constants (END)/p' "$PROOF")
if grep -E '^[A-Z_]+=' <<<"$blk" | grep -q '\$'; then bad "a production constant is computed from the environment: $(grep -E '^[A-Z_]+=' <<<"$blk" | grep '\$')"; else ok "production constants are literals (no expansion, no defaults)"; fi
if strip "$PROOF" | grep -nE '\$\{?(BH_|BEACHHERO_|PG[A-Z]+\b|PGBACKREST)' | grep -vE '\$\{?PG_(DATA|SOCKET|PORT|UNIT)|\$\{?PGBR_(CONF|STANZA|REPO)'; then bad "the production logic reads an environment setting"; else ok "outside the constants block no BH_*, BEACHHERO_*, PG* or PGBACKREST* environment variable is read"; fi
head -1 "$PROOF" | grep -qx '#!/bin/bash -p' && ok "shebang #!/bin/bash -p (no BASH_ENV, no imported functions)" || bad "shebang $(head -1 "$PROOF")"
expect_refused "production file run by a normal user (hostile fixture variables set)" "run as root" env BH_RECOVERY_DIR="$H/state" BH_RESTORE_MARKER=/nonexistent STATE="$H/state" OWNER_UID="$(id -u)" "$PROOF" gate-check
docker run -d --name "$TAG-PROD" "$IMAGE" sleep infinity >/dev/null
docker cp "$PROOF" "$TAG-PROD:/usr/local/sbin/beachhero-restore-proof"
docker exec "$TAG-PROD" sh -c 'chown root:root /usr/local/sbin/beachhero-restore-proof && chmod 0755 /usr/local/sbin/beachhero-restore-proof && install -d -m 0777 /tmp/arch && install -d -m 0755 /var/lib/beachhero /etc/beachhero'
docker exec -u postgres "$TAG-PROD" sh -c "install -d /var/lib/postgresql/17 && initdb -D /var/lib/postgresql/17/main -U postgres -A trust >/dev/null \
  && pg_ctl -D /var/lib/postgresql/17/main -l /tmp/pg.log -w start -o \"-c port=5432 -c unix_socket_directories=/var/run/postgresql -c listen_addresses= -c wal_level=replica -c archive_mode=on -c archive_command='cp %p /tmp/arch/%f'\" >/dev/null \
  && createdb -h /var/run/postgresql beachhero \
  && initdb -D /tmp/evil-pg -U postgres -A trust >/dev/null && pg_ctl -D /tmp/evil-pg -l /tmp/evil-pg.log -w start -o \"-c port=5433 -c unix_socket_directories=/tmp -c listen_addresses=\" >/dev/null && createdb -h /tmp -p 5433 beachhero"
PSYS=$(docker exec -u postgres "$TAG-PROD" psql -At -h /var/run/postgresql -c "select system_identifier from pg_control_system()")
docker exec "$TAG-PROD" sh -c 'mkdir -p /tmp/evil/bin && for b in psql pgbackrest runuser systemctl flock; do printf "#!/bin/sh\ntouch /tmp/evil/used-$b; echo EVIL\n" >/tmp/evil/bin/$b; chmod 0755 /tmp/evil/bin/$b; done
  printf "STATE=/tmp/evil/state; MARKER=/tmp/evil/marker; PIN=/tmp/evil/pin; OWNER_UID=999; touch /tmp/evil/bash-env-ran\nneed_owner() { :; }\n" >/tmp/evil/env.sh'
HOSTILE=(env PATH=/tmp/evil/bin:/usr/sbin:/usr/bin:/sbin:/bin BASH_ENV=/tmp/evil/env.sh ENV=/tmp/evil/env.sh SHELLOPTS=xtrace
  'BASH_FUNC_need_owner%%=() { :; }' 'BASH_FUNC_runuser%%=() { touch /tmp/evil/func-runuser; }' 'BASH_FUNC_pgbr%%=() { echo EVIL; }'
  PGHOST=/tmp PGPORT=5433 PGDATA=/tmp/evil-pg PGDATABASE=beachhero PGUSER=postgres PGBACKREST_REPO1_PATH=/tmp/evil/repo PGBACKREST_CONFIG=/tmp/evil/pgbackrest.conf
  STATE=/tmp/evil/state MARKER=/tmp/evil/marker PIN=/tmp/evil/pin LOCK=/tmp/evil/lock PG_DATA=/tmp/evil-pg PG_PORT=5433 PGBR_REPO=/tmp/evil/repo
  PGBR_CONF=/tmp/evil/pgbackrest.conf OWNER_UID=999 MODE=rehearsal GATE_WAIT=0 BH_RECOVERY_DIR=/tmp/evil/state BH_RESTORE_MARKER=/tmp/evil/marker
  BH_PSQL=/tmp/evil/bin/psql BH_PGBACKREST=/tmp/evil/bin/pgbackrest BH_ARCHIVE_WAIT=1 /usr/local/sbin/beachhero-restore-proof)
prod() { docker exec "$TAG-PROD" "${HOSTILE[@]}" "$@"; }
prodsh() { docker exec "$TAG-PROD" sh -c "$1"; }
expect_refused "production: non-root in the container" "run as root" docker exec -u postgres "$TAG-PROD" "${HOSTILE[@]}" gate-check
expect_refused "production: pgBackRest configuration missing (the repository check is mandatory)" "/etc/pgbackrest/pgbackrest.conf must exist" prod pin
prodsh 'install -d -m 0755 /etc/pgbackrest && printf "[global]\nrepo1-path=/var/backups/beachhero/pgbackrest\n[main]\npg1-path=/var/lib/postgresql/17/main\n" >/etc/pgbackrest/pgbackrest.conf && chown postgres:postgres /etc/pgbackrest/pgbackrest.conf && chmod 0640 /etc/pgbackrest/pgbackrest.conf'
expect_refused "production: the live 50-backup.sh layout (postgres:postgres 0640) is not root-managed" "pgbackrest.conf must exist and belong to uid 0" prod pin
prodsh 'chown root:root /etc/pgbackrest/pgbackrest.conf'
expect_refused "production: root:root 0640 configuration that postgres cannot read" "postgres cannot read /etc/pgbackrest/pgbackrest.conf" prod pin
prodsh 'chown root:postgres /etc/pgbackrest/pgbackrest.conf && chmod 0777 /etc/pgbackrest'
expect_refused "production: configuration directory writable by others" "/etc/pgbackrest is writable by group or others" prod pin
prodsh 'chmod 0755 /etc/pgbackrest && install -d /etc/pgbackrest/conf.d'
expect_refused "production: an include directory beside the configuration" "conf.d exists" prod pin
prodsh 'rmdir /etc/pgbackrest/conf.d && printf "[global]\nrepo1-path=/tmp/evil/repo\n[main]\npg1-path=/var/lib/postgresql/17/main\n" >/etc/pgbackrest/pgbackrest.conf'
expect_refused "production: configuration naming another repository" "does not name the pinned repository \(/var/backups/beachhero/pgbackrest\)" prod pin
prodsh 'printf "[global]\nrepo1-path=/var/backups/beachhero/pgbackrest\nrepo2-host=backup.invalid\n[main]\npg1-path=/var/lib/postgresql/17/main\n" >/etc/pgbackrest/pgbackrest.conf'
expect_refused "production: configuration with a remote repository host" "names a remote repository host" prod pin
prodsh 'printf "[global]\nrepo1-path=/var/backups/beachhero/pgbackrest\n[main]\npg1-path=/var/lib/postgresql/17/main\n" >/etc/pgbackrest/pgbackrest.conf'
expect_refused "production: pgBackRest not installed (the stand-in on the hostile PATH is ignored)" "cannot read the pgBackRest repository \(stanza main, /var/backups/beachhero/pgbackrest\)" prod pin
cat >"$W/prod-pgbackrest" <<'PB'
#!/bin/sh
echo "$*" >>/tmp/pgbr-args
sys=$(cat /tmp/pgbr-sysid)
max=$(ls /tmp/arch | grep -E '^[0-9A-F]{24}$' | sort | tail -1); [ -n "$max" ] || max=000000010000000000000001
printf '[{"archive":[{"database":{"id":1,"repo-key":1},"id":"17-1","max":"%s","min":"000000010000000000000001"}],"db":[{"id":1,"repo-key":1,"system-id":%s,"version":"17"}],"name":"main","status":{"code":0,"message":"ok"}}]\n' "$max" "$sys"
PB
docker cp "$W/prod-pgbackrest" "$TAG-PROD:/usr/bin/pgbackrest"
prodsh "chmod 0755 /usr/bin/pgbackrest && echo 7000000000000000001 >/tmp/pgbr-sysid && chmod 0644 /tmp/pgbr-sysid && : >/tmp/pgbr-args && chmod 0666 /tmp/pgbr-args"
expect_refused "production: repository with another system only" "has no entry for system $PSYS" prod pin
prodsh "echo $PSYS >/tmp/pgbr-sysid"
expect_ok "production: pin with a hostile environment" "PINNED: system $PSYS, timeline 1, /var/lib/postgresql/17/main port 5432, repository /var/backups/beachhero/pgbackrest" prod pin
check "production: pin at /etc/beachhero/recovery-pin, root 0600; fixed pgBackRest options; no hostile file used" bash -c "
  [ \"\$(docker exec $TAG-PROD stat -c '%u %a' /etc/beachhero/recovery-pin)\" = '0 600' ] \
  && docker exec $TAG-PROD grep -qx 'data_directory=/var/lib/postgresql/17/main' /etc/beachhero/recovery-pin \
  && docker exec $TAG-PROD grep -q -- '--config=/etc/pgbackrest/pgbackrest.conf --stanza=main --repo1-path=/var/backups/beachhero/pgbackrest --repo=1 --output=json info' /tmp/pgbr-args \
  && [ -z \"\$(docker exec $TAG-PROD sh -c 'ls /tmp/evil | grep -v -e ^bin\$ -e ^env.sh\$')\" ]"
expect_refused "production: gate-check without the unit hooks" "restore-guard hook of beachhero is missing" prod gate-check
prodsh 'for u in beachhero beachhero-media-sweep beachhero-draft-expiry beachhero-media-expiry; do install -d /etc/systemd/system/$u.service.d; printf "[Unit]\nConditionPathExists=!/var/lib/beachhero/RESTORE-IN-PROGRESS\n[Service]\nExecStartPre=+/usr/local/sbin/beachhero-restore-proof gate-check\n" >/etc/systemd/system/$u.service.d/restore-guard.conf; done'
expect_ok "production: gate open (the 5432 cluster, not the one PGHOST/PGPORT name)" "gate open: pinned system $PSYS on timeline 1" prod gate-check
prodsh 'chmod 0644 /etc/beachhero/recovery-pin'; expect_refused "production: pin readable by others" "must be mode 0600 or 0400" prod gate-check
prodsh 'chmod 0600 /etc/beachhero/recovery-pin; chown postgres /etc/beachhero/recovery-pin'; expect_refused "production: pin not owned by root" "is not owned by uid 0" prod gate-check
prodsh 'chown root /etc/beachhero/recovery-pin; chmod 0777 /etc/beachhero'; expect_refused "production: pin directory writable by others" "writable by group or others" prod gate-check
prodsh 'chmod 0755 /etc/beachhero'
expect_ok "production: begin writes the marker at its fixed path" "recovery session [0-9a-f]{32} opened" prod begin dry-run
check "production: marker /var/lib/beachhero/RESTORE-IN-PROGRESS root 0600, nothing under /tmp/evil" bash -c "[ \"\$(docker exec $TAG-PROD stat -c '%u %a' /var/lib/beachhero/RESTORE-IN-PROGRESS)\" = '0 600' ] && [ -z \"\$(docker exec $TAG-PROD sh -c 'ls /tmp/evil | grep -v -e ^bin\$ -e ^env.sh\$')\" ]"
expect_refused "production: gate-check under the marker" "restore guard is on" prod gate-check
expect_refused "production: capture before the expiry is quiesced (no systemd answer: fail closed)" "is in an unknown state, not stopped" prod capture
cat >"$W/prod-systemctl" <<'SC'
#!/bin/sh
case "$1" in is-active) echo inactive; exit 3;; is-enabled) echo disabled; exit 1;; *) exit 0;; esac
SC
docker cp "$W/prod-systemctl" "$TAG-PROD:/usr/bin/systemctl"; prodsh 'chmod 0755 /usr/bin/systemctl'
expect_ok "production: capture fences the pinned cluster" "CAPTURED: session [0-9a-f]{32}, pinned system $PSYS" prod capture
expect_refused "production: new superuser connection after the fence" "not currently accepting connections" docker exec -u postgres "$TAG-PROD" psql -h /var/run/postgresql -d beachhero -c "select 1"
[ "$(docker exec -u postgres "$TAG-PROD" psql -At -h /tmp -p 5433 -d postgres -c "select datallowconn from pg_database where datname = 'beachhero'")" = t ] && ok "production: the cluster PGHOST/PGPORT named was not touched" || bad "the 5433 cluster was fenced"
expect_ok "production: verify on the untouched source" "PROVEN" prod verify
expect_refused "production: release without the release copy of the guard (pre-HERO-16 release)" "release in place has no /opt/beachhero/current/deploy/recovery/restore-proof.sh: it predates HERO-16" prod release
prodsh 'install -d /opt/beachhero/current/deploy/recovery && { cat /usr/local/sbin/beachhero-restore-proof; echo "# other release"; } > /opt/beachhero/current/deploy/recovery/restore-proof.sh'
expect_refused "production: release with a different release copy of the guard" "is not byte-identical to the release's /opt/beachhero/current/deploy/recovery/restore-proof.sh" prod release
prodsh 'cp /usr/local/sbin/beachhero-restore-proof /opt/beachhero/current/deploy/recovery/restore-proof.sh'
expect_ok "production: release" "RELEASED: session [0-9a-f]{32} proven and closed" prod release
check "production: no BASH_ENV file ran, no imported function or hostile binary was used" bash -c "[ -z \"\$(docker exec $TAG-PROD sh -c 'ls /tmp/evil | grep -v -e ^bin\$ -e ^env.sh\$')\" ]"

echo "== runbook candidates: order of the interlock"
D=$ROOT/deploy/recovery/runbook/60-deploy.sh
ln_of() { { grep -nF -- "$1" "$D" || true; } | head -1 | cut -d: -f1; }
a=$(ln_of 'if [ -e "$BH_MARKER" ]'); b=$(ln_of 'maint_lock deploy'); p1=$(ln_of 'pgbr_config_adopt ||'); p2=$(ln_of '"$REL_PROOF" pin ||'); p3=$(ln_of '"$REL_PROOF" preflight ||'); p4=$(ln_of 'systemctl stop $EXP.timer')
p5=$(ln_of 'preflight refused after the expiry stop: SAFE ABORT')
c=$(ln_of 'install -m0755 -o root -g root "$REL_PROOF"'); d=$(ln_of 'if ! $BH_PROOF gate-check; then'); e=$(ln_of '"$HERE/migrate.sh"'); f=$(ln_of 'cmp -s "$REL_PROOF"'); g=$(ln_of 'link_release "$REL" || rollback'); g2=$(ln_of 'if ! start_release')
[ -n "$a" ] && [ -n "$b" ] && [ -n "$g" ] && [ -n "$g2" ] && [ -n "$p1$p2$p3$p4$p5" ] && [ "$a" -lt "$b" ] && [ "$b" -lt "$p1" ] && [ "$p1" -lt "$p2" ] && [ "$p2" -lt "$p3" ] && [ "$p3" -lt "$p4" ] && [ "$p4" -lt "$p5" ] && [ "$p5" -lt "$c" ] && [ "$c" -lt "$d" ] && [ "$d" -lt "$e" ] && [ "$e" -lt "$f" ] && [ "$f" -lt "$g" ] && [ "$g" -lt "$g2" ] \
  && ok "60-deploy.sh: marker refusal (also without the tool) -> lock (deploy mode) -> pgBackRest config adopted -> pin -> release preflight -> expiry timer stopped -> preflight again -> install guard and hooks -> gate -> migrate -> candidate check -> verified switch -> restart under the release success contract" || bad "60-deploy.sh order: $a $b $p1 $p2 $p3 $p4 $p5 $c $d $e $f $g $g2"
for s in migrate.sh rollback.sh delete-account.sh; do grep -q 'need_root; maint_lock$' "$ROOT/deploy/recovery/runbook/$s" && ok "$s takes the lock with the gate" || bad "$s has no maint_lock"; done
grep -q 'maint_lock$' <(sed -n '/apply)/,/;;/p' "$ROOT/deploy/recovery/runbook/media-expiry-mode.sh") && grep -q 'reopened_epoch' "$ROOT/deploy/recovery/runbook/media-expiry-mode.sh" && grep -q 'dry run inventory complete' "$ROOT/deploy/recovery/runbook/media-expiry-mode.sh" \
  && ok "media-expiry-mode.sh apply: lock + gate, and a completed dry-run inventory after the last complete reopening" || bad "media-expiry-mode.sh apply"
RG=$ROOT/deploy/recovery/runbook/restore-guard.sh
OFF=$(sed -n '/^  off)/,/;;/p' "$RG"); ON=$(sed -n '/^  on)/,/;;/p' "$RG")
lo() { { grep -nF -- "$2" <<<"$1" || true; } | head -1 | cut -d: -f1; }
a=$(lo "$ON" 'maint_lock open'); a2=$(lo "$ON" '$BH_PROOF check-candidate'); b=$(lo "$ON" '$BH_PROOF begin'); c=$(lo "$ON" 'force_dry_run'); c2=$(lo "$ON" 'systemctl stop'); c3=$(lo "$ON" '$BH_PROOF quiesced')
[ -n "$a$a2$b$c$c2$c3" ] && [ "$a" -lt "$a2" ] && [ "$a2" -lt "$b" ] && [ "$b" -lt "$c" ] && [ "$c" -lt "$c2" ] && [ "$c2" -lt "$c3" ] \
  && ok "restore-guard.sh on: lock -> candidate pairing (before anything stops) -> recovery session (marker) -> expiry forced to dry-run -> stop -> quiesced verified" || bad "restore-guard.sh on order: $a $a2 $b $c $c2 $c3"
TB=$(sed -n '/^timers_back() {/,/^}/p' "$RG")
a=$(lo "$OFF" '!= apply ]'); b=$(lo "$OFF" '$BH_PROOF release'); c=$(lo "$OFF" 'timers_back')
d=$(lo "$TB" '$BH_PROOF gate-check ||'); e=$(lo "$TB" '!= apply ]'); f=$(lo "$TB" 'enable --now'); g=$(lo "$TB" 'is-enabled'); r=$(lo "$TB" 'reopened_record ||'); h=$(lo "$TB" 'rm -f "$BH_REOPEN"')
[ -n "$a$b$c$d$e$f$g$r$h" ] && [ "$a" -lt "$b" ] && [ "$b" -lt "$c" ] && [ "$d" -lt "$e" ] && [ "$e" -lt "$f" ] && [ "$f" -lt "$g" ] && [ "$g" -lt "$r" ] && [ "$r" -lt "$h" ] \
  && ok "restore-guard.sh off: refuse apply mode -> release (proof) -> timers_back: gate -> apply refused -> enable -> each timer verified -> reopening record -> reopen pending cleared" || bad "restore-guard.sh off order: $a $b $c / $d $e $f $g $r $h"
for s in "$ROOT"/deploy/recovery/runbook/*.sh; do bash -n "$s" || bad "syntax $s"; done

echo; echo "restore-proof rehearsal: $PASS passed, $FAIL failed, $LIMITS documented limits"
if [ -n "$EVIDENCE" ]; then
  mkdir -p "$EVIDENCE"
  sed 's/^nonce=.*/nonce=(redacted)/' "$REC" >"$EVIDENCE/sample-record.txt"; cp "$REL" "$EVIDENCE/sample-released.txt"
  sed 's/^pinned_at=.*/pinned_at=(time)/' "$H/etc/recovery-pin" >"$EVIDENCE/sample-pin.txt"; cp "$H/pgbr-args.log" "$EVIDENCE/pgbackrest-calls.txt"
  chmod 0644 "$EVIDENCE"/sample-*.txt "$EVIDENCE/pgbackrest-calls.txt"
fi
[ "$FAIL" = 0 ]
