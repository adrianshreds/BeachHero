#!/usr/bin/env bash
# Private rehearsal of the HERO-16 runbook CANDIDATES (deploy/recovery/runbook/) driving the UNCHANGED production restore proof
# (deploy/recovery/restore-proof.sh) on throwaway postgres:17 containers that play the VPS as root. Docker only, synthetic data only,
# no network, no mail, everything removed at the end.
#
# Each container is one VPS: a real PostgreSQL 17 cluster at /var/lib/postgresql/17/main (port 5432, socket /var/run/postgresql),
# the candidate scripts copied unchanged to /root/runbook, the LIVE runbook scripts (read-only copies of release-prod/vps-runbook)
# in /root/live, and stand-ins in /usr/bin for what the image lacks:
#   systemctl    stateful (enabled/active per unit, unit files in /etc/systemd/system), restore-guard hooks honoured as systemd does
#                (ConditionPathExists=! skips, ExecStartPre=+ gate-check refuses, run without the caller's fd 9 like PID 1), postgresql
#                units mapped to pg_ctl, "mask" fails with "File ... already exists" for a unit file in /etc/systemd/system (the
#                behaviour confirmed on a real systemd 262 manager), one-shot or sticky fault injection per verb and unit
#   journalctl   per-unit journal with real timestamps (--since, -n); timedatectl (NTP yes unless a fault file); curl (app health
#                from the unit state and the ingress key); sudo -> runuser; systemd-run (no-op: the bwrap check is not rehearsed)
#   pgbackrest   reads the configuration AS THE CALLER (archive-push as postgres fails if postgres cannot read it), archive-push
#                into the repository, stanza-create/check/backup, info text and the 2.58 "--output=json" layout
#   migrate.sh   STUB with the same lock and gate (lib.sh maint_lock); it records the call instead of running db-migrate.mts,
#                provision-roles.sql and auth-schema (covered by the HERO-16 integration suite and restore-proof.rehearsal.sh)
#
#   fresh host   candidate 50-backup.sh first install (root:postgres 0640, cipher root-only, archiving works), deploy dry run, first
#                deploy (pin, preflight, hooks, forced dry run, timers), first approved expiry activation with an empty record
#                directory; re-running the candidate 50-backup.sh keeps the gate open; the LIVE 50-backup.sh closes it (release gate)
#   upgrade      the LIVE 50-backup.sh layout (postgres:postgres 0640) and a pre-HERO-16 release; LIVE restore-guard.sh on fails at
#                its mask step (finding); every other configuration layout and an unreadable repository are refused by 60-deploy.sh
#                with nothing stopped, installed or switched; the deploy adopts the live layout (owner only) before it stops anything
#   rollback     restart failure -> automatic rollback to the pre-HERO-16 release -> restore-guard.sh on refuses before stopping
#                anything and names the repair -> rollback.sh to the HERO-16 release -> on works; preflight refusal leaves all running
#   expiry       first approved activation with zero recovery records (no record directory at all) and every other safeguard
#   guard on     interrupted on (disable fails) -> capture and off refused, nothing fenced; mode set back to apply by hand -> refused;
#                on again completes; capture fences
#   guard off    release with a timer that will not enable -> reopen pending visible, every runbook entry refuses; retry verifies all
#                timers and clears it; apply needs a dry run after the release
# Usage (repository root, Docker running): deploy/recovery/runbook.rehearsal.sh [evidence-dir]
set -Eeuo pipefail
trap 'echo "ERROR: line $LINENO: $BASH_COMMAND" >&2' ERR
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
PROOF=$ROOT/deploy/recovery/restore-proof.sh
RB=$ROOT/deploy/recovery/runbook
LIVE=${BH_LIVE_RUNBOOK:-/home/adrian/OpenBot/Shared/BeachHero/release-prod/vps-runbook}
IMAGE=postgres:17
EVIDENCE=${1:-}
W=$(mktemp -d /tmp/bh-rb.XXXXXX); chmod 0755 "$W"
TAG=bhrb$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')
PASS=0; FAIL=0
cleanup() {
  if [ -n "${KEEP_REHEARSAL:-}" ]; then echo "kept $W (containers $TAG-*)"; return 0; fi
  for c in FRESH UPG; do docker rm -f "$TAG-$c" >/dev/null 2>&1 || true; done
  rm -rf "$W"
}
trap cleanup EXIT
ok() { PASS=$((PASS + 1)); echo "ok   $*"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL $*"; }
check() { local l=$1; shift; if "$@"; then ok "$l"; else bad "$l"; fi; }
expect_refused() {   # label, expected ERE, command...
  local l=$1 e=$2 out; shift 2
  if out=$("$@" 2>&1); then bad "$l: accepted ($(tail -2 <<<"$out" | tr '\n' ' ' | cut -c1-300))"; return 0; fi
  if grep -qE -- "$e" <<<"$out"; then ok "$l: refused ($(grep -m1 -oE -- "$e.*" <<<"$out" | cut -c1-170))"
  else bad "$l: refused for another reason: $(tr '\n' ' ' <<<"$out" | cut -c1-700)"; fi
  LAST_OUT=$out
}
expect_ok() {   # label, expected ERE, command...
  local l=$1 e=$2 out; shift 2
  if out=$("$@" 2>&1) && grep -qE -- "$e" <<<"$out"; then ok "$l: $(grep -m1 -oE -- "$e.*" <<<"$out" | cut -c1-170)"
  else bad "$l: $(tr '\n' ' ' <<<"$out" | cut -c1-300) ... $(tail -6 <<<"$out" | tr '\n' ' ' | cut -c1-700)"; fi
  LAST_OUT=$out
}
LAST_OUT=""
C=""   # current host container
on_host() { docker exec -i "$C" "$@"; }
hsh() { docker exec -i "$C" bash -c "$1"; }
rb() { local s=$1; shift; docker exec -i "${ENVS[@]}" "$C" "/root/runbook/$s" "$@"; }
# The guard check of restore-drill.sh (runbook or live copy) on its own: the drill itself restores into a throwaway cluster.
drillguard() { hsh "cd /root/$1 && . ./lib.sh && rc=0 && eval \"\$(sed -n '/^# guard check/,/^rm -rf \\\$W/p' restore-drill.sh | sed '\$d')\" && exit \$rc"; }
ENVS=(-e BH_PLACEHOLDER=1)
approved() { ENVS=(-e BH_DEPLOY_APPROVED=yes-adrian-approved -e BH_MEDIA_EXPIRY_APPLY_APPROVED=yes-adrian-approved); "$@"; local r=$?; ENVS=(-e BH_PLACEHOLDER=1); return $r; }
fault() { hsh "echo ${3:-once} >/var/lib/fakesd/fail-$1-$2"; }
nofault() { hsh "rm -f /var/lib/fakesd/fail-$1-$2"; }
st() { hsh "systemctl $1 $2" 2>/dev/null || true; }
# everything a refused deploy must leave untouched
snap() { hsh 'stat -c "%n %U:%G %a" /etc/pgbackrest /etc/pgbackrest/pgbackrest.conf 2>&1; sha256sum /etc/pgbackrest/pgbackrest.conf 2>&1
  readlink -f /opt/beachhero/current; ls -l /usr/local/sbin/beachhero-restore-proof /etc/beachhero/recovery-pin 2>&1; ls -d /etc/systemd/system/*.d 2>&1
  for u in beachhero.service beachhero-media-expiry.timer beachhero-media-sweep.timer beachhero-draft-expiry.timer; do echo "$u $(systemctl is-enabled $u) $(systemctl is-active $u)"; done
  sed -n "s/^BEACHHERO_MEDIA_EXPIRY=//p" /etc/beachhero/media-sweep.env; ls /var/lib/beachhero /var/lib/beachhero-recovery 2>&1' 2>&1 || true; }
unchanged() { [ "$(snap)" = "$1" ]; }

[ -f "$LIVE/50-backup.sh" ] && [ -f "$LIVE/restore-guard.sh" ] && [ -f "$LIVE/lib.sh" ] || { echo "live runbook not found at $LIVE (read-only copies are used)"; exit 2; }
docker image inspect "$IMAGE" >/dev/null 2>&1 || docker pull -q "$IMAGE" >/dev/null

# ---------------------------------------------------------------- stand-ins (rehearsal only, never shipped)
S=$W/stubs; mkdir -p "$S"
cat >"$S/systemctl" <<'SC'
#!/bin/bash
# fake systemd for the runbook rehearsal (state in /var/lib/fakesd, journal in /var/log/fakejournal)
exec 9>&-
S=/var/lib/fakesd; U=/etc/systemd/system; J=/var/log/fakejournal
mkdir -p $S $J
echo "systemctl $*" >>/var/log/rehearsal-seq.log
q=0; now=0; a=()
for x in "$@"; do case $x in --quiet|-q) q=1;; --now) now=1;; --no-pager|--no-block|--system) ;; *) a+=("$x");; esac; done
verb=${a[0]:-}; a=("${a[@]:1}")
say() { [ $q = 1 ] || echo "$@"; }
norm() { case $1 in *.service|*.timer|*.target|*.socket) echo "$1";; *) echo "$1.service";; esac; }
fault() { local f=$S/fail-$1-$2; [ -e "$f" ] || return 1; [ "$(cat "$f")" = always ] || rm -f "$f"; return 0; }
ispg() { case $1 in postgresql.service|postgresql@17-main.service) return 0;; esac; return 1; }
pgctl() { /usr/sbin/runuser -u postgres -- /usr/lib/postgresql/17/bin/pg_ctl -D /var/lib/postgresql/17/main -l /var/lib/postgresql/pg-fake.log -w -t 60 "$@"; }
tmpl() { case $1 in *@*.service) return 0;; esac; return 1; }
known() { [ -e "$U/$1" ] || ispg "$1" || { tmpl "$1" && [ -e "$U/${1%%@*}@.service" ]; }; }
jlog() { echo "$(date +%s) $2" >>"$J/$1"; }
expiry_mode() {
  local m f m2 d=/run/systemd/system/beachhero-media-expiry.service.d/force-dryrun.conf
  m=$(sed -n 's/^BEACHHERO_MEDIA_EXPIRY=//p' /etc/beachhero/media-sweep.env 2>/dev/null | tail -1)
  if [ -e $d ]; then f=$(sed -n 's/^EnvironmentFile=//p' $d); m2=$(sed -n 's/^BEACHHERO_MEDIA_EXPIRY=//p' "$f" 2>/dev/null | tail -1); [ -z "$m2" ] || m=$m2; fi
  echo "${m:-dry-run}"
}
do_start() {
  local u=$1 d m p rc
  if ispg $u; then pgctl status >/dev/null 2>&1 || pgctl start >/dev/null; return; fi
  known $u || { echo "Failed to start $u: Unit $u not found." >&2; return 5; }
  [ ! -e $S/$u.masked ] || { echo "Failed to start $u: Unit $u is masked." >&2; return 1; }
  if fault start $u; then jlog $u "Failed to start $u (injected fault)"; echo "Job for $u failed (injected fault)." >&2; return 1; fi
  if tmpl $u; then jlog $u "synthetic alert (no mail sent)"; return 0; fi
  case $u in *.timer) touch $S/$u.active; return 0;; esac
  d=$U/$u.d/restore-guard.conf
  if [ -f "$d" ]; then
    m=$(sed -n 's/^ConditionPathExists=!//p' "$d")
    if [ -n "$m" ] && [ -e "$m" ]; then jlog $u "$u was skipped because of an unmet condition check (ConditionPathExists=!$m)"; return 0; fi
    p=$(sed -n 's/^ExecStartPre=+//p' "$d")
    if [ -n "$p" ]; then
      $p >/tmp/execstartpre.$$ 2>&1; rc=$?
      while IFS= read -r l; do jlog $u "$l"; done </tmp/execstartpre.$$; rm -f /tmp/execstartpre.$$
      [ $rc = 0 ] || { jlog $u "$u: Control process exited, code=exited, status=$rc"; echo "Job for $u failed because the control process exited with error code." >&2; return 1; }
    fi
  fi
  case $u in
    beachhero.service) touch $S/$u.active; jlog $u "Started beachhero.service";;
    beachhero-media-expiry.service)
      m=$(expiry_mode)
      if [ "$m" = apply ]; then jlog $u "Media expiry: apply (synthetic fixture: nothing to delete). Due 0 of 3"
      else jlog $u "Media expiry: dry run (mode $m). Due 0 of 3; Would expire 0; nothing deleted"; fi;;
    *) jlog $u "Finished $u (synthetic oneshot)";;
  esac
}
do_stop() {
  local u=$1
  if ispg $u; then pgctl status >/dev/null 2>&1 && pgctl stop -m fast >/dev/null; return 0; fi
  rm -f $S/$u.active; return 0
}
rc=0
case $verb in
  daemon-reload) ;;
  is-active)
    u=$(norm "${a[0]}")
    if ispg $u; then if pgctl status >/dev/null 2>&1; then say active; exit 0; else say inactive; exit 3; fi; fi
    if [ -e $S/$u.active ]; then say active; exit 0; fi; say inactive; exit 3;;
  is-enabled)
    u=$(norm "${a[0]}")
    if ispg $u; then say enabled; exit 0; fi
    if [ -e $S/$u.masked ]; then say masked; exit 1; fi
    known $u || { say not-found; exit 4; }
    if [ -e $S/$u.enabled ]; then say enabled; exit 0; fi
    case $u in *.timer) say disabled; exit 1;; *) say static; exit 0;; esac;;
  start) for x in "${a[@]}"; do do_start "$(norm "$x")" || rc=1; done;;
  stop) for x in "${a[@]}"; do do_stop "$(norm "$x")" || rc=1; done;;
  restart)
    for x in "${a[@]}"; do u=$(norm "$x")
      if fault restart $u; then jlog $u "Failed to restart $u (injected fault)"; echo "Job for $u failed (injected fault)." >&2; rc=1; continue; fi
      do_stop $u; do_start $u || rc=1
    done;;
  enable)
    for x in "${a[@]}"; do u=$(norm "$x")
      known $u || { echo "Failed to enable unit: Unit file $u does not exist." >&2; rc=1; continue; }
      if fault enable $u; then echo "Failed to enable unit $u (injected fault)." >&2; rc=1; continue; fi
      [ ! -e $S/$u.masked ] || { echo "Failed to enable unit: Unit $u is masked." >&2; rc=1; continue; }
      touch $S/$u.enabled; [ $now = 0 ] || do_start $u || rc=1
    done;;
  disable)
    for x in "${a[@]}"; do u=$(norm "$x")
      if fault disable $u; then echo "Failed to disable unit $u (injected fault)." >&2; rc=1; continue; fi
      rm -f $S/$u.enabled; [ $now = 0 ] || do_stop $u
    done;;
  mask)
    for x in "${a[@]}"; do u=$(norm "$x")
      if [ -e "$U/$u" ] && [ ! -L "$U/$u" ]; then echo "Failed to mask unit: File $U/$u already exists." >&2; rc=1; else touch $S/$u.masked; fi
    done;;
  unmask) for x in "${a[@]}"; do rm -f "$S/$(norm "$x").masked"; done;;
  show)
    prop=""; for ((i = 0; i < ${#a[@]}; i++)); do [ "${a[i]}" != -p ] || prop=${a[i + 1]}; done
    u=$(norm "${a[${#a[@]}-1]}")
    case $prop in DropInPaths) ls -1 "$U/$u.d/"*.conf 2>/dev/null | tr '\n' ' '; echo;; *) echo;; esac;;
  list-timers) echo "NEXT LEFT LAST PASSED UNIT ACTIVATES"; for x in "${a[@]}"; do echo "- - - - $x $([ -e $S/$x.active ] && echo active || echo inactive)"; done;;
  *) echo "fake systemctl: unsupported verb $verb" >&2; exit 1;;
esac
exit $rc
SC
cat >"$S/journalctl" <<'JC'
#!/bin/bash
u=""; since=""; n=""
while [ $# -gt 0 ]; do case $1 in -u) u=$2; shift 2;; --since) since=$2; shift 2;; -n) n=$2; shift 2;; *) shift;; esac; done
case $u in *.*) ;; *) u=$u.service;; esac
F=/var/log/fakejournal/$u
[ -f "$F" ] || { echo "-- No entries --"; exit 0; }
case $since in "") s=0;; -7d) s=$(( $(date +%s) - 7 * 86400 ));; *) s=$(date -d "$since" +%s) || exit 1;; esac
out=$(awk -v s="$s" '$1 >= s' "$F" | while read -r e rest; do echo "$(date -u -d "@$e" '+%b %d %H:%M:%S') vps $u: $rest"; done)
[ -z "$n" ] || out=$(tail -n "$n" <<<"$out")
if [ -n "$out" ]; then echo "$out"; else echo "-- No entries --"; fi
JC
cat >"$S/timedatectl" <<'TD'
#!/bin/sh
if [ -e /var/lib/fakesd/ntp-off ]; then echo no; else echo yes; fi
TD
cat >"$S/curl" <<'CU'
#!/bin/bash
key=""; for a; do case $a in "X-BeachHero-Ingress-Key: "*) key=${a#*: };; esac; done
exp=$(sed -n 's/^BEACHHERO_INGRESS_KEY=//p' /etc/beachhero/ingress.env)
[ -e /var/lib/fakesd/beachhero.service.active ] || { printf 000; exit 7; }
[ ! -e /var/lib/fakesd/fail-health ] || { printf 500; exit 0; }
if [ -n "$key" ] && [ "$key" = "$exp" ]; then printf 200; else printf 403; fi
CU
cat >"$S/sudo" <<'SU'
#!/bin/bash
u=root
while [ $# -gt 0 ]; do case $1 in -u) u=$2; shift 2;; --preserve-env=*|-E|-n|-H) shift;; --) shift; break;; *) break;; esac; done
exec /usr/sbin/runuser -u "$u" -- "$@"
SU
cat >"$S/systemd-run" <<'SR'
#!/bin/sh
echo "systemd-run $*" >>/var/log/rehearsal-seq.log; exit 0
SR
cat >"$S/pgbackrest" <<'PB'
#!/bin/bash
# pgBackRest stand-in: reads the configuration as the caller, archives into the repository it names
CONF=/etc/pgbackrest/pgbackrest.conf; S=/var/lib/fakesd
echo "pgbackrest($(id -un)) $*" >>/var/log/rehearsal-seq.log 2>/dev/null
for a; do case $a in --config=*) CONF=${a#*=};; esac; done
[ ! -e $S/pgbr-down ] || { echo "ERROR: [fake] repository unavailable (injected)" >&2; exit 1; }
cat "$CONF" >/dev/null 2>&1 || { echo "ERROR: [041]: unable to open file '$CONF' for read: [13] Permission denied" >&2; exit 41; }
[ ! -e "$(dirname "$CONF")/conf.d" ] || echo "WARN: merging $(dirname "$CONF")/conf.d" >&2
REPO=$(sed -n 's/^repo1-path=//p' "$CONF" | tail -1)
for a; do case $a in --repo1-path=*) REPO=${a#*=};; esac; done
A=$REPO/archive/main
psq() { psql -X -At -h /var/run/postgresql -p 5432 -U postgres -d postgres -c "$1"; }
case " $* " in
  *" archive-push "*) f=${@: -1}; install -d "$A" && cp "$f" "$A/$(basename "$f")";;
  *" stanza-create "*) install -d "$A" "$REPO/backup/main"; psq "select system_identifier from pg_control_system()" >"$REPO/sysid"; echo "stanza-create command end: completed successfully";;
  *" check "*)
    psq "select pg_logical_emit_message(false, 'bh-rehearsal', 'check')" >/dev/null
    w=$(psq "select pg_walfile_name(pg_switch_wal())")
    for _ in $(seq 1 30); do [ ! -e "$A/$w" ] || { echo "check command end: completed successfully (WAL $w archived)"; exit 0; }; sleep 1; done
    echo "ERROR: [082]: WAL segment $w was not archived before the 30000ms timeout" >&2; exit 82;;
  *" backup "*) install -d "$REPO/backup/main"; date -u +%FT%TZ >"$REPO/backup/main/last"; echo "backup command end: completed successfully";;
  *" --output=json "*)
    sys=$(cat "$REPO/sysid" 2>/dev/null || psq "select system_identifier from pg_control_system()")
    max=$(ls "$A" 2>/dev/null | grep -E '^[0-9A-F]{24}$' | sort | tail -1); [ -n "$max" ] || max=000000010000000000000001
    printf '[{"archive":[{"database":{"id":1,"repo-key":1},"id":"17-1","max":"%s","min":"000000010000000000000001"}],"db":[{"id":1,"repo-key":1,"system-id":%s,"version":"17"}],"name":"main","status":{"code":0,"message":"ok"}}]\n' "$max" "$sys";;
  *" info "*) echo "stanza: main"; echo "    status: ok"; echo "    wal archive max: $(ls "$A" 2>/dev/null | grep -E '^[0-9A-F]{24}$' | sort | tail -1)";;
  *) echo "fake pgbackrest: unsupported: $*" >&2; exit 1;;
esac
PB
cat >"$S/migrate.sh" <<'MG'
#!/usr/bin/env bash
# REHEARSAL STUB of deploy/recovery/runbook/migrate.sh: the same lock and gate (lib.sh maint_lock); records the call instead of running
# db-migrate.mts, provision-roles.sql and auth-schema.
. "$(dirname "$0")/lib.sh"; need_root; maint_lock
REL=${1:?release dir}
echo "migrate $REL" >>/var/log/rehearsal-seq.log
echo "migrations current, logins provisioned, auth schema installed (rehearsal stub)"
MG
chmod 0755 "$S"/*

# artifacts: a HERO-16 release (with the production proof) and the files the deploy needs; synthetic content
mkart() {   # sha
  local d=$W/art-$1; mkdir -p "$d/apps/web/scripts" "$d/deploy/media" "$d/deploy/recovery" "$d/db/migrations"
  echo "commit $1 (synthetic rehearsal artifact)" >"$d/MANIFEST"; echo '{"scripts":{}}' >"$d/apps/web/package.json"
  for f in media-expiry.mts db-migrate.mts auth-schema.mts media-root-check.mts http-timeouts.cjs; do echo '// synthetic' >"$d/apps/web/scripts/$f"; done
  mkdir -p "$d/apps/web/node_modules/next/dist/bin" "$d/apps/web/.next"; echo '// synthetic' >"$d/apps/web/node_modules/next/dist/bin/next"; echo synthetic >"$d/apps/web/.next/BUILD_ID"
  echo '-- synthetic' >"$d/db/provision-roles.sql"; echo '-- synthetic' >"$d/db/migrations/20261212100000_synthetic.sql"
  cp "$ROOT"/deploy/media/*.service "$ROOT"/deploy/media/*.timer "$d/deploy/media/"
  cp "$PROOF" "$d/deploy/recovery/restore-proof.sh"
  tar -czf "$W/$1.tar.gz" -C "$d" .
  sha256sum "$W/$1.tar.gz" | cut -d' ' -f1 >"$W/$1.sum"
}
H1=hero16aaaaaaaa1; H2=hero16bbbbbbbb2
mkart $H1; mkart $H2

mkhost() {   # name
  C=$TAG-$1
  docker run -d --name "$C" --network none "$IMAGE" sleep infinity >/dev/null
  for f in systemctl journalctl timedatectl curl sudo systemd-run pgbackrest; do docker cp "$S/$f" "$C:/usr/bin/$f"; done
  docker exec "$C" mkdir -p /root/runbook /root/live /root/art
  for f in lib.sh 50-backup.sh 60-deploy.sh restore-guard.sh media-expiry-mode.sh rollback.sh restore-drill.sh; do docker cp "$RB/$f" "$C:/root/runbook/$f"; done
  docker cp "$S/migrate.sh" "$C:/root/runbook/migrate.sh"
  for f in lib.sh 50-backup.sh restore-guard.sh restore-drill.sh; do docker cp "$LIVE/$f" "$C:/root/live/$f"; done
  for a in $H1 $H2; do docker cp "$W/$a.tar.gz" "$C:/root/art/$a.tar.gz"; done
  hsh 'set -e; chown -R root:root /root/runbook /root/live /usr/bin/systemctl /usr/bin/journalctl /usr/bin/timedatectl /usr/bin/curl /usr/bin/sudo /usr/bin/systemd-run /usr/bin/pgbackrest
    chmod 0755 /root/runbook/*.sh /root/live/*.sh /usr/bin/systemctl /usr/bin/journalctl /usr/bin/timedatectl /usr/bin/curl /usr/bin/sudo /usr/bin/systemd-run /usr/bin/pgbackrest
    install -d -m 0755 /etc/cron.d /etc/beachhero /var/lib/beachhero /opt/beachhero/releases /etc/systemd/system /etc/postgresql/17/main/conf.d /var/lib/fakesd /var/log/fakejournal
    : >/var/log/rehearsal-seq.log; chmod 0666 /var/log/rehearsal-seq.log
    printf "BEACHHERO_INGRESS_KEY=synthetic-ingress-key-not-a-secret\n" >/etc/beachhero/ingress.env; chmod 0600 /etc/beachhero/ingress.env
    printf "BEACHHERO_SWEEP_DB_URL=postgresql://bh_sweep:synthetic@localhost/beachhero\n" >/etc/beachhero/media-sweep.env; chmod 0600 /etc/beachhero/media-sweep.env
    printf "[Unit]\nDescription=BeachHero (synthetic)\n[Service]\nUser=beachhero\nNoNewPrivileges=yes\nProtectSystem=strict\nReadWritePaths=/var/lib/beachhero/media\n[Install]\nWantedBy=multi-user.target\n" >/etc/systemd/system/beachhero.service
    touch /var/lib/fakesd/beachhero.service.enabled
    runuser -u postgres -- bash -c "install -d /var/lib/postgresql/17 && /usr/lib/postgresql/17/bin/initdb -D /var/lib/postgresql/17/main -U postgres -A trust >/dev/null"
    printf "port = 5432\nunix_socket_directories = '"'"'/var/run/postgresql'"'"'\nlisten_addresses = '"'"''"'"'\ninclude_dir = '"'"'/etc/postgresql/17/main/conf.d'"'"'\n" >>/var/lib/postgresql/17/main/postgresql.conf
    systemctl start postgresql@17-main.service
    runuser -u postgres -- psql -X -q -h /var/run/postgresql -d postgres -c "create database beachhero"
    runuser -u postgres -- psql -X -q -h /var/run/postgresql -d beachhero -c "create schema beachhero_private; create table beachhero_private.synthetic_media(id int); insert into beachhero_private.synthetic_media values (1),(2),(3);
      create function beachhero_private.expiry_overview() returns table(due bigint, total bigint) language sql as \$\$ select 0::bigint, count(*) from beachhero_private.synthetic_media \$\$;"'
}
# a running pre-HERO-16 release as on the VPS today: units from the release in /etc/systemd/system, timers enabled and running
old_release() {
  hsh 'set -e; R=/opt/beachhero/releases/4070f4f-20261101T000000; install -d $R/apps/web/scripts $R/deploy/media
    echo "commit 4070f4f (synthetic pre-HERO-16 release)" >$R/MANIFEST; echo "// synthetic" >$R/apps/web/scripts/media-expiry.mts
    ln -sfn $R /opt/beachhero/current'
  docker cp "$ROOT/deploy/media/." "$C:/opt/beachhero/releases/4070f4f-20261101T000000/deploy/media/"
  hsh 'set -e; R=/opt/beachhero/releases/4070f4f-20261101T000000; rm -f $R/deploy/media/README.md; chown -R root:root $R
    install -m 0644 $R/deploy/media/*.service $R/deploy/media/*.timer /etc/systemd/system/
    for u in beachhero-media-sweep beachhero-draft-expiry beachhero-media-expiry; do install -d /etc/systemd/system/$u.service.d; printf "[Unit]\nConditionPathExists=!/var/lib/beachhero/RESTORE-IN-PROGRESS\n" >/etc/systemd/system/$u.service.d/restore-guard.conf; done
    systemctl enable --now beachhero-media-expiry.timer beachhero-media-sweep.timer beachhero-draft-expiry.timer beachhero-media-space.timer
    systemctl start beachhero.service'
}
deploy() { approved rb 60-deploy.sh "/root/art/$1.tar.gz" "$(cat "$W/$1.sum")" "$1"; }
archived_segments() { hsh 'ls /var/backups/beachhero/pgbackrest/archive/main 2>/dev/null | grep -cE "^[0-9A-F]{24}$"' || true; }
fenced() { [ "$(hsh "runuser -u postgres -- psql -X -At -h /var/run/postgresql -d postgres -c \"select datallowconn from pg_database where datname = 'beachhero'\"")" = f ]; }
seqline() { hsh "grep -nF -- '$1' /var/log/rehearsal-seq.log | ${2:-head} -1 | cut -d: -f1"; }

echo "== fresh host: candidate 50-backup.sh first install, first deploy, first expiry activation"
mkhost FRESH
expect_ok "fresh: candidate 50-backup.sh (no /etc/pgbackrest yet)" "pgBackRest configuration: root:postgres 0640 \(root-managed\)" rb 50-backup.sh
check "fresh: /etc/pgbackrest root:root 0755, configuration root:postgres 0640, cipher.pass root:root 0600, no conf.d" bash -c "[ \"\$(docker exec $C stat -c '%U:%G %a' /etc/pgbackrest /etc/pgbackrest/pgbackrest.conf /etc/pgbackrest/cipher.pass | tr '\n' ' ')\" = 'root:root 755 root:postgres 640 root:root 600 ' ] && ! docker exec $C test -e /etc/pgbackrest/conf.d"
check "fresh: postgres archives through the root-managed configuration (archive-push as postgres, pgbackrest check passed)" bash -c "[ \"\$(docker exec $C sh -c 'ls /var/backups/beachhero/pgbackrest/archive/main | grep -cE \"^[0-9A-F]{24}\$\"')\" -ge 1 ] && docker exec $C grep -q 'pgbackrest(postgres) .*archive-push' /var/log/rehearsal-seq.log"
expect_ok "fresh: deploy dry run names the new order" "adopt the pgBackRest configuration as root:postgres 0640 -> pin \(first install\) -> release proof preflight -> stop the expiry timer" env BH_DRY_RUN=1 docker exec -e BH_DRY_RUN=1 "$C" /root/runbook/60-deploy.sh "/root/art/$H1.tar.gz" "$(cat "$W/$H1.sum")" "$H1"
expect_ok "fresh: first deploy" "deployed and healthy: $H1" deploy $H1
grep -q "PINNED: system [0-9]*, timeline 1" <<<"$LAST_OUT" && grep -q "preflight ok: pinned system" <<<"$LAST_OUT" && ok "fresh: the deploy pinned the database and ran the release preflight" || bad "fresh: no pin/preflight in the deploy output"
check "fresh: proof installed byte-identical, hooks loaded, pin root 0600" bash -c "docker exec $C cmp -s /usr/local/sbin/beachhero-restore-proof /opt/beachhero/current/deploy/recovery/restore-proof.sh && [ \"\$(docker exec $C stat -c '%U %a' /etc/beachhero/recovery-pin)\" = 'root 600' ] && [ \"\$(docker exec $C sh -c 'ls /etc/systemd/system/*.service.d/restore-guard.conf | wc -l')\" = 4 ]"
check "fresh: all four timers enabled and active, app active, expiry journal shows the forced dry run, mode unset" bash -c "
  for t in beachhero-media-expiry beachhero-media-sweep beachhero-draft-expiry beachhero-media-space; do [ \"\$(docker exec $C systemctl is-enabled \$t.timer)\" = enabled ] && [ \"\$(docker exec $C systemctl is-active \$t.timer)\" = active ] || exit 1; done
  docker exec $C systemctl is-active --quiet beachhero && docker exec $C journalctl -u beachhero-media-expiry.service | grep -q 'dry run' && ! docker exec $C grep -q '^BEACHHERO_MEDIA_EXPIRY=' /etc/beachhero/media-sweep.env"
expect_ok "fresh: restore-guard.sh status" "^off" rb restore-guard.sh status
expect_refused "fresh: first expiry activation without the approval flag" "needs BH_MEDIA_EXPIRY_APPLY_APPROVED" rb media-expiry-mode.sh apply
hsh 'install -d -m 0700 /var/lib/beachhero-recovery'
expect_ok "fresh: first approved activation, empty record directory (zero recovery records)" "no restore release recorded: first activation" approved rb media-expiry-mode.sh apply
check "fresh: mode apply, media-sweep.env root:root 0600" bash -c "docker exec $C grep -qx 'BEACHHERO_MEDIA_EXPIRY=apply' /etc/beachhero/media-sweep.env && [ \"\$(docker exec $C stat -c '%U:%G %a' /etc/beachhero/media-sweep.env)\" = 'root:root 600' ]"
expect_ok "fresh: candidate 50-backup.sh run again (upgrade re-run keeps it root-managed)" "root:postgres 0640 \(root-managed\)" rb 50-backup.sh
expect_ok "fresh: gate still open after the re-run" "gate open" on_host /usr/local/sbin/beachhero-restore-proof gate-check
on_host /root/live/50-backup.sh >/dev/null 2>&1 || true
expect_refused "fresh: RELEASE GATE: the LIVE 50-backup.sh resets the configuration to postgres:postgres and closes the gate" "pgbackrest.conf must exist and belong to uid 0" on_host /usr/local/sbin/beachhero-restore-proof gate-check
expect_ok "fresh: the candidate 50-backup.sh repairs it" "root:postgres 0640 \(root-managed\)" rb 50-backup.sh
expect_ok "fresh: gate open again" "gate open" on_host /usr/local/sbin/beachhero-restore-proof gate-check
docker rm -f "$C" >/dev/null

echo "== upgrade host: live 50-backup.sh layout, pre-HERO-16 release, live restore guard"
mkhost UPG
expect_ok "upgrade: LIVE 50-backup.sh (read-only copy) writes today's layout" "status: ok" on_host /root/live/50-backup.sh
check "upgrade: live layout is postgres:postgres 0640 in root:root 0755, no conf.d (the verified live metadata)" bash -c "[ \"\$(docker exec $C stat -c '%U:%G %a' /etc/pgbackrest /etc/pgbackrest/pgbackrest.conf | tr '\n' ' ')\" = 'root:root 755 postgres:postgres 640 ' ] && ! docker exec $C test -e /etc/pgbackrest/conf.d"
old_release
expect_refused "upgrade: LIVE FINDING: live restore-guard.sh on fails at systemctl mask (unit files in /etc/systemd/system)" "Failed to mask unit: File /etc/systemd/system/beachhero-media-expiry.timer already exists" on_host /root/live/restore-guard.sh on
check "upgrade: LIVE FINDING: after that failure the marker is written, the expiry timer is stopped but NOT masked (interrupted Guard On)" bash -c "docker exec $C test -e /var/lib/beachhero/RESTORE-IN-PROGRESS && [ \"\$(docker exec $C systemctl is-enabled beachhero-media-expiry.timer)\" = enabled ] && [ \"\$(docker exec $C systemctl is-active beachhero-media-expiry.timer || true)\" = inactive ]"
hsh 'rm -f /var/lib/beachhero/RESTORE-IN-PROGRESS; systemctl start beachhero-media-expiry.timer'   # fixture reset (by hand, as an operator would)
CONFSUM=$(hsh 'sha256sum /etc/pgbackrest/pgbackrest.conf' | cut -d' ' -f1)
BASE=$(snap)
refuse_layout() {   # label, setup, undo, expected ERE
  hsh "$2"; local s; s=$(snap)
  expect_refused "upgrade: 60-deploy.sh refuses $1" "$4" deploy $H1
  grep -q "nothing stopped or switched" <<<"$LAST_OUT" && unchanged "$s" && ok "upgrade: ... nothing stopped, installed or switched ($1)" || bad "upgrade: state changed after refusing $1: $(diff <(echo "$s") <(snap) | tr '\n' ' ' | cut -c1-400)"
  hsh "$3"
}
refuse_layout "a root:root 0600 configuration" 'chown root:root /etc/pgbackrest/pgbackrest.conf; chmod 0600 /etc/pgbackrest/pgbackrest.conf' 'chown postgres:postgres /etc/pgbackrest/pgbackrest.conf; chmod 0640 /etc/pgbackrest/pgbackrest.conf' "is root:root 600; expected root:postgres 640"
refuse_layout "a world-readable postgres:postgres 0644 configuration" 'chmod 0644 /etc/pgbackrest/pgbackrest.conf' 'chmod 0640 /etc/pgbackrest/pgbackrest.conf' "is postgres:postgres 644"
refuse_layout "a conf.d directory" 'install -d /etc/pgbackrest/conf.d' 'rmdir /etc/pgbackrest/conf.d' "conf.d exists"
refuse_layout "a configuration that is a link" 'mv /etc/pgbackrest/pgbackrest.conf /etc/pgbackrest/real.conf; ln -s real.conf /etc/pgbackrest/pgbackrest.conf' 'rm /etc/pgbackrest/pgbackrest.conf; mv /etc/pgbackrest/real.conf /etc/pgbackrest/pgbackrest.conf' "must be a regular file, not a link"
refuse_layout "a group-writable /etc/pgbackrest" 'chmod 0775 /etc/pgbackrest' 'chmod 0755 /etc/pgbackrest' "must be a root:root 0755 directory"
hsh 'touch /var/lib/fakesd/pgbr-down'; s=$(snap)
expect_refused "upgrade: repository unreadable: the first-install pin refuses" "could not pin the database \(nothing stopped or switched\)" deploy $H1
# the adopt ran (owner only) before the pin refused; nothing else changed
hsh 'rm -f /var/lib/fakesd/pgbr-down'
[ "$(hsh 'stat -c "%U:%G %a" /etc/pgbackrest/pgbackrest.conf; sha256sum /etc/pgbackrest/pgbackrest.conf' | tr '\n' ' ' | cut -d' ' -f1-3)" = "root:postgres 640 $CONFSUM" ] && ok "upgrade: the adopt changed only the owner (root:postgres 0640, contents byte-identical)" || bad "upgrade: adopt result $(hsh 'stat -c "%U:%G %a" /etc/pgbackrest/pgbackrest.conf')"
check "upgrade: after the pin refusal the app and every timer still run, no proof, no pin, no hook with gate-check, release unchanged" bash -c "
  for t in beachhero-media-expiry beachhero-media-sweep beachhero-draft-expiry; do [ \"\$(docker exec $C systemctl is-active \$t.timer)\" = active ] || exit 1; done
  docker exec $C systemctl is-active --quiet beachhero && ! docker exec $C test -e /usr/local/sbin/beachhero-restore-proof && ! docker exec $C test -e /etc/beachhero/recovery-pin \
  && ! docker exec $C grep -q gate-check /etc/systemd/system/beachhero-media-expiry.service.d/restore-guard.conf && [ \"\$(docker exec $C readlink -f /opt/beachhero/current)\" = /opt/beachhero/releases/4070f4f-20261101T000000 ]"
hsh 'chown postgres /etc/pgbackrest/pgbackrest.conf'   # back to the live layout: the real upgrade below adopts it again

echo "== upgrade deploy that fails after the switch: automatic rollback to the pre-HERO-16 release"
fault restart beachhero.service
hsh 'echo "--- deploy H1" >>/var/log/rehearsal-seq.log'
expect_refused "upgrade: deploy $H1 with a failing app restart rolls back" "rolled back to /opt/beachhero/releases/4070f4f-20261101T000000" deploy $H1
grep -q "adopted as root:postgres 0640 (was postgres:postgres 0640; contents unchanged)" <<<"$LAST_OUT" && ok "upgrade: the deploy adopted the live layout" || bad "upgrade: no adopt line"
grep -q "WARNING: .*predates HERO-16 (no restore proof)" <<<"$LAST_OUT" && grep -q "./rollback.sh $H1-" <<<"$LAST_OUT" && ok "upgrade: rollback warns that recovery is refused on the old release and names the repair" || bad "upgrade: rollback warning missing: $(tail -8 <<<"$LAST_OUT" | tr '\n' ' ')"
D0=$(seqline '--- deploy H1')
STOP=$(hsh "awk 'NR>$D0 && /systemctl stop beachhero-media-expiry.timer/ {print NR; exit}' /var/log/rehearsal-seq.log")
MIG=$(hsh "awk 'NR>$D0 && /^migrate / {print NR; exit}' /var/log/rehearsal-seq.log")
PF=$(hsh "awk -v a=$D0 -v b=${STOP:-0} 'NR>a && NR<b && index(\$0, \"pgbackrest(postgres) --config=/etc/pgbackrest/pgbackrest.conf --stanza=main --repo1-path=/var/backups/beachhero/pgbackrest --repo=1 --output=json info\") {n++} END {print n+0}' /var/log/rehearsal-seq.log")
[ -n "$STOP" ] && [ -n "$MIG" ] && [ "$PF" -ge 2 ] && [ "$STOP" -lt "$MIG" ] && ok "upgrade: order in the deploy: pin and preflight read the repository ($PF reads) before the expiry timer stop (seq line $STOP), migrate after it ($MIG)" || bad "upgrade: order: repository reads before stop=$PF stop=$STOP migrate=$MIG"
REL1=$(hsh "ls -1d /opt/beachhero/releases/$H1-* | tail -1"); REL1N=$(basename "$REL1")
check "upgrade: after the rollback the app runs on the old release, the expiry timer is back, the proof and hooks stay those of $H1, pin present" bash -c "
  [ \"\$(docker exec $C readlink -f /opt/beachhero/current)\" = /opt/beachhero/releases/4070f4f-20261101T000000 ] && docker exec $C systemctl is-active --quiet beachhero \
  && [ \"\$(docker exec $C systemctl is-active beachhero-media-expiry.timer)\" = active ] && docker exec $C cmp -s /usr/local/sbin/beachhero-restore-proof $REL1/deploy/recovery/restore-proof.sh && docker exec $C test -e /etc/beachhero/recovery-pin"
BEFORE_ON=$(snap)
expect_refused "upgrade: restore-guard.sh on with the pre-HERO-16 release in place refuses" "restore guard NOT turned on" rb restore-guard.sh on
grep -q "predates HERO-16" <<<"$LAST_OUT" && grep -q "      $REL1N" <<<"$LAST_OUT" && grep -q "Nothing was stopped or changed" <<<"$LAST_OUT" && ok "upgrade: on names the cause and lists $REL1N as the supported repair" || bad "upgrade: on output: $(tr '\n' ' ' <<<"$LAST_OUT" | cut -c1-600)"
unchanged "$BEFORE_ON" && ! hsh 'test -e /var/lib/beachhero/RESTORE-IN-PROGRESS' && ok "upgrade: ... no marker, the app and every timer still run, mode unchanged" || bad "upgrade: on changed the host: $(diff <(echo "$BEFORE_ON") <(snap) | tr '\n' ' ')"
expect_refused "upgrade: rollback.sh to the pre-HERO-16 release is refused (does not carry the installed proof)" "does not carry the installed restore proof" rb rollback.sh 4070f4f-20261101T000000
expect_ok "upgrade: REPAIR: rollback.sh $REL1N" "rolled back and healthy" rb rollback.sh "$REL1N"
expect_ok "upgrade: check-candidate after the repair" "candidate paired" on_host /usr/local/sbin/beachhero-restore-proof check-candidate

echo "== deploy preflight refusal leaves everything running"
hsh 'touch /var/lib/fakesd/pgbr-down'; s=$(snap)
expect_refused "upgrade: deploy $H2 with the repository unreadable (pin exists): the release preflight refuses" "restore-proof preflight refused \(nothing stopped or switched\)" deploy $H2
unchanged "$s" && ok "upgrade: ... nothing stopped, installed or switched" || bad "upgrade: preflight refusal changed: $(diff <(echo "$s") <(snap) | tr '\n' ' ')"
hsh 'rm -f /var/lib/fakesd/pgbr-down'

echo "== first approved expiry activation with zero recovery records (no record directory at all)"
check "upgrade: no recovery record directory exists" bash -c "! docker exec $C test -e /var/lib/beachhero-recovery"
hsh 'rm -f /var/log/fakejournal/beachhero-media-expiry.service'
expect_refused "upgrade: apply without a dry-run journal in 7 days" "no dry-run journal entries in the last 7 days" approved rb media-expiry-mode.sh apply
hsh 'systemctl start beachhero-media-expiry.service; touch /var/lib/fakesd/ntp-off'
expect_refused "upgrade: apply with the clock not NTP-synchronised" "clock not NTP-synchronised" approved rb media-expiry-mode.sh apply
hsh 'rm -f /var/lib/fakesd/ntp-off'
expect_refused "upgrade: apply without the approval flag" "needs BH_MEDIA_EXPIRY_APPLY_APPROVED" rb media-expiry-mode.sh apply
expect_ok "upgrade: first approved activation with zero records" "no restore release recorded: first activation" approved rb media-expiry-mode.sh apply
grep -q "BEACHHERO_MEDIA_EXPIRY=apply  (600 root:root)" <<<"$LAST_OUT" && grep -q "== overview (due|total) ==" <<<"$LAST_OUT" && ok "upgrade: ... mode apply (600 root:root) after the journal and the overview were shown" || bad "upgrade: apply output $(tail -4 <<<"$LAST_OUT" | tr '\n' ' ')"

echo "== interrupted Guard On"
fault disable beachhero-media-expiry.timer always
expect_refused "upgrade: on with a failing timer disable stops short" "restore guard is ON \(marker written\) but not complete" rb restore-guard.sh on
grep -q "expiry mode was apply: forced to dry-run" <<<"$LAST_OUT" && ok "upgrade: ... the mode was forced from apply to dry-run first" || bad "upgrade: mode not forced"
expect_refused "upgrade: capture while on is incomplete" "is enabled|not quiesced" rb restore-guard.sh capture
expect_refused "upgrade: restore-drill.sh guard check reports the incomplete guard" "media expiry is not quiesced" drillguard runbook
fenced && bad "upgrade: capture fenced the database although on was incomplete" || ok "upgrade: ... nothing fenced"
expect_refused "upgrade: off while on is incomplete (no capture yet, timer still enabled)" "guard stays ON" rb restore-guard.sh off
hsh 'test -e /var/lib/beachhero/RESTORE-IN-PROGRESS' && ok "upgrade: ... the marker stays" || bad "upgrade: marker gone"
nofault disable beachhero-media-expiry.timer
hsh "sed -i 's/^BEACHHERO_MEDIA_EXPIRY=.*/BEACHHERO_MEDIA_EXPIRY=apply/' /etc/beachhero/media-sweep.env; systemctl disable beachhero-media-expiry.timer"
expect_refused "upgrade: capture with the mode set back to apply by hand" "media expiry mode is 'apply'" rb restore-guard.sh capture
fenced && bad "upgrade: fenced with mode apply" || ok "upgrade: ... nothing fenced"
expect_ok "upgrade: on again completes the guard" "restore guard ON: app stopped" rb restore-guard.sh on
check "upgrade: ... app and timers stopped, expiry timer disabled, mode dry-run" bash -c "! docker exec $C systemctl is-active --quiet beachhero && [ \"\$(docker exec $C systemctl is-enabled beachhero-media-expiry.timer || true)\" = disabled ] \
  && for t in beachhero-media-expiry beachhero-media-sweep beachhero-draft-expiry; do ! docker exec $C systemctl is-active --quiet \$t.timer || exit 1; done && docker exec $C grep -qx 'BEACHHERO_MEDIA_EXPIRY=dry-run' /etc/beachhero/media-sweep.env"
expect_ok "upgrade: restore-drill.sh guard check passes on the completed guard" "expiry quiesced: beachhero-media-expiry timer and service stopped, timer not enabled, mode dry-run" drillguard runbook
expect_refused "upgrade: LIVE FINDING: the live restore-drill.sh guard check reports a correct (disabled) guard as failed" "is not masked" drillguard live
expect_refused "upgrade: the app cannot be started by hand under the marker (skipped, not active)" "x" bash -c "docker exec $C systemctl start beachhero; docker exec $C systemctl is-active --quiet beachhero || { echo x; exit 1; }"
expect_refused "upgrade: rollback.sh under the marker" "restore guard is on" rb rollback.sh "$REL1N"
expect_ok "upgrade: capture" "CAPTURED: session [0-9a-f]{32}" rb restore-guard.sh capture
fenced && ok "upgrade: ... the database is fenced" || bad "upgrade: not fenced"

echo "== Guard Off with a timer that will not come back"
fault enable beachhero-draft-expiry.timer always
expect_refused "upgrade: off with a failing timer enable (aborted incident: untouched old primary)" "FAIL: timers not back: beachhero-draft-expiry.timer\([a-z-]+/inactive\)" rb restore-guard.sh off
grep -q "RELEASED: session" <<<"$LAST_OUT" && ok "upgrade: ... the restore was proven and the database reopened first" || bad "upgrade: release missing"
check "upgrade: ... reopen pending stays (root 0600), the marker is gone" bash -c "[ \"\$(docker exec $C stat -c '%U %a' /var/lib/beachhero-recovery/reopen-pending)\" = 'root 600' ] && ! docker exec $C test -e /var/lib/beachhero/RESTORE-IN-PROGRESS"
expect_ok "upgrade: status shows the pending release" "OFF PENDING: timers not verified back" rb restore-guard.sh status
expect_refused "upgrade: rollback.sh while the release is pending" "a restore release has not finished" rb rollback.sh "$REL1N"
expect_refused "upgrade: 60-deploy.sh while the release is pending" "a restore release has not finished" deploy $H2
expect_refused "upgrade: migrate.sh while the release is pending" "a restore release has not finished" rb migrate.sh "$REL1"
expect_refused "upgrade: media-expiry-mode.sh apply while the release is pending" "a restore release has not finished" approved rb media-expiry-mode.sh apply
expect_refused "upgrade: off again with the fault still there" "timers not back" rb restore-guard.sh off
grep -q "resuming: reopen pending" <<<"$LAST_OUT" && ok "upgrade: ... off resumes under the lock (no second release)" || bad "upgrade: off did not resume"
nofault enable beachhero-draft-expiry.timer
expect_ok "upgrade: off retry once the cause is fixed" "restore guard OFF: restore proven, guard check passed; timers enabled and active" rb restore-guard.sh off
check "upgrade: ... every timer enabled and active, mode dry-run, reopen pending cleared, gate open" bash -c "
  for t in beachhero-media-expiry beachhero-media-sweep beachhero-draft-expiry; do [ \"\$(docker exec $C systemctl is-enabled \$t.timer)\" = enabled ] && [ \"\$(docker exec $C systemctl is-active \$t.timer)\" = active ] || exit 1; done
  ! docker exec $C test -e /var/lib/beachhero-recovery/reopen-pending && docker exec $C grep -qx 'BEACHHERO_MEDIA_EXPIRY=dry-run' /etc/beachhero/media-sweep.env && docker exec $C /usr/local/sbin/beachhero-restore-proof gate-check >/dev/null"
expect_ok "upgrade: the app starts through its gate-check hook" "active" bash -c "docker exec $C systemctl start beachhero && docker exec $C systemctl is-active beachhero"
expect_ok "upgrade: off once more is a no-op" "restore guard is not on and no release is pending" rb restore-guard.sh off

echo "== expiry activation after a recovery needs a dry run after the release"
expect_refused "upgrade: apply right after the release" "no expiry dry run logged since the last restore release" approved rb media-expiry-mode.sh apply
hsh 'sleep 1; systemctl start beachhero-media-expiry.service'
expect_ok "upgrade: apply after a post-release dry run" "BEACHHERO_MEDIA_EXPIRY=apply" approved rb media-expiry-mode.sh apply
expect_ok "upgrade: a normal deploy after the recovery" "deployed and healthy: $H2" deploy $H2
grep -q "pgBackRest configuration: root:postgres 0640 (root-managed)" <<<"$LAST_OUT" && ! grep -q PINNED <<<"$LAST_OUT" && ok "upgrade: ... configuration already root-managed, the pin is not re-created" || bad "upgrade: deploy 2 output"

echo
echo "runbook rehearsal: $PASS passed, $FAIL failed"
if [ -n "$EVIDENCE" ]; then mkdir -p "$EVIDENCE"; echo "$PASS passed, $FAIL failed" >"$EVIDENCE/runbook-rehearsal-summary.txt"; fi
[ "$FAIL" = 0 ]
