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
#                (stop: fault and an optional one-shot command on stop; daemon-reload: fault and an optional one-shot command, to change
#                the host at the exact step a deploy reaches); the expiry service logs what media-expiry.mts logs, with a fresh invocation
#                id per run as systemd's trusted _SYSTEMD_INVOCATION_ID (dry run with its completion line, off, a crash after the banner,
#                a completed run with safeguard and overdue warnings)
#   journalctl   per-unit journal with real timestamps (-u, _SYSTEMD_UNIT=, _SYSTEMD_INVOCATION_ID=, --since incl. @epoch, -n, -o cat);
#                timedatectl (NTP yes unless a fault file); curl (app health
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
#                timers, writes the reopening record and clears it
#   expiry       apply needs a dry-run inventory COMPLETED after the complete reopening (or in the last 7 days on a first activation):
#                empty history, an off-mode run, a banner without its completion line (crash), a forged completion line outside the
#                unit's own invocation, evidence from before the reopening and a release without its reopening record all refuse; a
#                completed inventory with tripwire and overdue warnings is accepted and shown for review; a second restore cycle with
#                the supported pause during the restore: off names the two timers it resumed and says expiry stays paused; resume
#                gives back the enablement off would have restored
#   abort host   a first install that stops before the switch (pre-HERO-16 release, live backup layout): the timer stop failing, a
#                tampered pin, an expiry run that does not finish, the configuration owner reset while expiry stops (preflight refuses
#                again), a hook install that fails are SAFE ABORTS: old release running and restartable, old hooks, no proof, expiry
#                timer back, the pin kept byte for byte and every other entry point refused until the deploy is rerun (resume of an
#                interrupted first install); the owner reset after the hooks are written is an intentional HOLD (proof and hooks stay,
#                guarded units refused, expiry stopped, migrate refused) with the printed recovery: fix, gate open, rerun -> deployed;
#                the HOLD puts the EXPIRY HOLD in place: record (prior enablement and mode, root 0600), mode lowered from apply to
#                dry-run and verified (the enforcement point every expiry run reads), timer disabled; a modeled boot after the gate
#                reopens leaves it disabled and inactive while the other enabled timers start (a control shows the same model starts an
#                enabled timer); apply is refused while held; an aborted and a successful retry re-assert the hold first and keep it;
#                resume (media-expiry-mode.sh resume) is refused in apply mode, with the gate closed and under either lock holder, a
#                failed resume puts the timer back to held and keeps the record, a verified one restores the recorded enablement and
#                removes the record; an older hold record (loose permissions) is re-asserted, never dropped; stop races with a RAW
#                operator disable --now (best effort, documented as unsupported): a refused stop, a stop then abort and a stop then
#                successful deploy never start or enable it; unreadable enablement at give-back is not restored; active-but-disabled
#                comes back with start only; the supported pause during the deploy's stop (abort and success) and the LATE pause
#                launched inside the give-back's own start (abort and success) both block every future start (the late one waits for
#                the expiry lock and lands after the give-back); with an expiry run still in flight they report INCOMPLETE (exit 3, the
#                run is never interrupted) and a repeat pause after it ends reports paused; an in-flight catch-up run dispatched during
#                the give-back with mode apply on success, safe abort and automatic rollback gives INCOMPLETE, an unreadable service
#                state gives INCOMPLETE (unknown, never taken as stopped), a run that ends within the wait gives paused; pause works
#                under the maintenance lock and refuses under the expiry lock; a HOLD whose
#                timer disable fails once (gate repair, modeled boot = dry run only, retry disables, boot does not start it) or always
#                (retry completes, boot runs dry runs only), and a HOLD whose mode write fails (NOT durable reported, retry SAFE ABORTs
#                until dry-run succeeds)
#   matrix host (also on its own: RB_SCOPE=pause-matrix): the pause re-verified under the expiry lock after its wait (same hold_id, timer
#                disabled and inactive, service verified inactive), SUPERSEDED (exit 4) after a resume or a newer hold during the wait with
#                nothing taken back, INCOMPLETE for drift, a busy lock, a run in flight or an unknown state (one timed budget), FAIL on a
#                failed disable, and restore-guard.sh off reporting the hold (non-deleting mode) and the actual timer state separately
# Usage (repository root, Docker running): deploy/recovery/runbook.rehearsal.sh [evidence-dir]
#        scoped rerun of the pause matrix only: RB_SCOPE=pause-matrix deploy/recovery/runbook.rehearsal.sh [evidence-dir]
#        release success contract and paired fallback: RB_SCOPE=rollback-health deploy/recovery/runbook.rehearsal.sh [evidence-dir]
#        first-install failure and return to the live code: RB_SCOPE=first-install [FI_F2_ART=<F2 artifact> FI_F2_SHA=<sha> TMPDIR=<disk dir>] \
#          deploy/recovery/runbook.rehearsal.sh [evidence-dir]   (the full run covers neither scope; run all three)
set -Eeuo pipefail
trap 'echo "ERROR: line $LINENO: $BASH_COMMAND" >&2' ERR
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
PROOF=$ROOT/deploy/recovery/restore-proof.sh
RB=$ROOT/deploy/recovery/runbook
LIVE=${BH_LIVE_RUNBOOK:-/home/adrian/OpenBot/Shared/BeachHero/release-prod/vps-runbook}
IMAGE=postgres:17
EVIDENCE=${1:-}
W=$(mktemp -d "${TMPDIR:-/tmp}/bh-rb.XXXXXX"); chmod 0755 "$W"   # TMPDIR on disk for a real (large) FI_F2_ART
TAG=bhrb$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')
PASS=0; FAIL=0
cleanup() {
  if [ -n "${KEEP_REHEARSAL:-}" ]; then echo "kept $W (containers $TAG-*)"; return 0; fi
  for c in FRESH UPG ABORT MATRIX MATRIXL RH; do docker rm -f "$TAG-$c" >/dev/null 2>&1 || true; done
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
exec 8>&- 9>&-   # systemd never hands a unit or a client the caller's lock descriptors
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
jlog() { echo "$(date +%s) ${3:--} $2" >>"$J/$1"; }   # epoch, invocation id ("-" = none), text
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
  # one-shot: another actor acts while this start is in flight (moved aside first, so the hook may call systemctl itself)
  if [ -e $S/before-start-$u ]; then mv -f $S/before-start-$u $S/.hook-start.$$; sh $S/.hook-start.$$; rm -f $S/.hook-start.$$; fi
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
    beachhero.service) touch $S/$u.active; app_proc; jlog $u "Started beachhero.service";;
    beachhero-media-expiry.service)
      # the lines media-expiry.mts prints, under one invocation id per run (systemd's INVOCATION_ID / _SYSTEMD_INVOCATION_ID)
      m=$(expiry_mode); inv=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
      if [ -e $S/expiry-crash ]; then rm -f $S/expiry-crash
        jlog $u "Media expiry dry run (BEACHHERO_MEDIA_EXPIRY=$m): nothing will be deleted." $inv
        jlog $u "Error: connect ECONNREFUSED 127.0.0.1:5432" $inv; echo "Job for $u failed." >&2; return 1
      fi
      case $m in
        apply) jlog $u "Due 0 of 3 published or hidden item(s); batch 50, max-items 500, max-due 100." $inv
               jlog $u "Expired 0 item(s) in 0 batch(es), removed 0 file(s)." $inv;;
        off) jlog $u "Media expiry disabled (BEACHHERO_MEDIA_EXPIRY=off). Nothing will be deleted; checking for overdue items only." $inv
             jlog $u "Due 0 of 3 published or hidden item(s)." $inv;;
        *) jlog $u "Media expiry dry run (BEACHHERO_MEDIA_EXPIRY=$m): nothing will be deleted." $inv
           if [ -e $S/expiry-warn ]; then rm -f $S/expiry-warn
             jlog $u "Due 12 of 20 published or hidden item(s); batch 50, max-items 500, max-due 10." $inv
             jlog $u "Refused: 12 due is more than --max-due 10. Nothing was deleted. (synthetic)" $inv
             jlog $u "Overdue: 2 item(s) are more than 36 hours past their expiry date and still stored (synthetic)." $inv
             jlog $u "Media expiry dry run inventory complete (invocation $inv): due 12 of 20, would expire 0, refused (max_due), 2 overdue. Nothing was deleted." $inv
             echo "Job for $u failed because the control process exited with error code." >&2; return 1
           fi
           jlog $u "Due 0 of 3 published or hidden item(s); batch 50, max-items 500, max-due 100." $inv
           jlog $u "Would expire 0 item(s) this run." $inv
           jlog $u "Media expiry dry run inventory complete (invocation $inv): due 0 of 3, would expire 0. Nothing was deleted." $inv;;
      esac;;
    *) jlog $u "Finished $u (synthetic oneshot)";;
  esac
}
app_proc() {   # a stand-in app process whose cwd is the release it was started from ($S/serve-from: one-shot wrong start directory)
  local d; [ ! -f $S/beachhero.pid ] || kill "$(cat $S/beachhero.pid)" $(cat $S/beachhero.child 2>/dev/null) 2>/dev/null || true
  d=$(readlink -f /opt/beachhero/current); [ ! -d "$d/apps/web" ] || d=$d/apps/web
  if [ -e $S/serve-from ]; then d=$(cat $S/serve-from); rm -f $S/serve-from; fi
  rm -f $S/beachhero.child
  if [ -e $S/app-forks ]; then   # the main process forks the listener (as a server that serves from a child would)
    (for f in /proc/$BASHPID/fd/*; do n=${f##*/}; [ "$n" -le 2 ] 2>/dev/null || eval "exec $n>&-"; done 2>/dev/null; cd "$d" && exec bash -c 'sleep 2147483647 & echo $! >/var/lib/fakesd/beachhero.child; wait') </dev/null >/dev/null 2>&1 &
    echo $! >$S/beachhero.pid; for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s $S/beachhero.child ] && break; sleep 0.1; done
  else
    (for f in /proc/$BASHPID/fd/*; do n=${f##*/}; [ "$n" -le 2 ] 2>/dev/null || eval "exec $n>&-"; done 2>/dev/null; cd "$d" && exec sleep 2147483647) </dev/null >/dev/null 2>&1 &
    echo $! >$S/beachhero.pid
  fi
}
do_stop() {
  local u=$1
  if ispg $u; then pgctl status >/dev/null 2>&1 && pgctl stop -m fast >/dev/null; return 0; fi
  if [ -e $S/before-stop-$u ]; then sh $S/before-stop-$u; rm -f $S/before-stop-$u; fi   # one-shot: another actor acts while this stop is in flight
  if fault stop $u; then echo "Failed to stop $u (injected fault)." >&2; return 1; fi
  rm -f $S/$u.active
  if [ $u = beachhero.service ] && [ -f $S/beachhero.pid ]; then kill "$(cat $S/beachhero.pid)" $(cat $S/beachhero.child 2>/dev/null) 2>/dev/null || true; rm -f $S/beachhero.pid $S/beachhero.child; fi
  if [ -e $S/on-stop-$u ]; then sh $S/on-stop-$u; rm -f $S/on-stop-$u; fi   # one-shot: something else changes the host during this stop
  return 0
}
rc=0
case $verb in
  daemon-reload)
    if fault daemon-reload all; then echo "Failed to reload daemon (injected fault)." >&2; exit 1; fi
    if [ -e $S/on-daemon-reload ]; then sh $S/on-daemon-reload; rm -f $S/on-daemon-reload; fi;;
  is-active)
    u=$(norm "${a[0]}")
    if fault is-active $u; then echo "Failed to connect to bus: Connection refused (injected fault)" >&2; exit 1; fi   # no stdout: unreadable
    if ispg $u; then if pgctl status >/dev/null 2>&1; then say active; exit 0; else say inactive; exit 3; fi; fi
    if [ -e $S/$u.active ]; then say active; exit 0; fi; say inactive; exit 3;;
  is-enabled)
    u=$(norm "${a[0]}")
    if fault is-enabled $u; then echo "Failed to connect to bus: Connection refused (injected fault)" >&2; exit 1; fi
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
    case $prop in MainPID) if [ -e $S/$u.active ] && [ -f $S/${u%.service}.pid ]; then cat $S/${u%.service}.pid; else echo 0; fi;;
      DropInPaths) ls -1 "$U/$u.d/"*.conf 2>/dev/null | tr '\n' ' '; echo;;
      LoadState) if fault show $u; then exit 1; elif [ -e $S/$u.masked ]; then echo masked; elif known $u; then echo loaded; else echo not-found; fi;;
      *) echo;; esac;;
  list-timers) echo "NEXT LEFT LAST PASSED UNIT ACTIVATES"; for x in "${a[@]}"; do echo "- - - - $x $([ -e $S/$x.active ] && echo active || echo inactive)"; done;;
  *) echo "fake systemctl: unsupported verb $verb" >&2; exit 1;;
esac
exit $rc
SC
cat >"$S/journalctl" <<'JC'
#!/bin/bash
# journal lines: "epoch invocation text" (invocation "-": not written by a unit invocation, e.g. a forged line)
u=""; since=""; n=""; inv=""; cat=0
while [ $# -gt 0 ]; do case $1 in -u) u=$2; shift 2;; --since) since=$2; shift 2;; -n) n=$2; shift 2;; -o) [ "$2" = cat ] && cat=1; shift 2;;
  _SYSTEMD_UNIT=*) u=${1#*=}; shift;; _SYSTEMD_INVOCATION_ID=*) inv=${1#*=}; shift;; *) shift;; esac; done
case $u in *.*) ;; *) u=$u.service;; esac
F=/var/log/fakejournal/$u
[ -f "$F" ] || { [ $cat = 1 ] || echo "-- No entries --"; exit 0; }
case $since in "") s=0;; -7d) s=$(( $(date +%s) - 7 * 86400 ));; @*) s=${since#@};; *) s=$(date -d "$since" +%s) || exit 1;; esac
out=$(awk -v s="$s" -v i="$inv" '$1 >= s && (i == "" || $2 == i)' "$F" | while read -r e iv rest; do
  if [ $cat = 1 ]; then printf '%s\n' "$rest"; else echo "$(date -u -d "@$e" '+%b %d %H:%M:%S') vps $u: $rest"; fi; done)
[ -z "$n" ] || out=$(tail -n "$n" <<<"$out")
if [ -n "$out" ]; then echo "$out"; elif [ $cat = 0 ]; then echo "-- No entries --"; fi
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
# rollback-health scope: faults of the release the app process RUNS (its cwd), not of the link: health 500, a cut response (200 printed,
# curl exit 18) or a stalled one (nothing until --max-time, exit 28; without --max-time it hangs)
S=/var/lib/fakesd; srv=$(readlink -f /proc/$(cat $S/beachhero.pid 2>/dev/null)/cwd 2>/dev/null); srv=${srv%/apps/web}
# (a fault file names one release, "any", or a glob such as /opt/beachhero/releases/hero16bbbbbbbb2-*)
at() { local v; [ -e $S/$1 ] && v=$(cat $S/$1) && { [ "$v" = any ] || [[ "$srv" == $v ]]; }; }
! at fail-health-at || { printf 500; exit 0; }
! at health-cut-at || { printf 200; exit 18; }
[ -n "$key" ] || ! at nokey-cut-at || { printf 403; exit 18; }
if at health-hang-at; then mt=""; p=""; for a; do [ "$p" != --max-time ] || mt=$a; p=$a; done
  if [ -n "$mt" ]; then sleep "$mt"; printf 000; exit 28; fi; sleep 3600; printf 000; exit 28; fi
if [ -n "$key" ] && [ "$key" = "$exp" ]; then printf 200; else printf 403; fi
CU
cat >"$S/ss" <<'SS'
#!/bin/bash
# fake ss -Hltnp "sport = :PORT": the stand-in app process (or, with app-forks, its child) holds the port while beachhero.service is active.
# Faults: listener-foreign (a pid that is not the app's, e.g. 1, holds the port), ss-noperm (a line without the process), ss-fail (ss exits 1).
S=/var/lib/fakesd
[ ! -e $S/ss-fail ] || exit 1
[ ! -e $S/ss-noperm ] || { echo 'LISTEN 0 511 127.0.0.1:3000 0.0.0.0:*'; exit 0; }
[ ! -e $S/listener-foreign ] || { echo "LISTEN 0 511 127.0.0.1:3000 0.0.0.0:* users:((\"stale-node\",pid=$(cat $S/listener-foreign),fd=21))"; exit 0; }
[ -e $S/beachhero.service.active ] && [ -f $S/beachhero.pid ] || exit 0
p=$(cat $S/beachhero.pid); [ ! -f $S/beachhero.child ] || p=$(cat $S/beachhero.child)
echo "LISTEN 0 511 127.0.0.1:3000 0.0.0.0:* users:((\"next-server\",pid=$p,fd=19))"
SS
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
# ledger model (db-migrate.mts): files in name order, each applied once and recorded; /var/lib/fakesd/migrate-fail-at names a file that
# fails (its transaction rolls back: not recorded), which stops the run with the earlier files recorded
L=/var/lib/fakesd/ledger; touch $L
for f in $(ls "$REL/db/migrations" | sort); do
  grep -qxF "$f" $L && continue
  if [ "$(cat /var/lib/fakesd/migrate-fail-at 2>/dev/null)" = "$f" ]; then echo "migrate-fail $f" >>/var/log/rehearsal-seq.log; echo "Error: Migration ${f%.sql} failed: rehearsal fault" >&2; exit 1; fi
  echo "$f" >>$L; echo "migrate-apply $f" >>/var/log/rehearsal-seq.log; echo "applying ${f%.sql}"
done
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
  for f in systemctl journalctl timedatectl curl ss sudo systemd-run pgbackrest; do docker cp "$S/$f" "$C:/usr/bin/$f"; done
  docker exec "$C" mkdir -p /root/runbook /root/live /root/art
  for f in lib.sh 50-backup.sh 60-deploy.sh restore-guard.sh media-expiry-mode.sh rollback.sh restore-drill.sh; do docker cp "$RB/$f" "$C:/root/runbook/$f"; done
  docker cp "$S/migrate.sh" "$C:/root/runbook/migrate.sh"
  for f in lib.sh 50-backup.sh restore-guard.sh restore-drill.sh; do docker cp "$LIVE/$f" "$C:/root/live/$f"; done
  for a in $H1 $H2; do docker cp "$W/$a.tar.gz" "$C:/root/art/$a.tar.gz"; done
  hsh 'set -e; chown -R root:root /root/runbook /root/live /usr/bin/systemctl /usr/bin/journalctl /usr/bin/timedatectl /usr/bin/curl /usr/bin/ss /usr/bin/sudo /usr/bin/systemd-run /usr/bin/pgbackrest
    chmod 0755 /root/runbook/*.sh /root/live/*.sh /usr/bin/systemctl /usr/bin/journalctl /usr/bin/timedatectl /usr/bin/curl /usr/bin/ss /usr/bin/sudo /usr/bin/systemd-run /usr/bin/pgbackrest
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

# helpers for the expiry hold cases (defined before the hosts so the scoped pause matrix below can run on its own)
EXPHELD=/var/lib/beachhero-deploy/expiry-timer-held
held_rec() { hsh "test -f $EXPHELD"; }
mode_is() { [ "$(hsh "sed -n 's/^BEACHHERO_MEDIA_EXPIRY=//p' /etc/beachhero/media-sweep.env | tail -1")" = "$1" ]; }
tstate() { echo "$(hsh 'systemctl is-enabled beachhero-media-expiry.timer' || true)/$(hsh 'systemctl is-active beachhero-media-expiry.timer' || true)"; }
setapply() { hsh "sed -i '/^BEACHHERO_MEDIA_EXPIRY=/d' /etc/beachhero/media-sweep.env; printf 'BEACHHERO_MEDIA_EXPIRY=apply\n' >>/etc/beachhero/media-sweep.env"; }   # synthetic: deletion selected
seqmark() { hsh "echo '--- $1' >>/var/log/rehearsal-seq.log"; }

# ==== SCOPED PAUSE MATRIX (exact rerun on its own: RB_SCOPE=pause-matrix deploy/recovery/runbook.rehearsal.sh [evidence-dir]) ====
# One host, HERO-16 deployed, mode apply before every case (deletion selected, synthetic), modeled systemd only: no expiry worker, no
# delete, a run in flight is the marker file of the systemd stand-in. Each row asserts the exit status, the reported outcome, a forbidden
# claim, and the state afterwards: hold record, timer is-enabled/is-active, mode, service. Rows:
#   P1 no run in flight: paused (0)                    P2 run still active after the wait: INCOMPLETE (3), then paused once it ends
#   P3 service state unknown: INCOMPLETE (3) within ONE elapsed-time budget (BH_EXPIRY_WAIT=2 and 5, timed)
#   P4 the timer disable fails: FAIL (1), never paused P5 a supported resume during the wait: SUPERSEDED (4), resume's state kept
#   P6 a newer hold during the wait: SUPERSEDED (4), the newer record untouched     P7 the timer re-enabled during the wait: INCOMPLETE (3)
#   P8 the expiry lock stays busy after the wait: INCOMPLETE (3)                    P9 a run that ends within the wait: paused (0)
#   G1-G4 restore-guard.sh off: no hold (three timers resumed); hold before off (stays PAUSED, verified disabled/inactive); a pause at the
#   reopening whose timer disable fails (hold and non-deleting mode reported, timer NOT verified paused); the same pause succeeding (PAUSED)
# Incomplete hold rows (the EFFECTIVE mode, lib.sh exp_mode_verdict, verified separately from record, timer and worker at each point):
#   C1 mode write AND timer disable fail: pause 1 (INCOMPLETE hold, MAY DELETE), no-op off 1 (record, apply, enabled/active kept), resume
#      refused; C2 mode write fails alone: pause 1, no-op off 1 (disabled/inactive, a manual start may DELETE); C3 dry-run + pause: paused 0,
#      same hold_id; N1 no-op off on the real hold 0 (is held); C4 invalid value / C5 unsafe file: no-op off 1, never non-deleting, pause
#      does not overwrite an operator's value, resume refused; N2 real hold, timer disable fails: non-deleting is true, NOT verified paused 0
#   W1 BH_EXPIRY_WAIT=08 (decimal 8 s), unknown state: INCOMPLETE 3 within 8 + 3 s; W2 BH_EXPIRY_WAIT=abc: noted first, default wait
#   G5 off after a restore while a pause leaves an incomplete hold (apply hand edit, both faults): exit 1, INCOMPLETE named, steps printed
#   N3 mode off, timer disable fails: the warning, durable and FAIL lines say an overdue check, never a dry run or an inventory
#   A1-A5 approved apply while a hold record exists: always refused (1), record byte-identical, mode and timer unchanged; the message
#      names the mode and timer read under the expiry lock: INCOMPLETE (apply: "already selected", not turned off; invalid mode) with the
#      dry-run then pause steps, or the real hold (verified dry-run, timer paused or not); never "deletion stays off" from a record alone
#   A1u/A1e/A3u/A3e the same applies when the optional record excerpt read fails (I/O error) or is empty: still refused (1) with a
#      neutral note, the mode, the timer and the steps, nothing changed (never a silent exit)
#   G6/G7 Guard Off after a restore in the supported mode off (hold placed / no hold): NEXT says an overdue check, not a DRY RUN, and
#      names dry-run as the step before the inventory apply needs
#   L1-L4 legacy install (no restore proof): incomplete hold (guard not on / on: marker kept), real hold "stays held" with resume marked
#      NOT available (and resume refusing), real hold with the timer started by hand (non-deleting, NOT verified paused); LA legacy
#      approved apply refused (proof missing), state unchanged
#   Every row also asserts the worker: the service state and no deleting run ("Expired") in the modeled journal.
MXS=beachhero-media-expiry.service; MXT=beachhero-media-expiry.timer; MXF=/var/lib/fakesd/beachhero-media-expiry.service.active
mx_pause() {   # wait-seconds [env...]: run pause now; sets MX_RC, MX_OUT, MX_SECS (wall clock)
  local w=$1 b; shift; b=$(date +%s); MX_RC=0
  MX_OUT=$(docker exec -i -e BH_EXPIRY_WAIT="$w" "$@" "$C" /root/runbook/media-expiry-mode.sh pause 2>&1 </dev/null) || MX_RC=$?
  MX_SECS=$(( $(date +%s) - b ))
}
mx_bg_pause() {   # wait-seconds [env...]: start pause in the background; returns once it is in its unlocked wait
  local w=$1 i; shift; : >"$W/mx-pause.log"
  docker exec -i -e BH_EXPIRY_WAIT="$w" "$@" "$C" /root/runbook/media-expiry-mode.sh pause >"$W/mx-pause.log" 2>&1 </dev/null &
  MX_PID=$!
  for i in $(seq 1 150); do grep -q 'waiting up to' "$W/mx-pause.log" && return 0; sleep 0.2; done
  bad "matrix: the background pause never reached its wait: $(tr '\n' ' ' <"$W/mx-pause.log" | cut -c1-400)"; return 1
}
mx_bg_end() { MX_RC=0; wait "$MX_PID" || MX_RC=$?; MX_OUT=$(cat "$W/mx-pause.log"); }
mx_hid() { hsh "sed -n 's/^hold_id=//p' $EXPHELD 2>/dev/null | head -1" || true; }
mx_svc() { hsh "systemctl is-active $MXS" 2>/dev/null || true; }
mx_expired() { hsh 'n=$(grep -c " Expired " /var/log/fakejournal/beachhero-media-expiry.service 2>/dev/null); echo "${n:-0}"'; }   # 0 also when the worker never ran   # deleting runs logged by the modeled worker
mx_row() {   # label, exit, expected ERE, forbidden ERE|'', record held|none, timer state, mode, service state|-
  local l=$1 rc=$2 e=$3 f=$4 r=$5 ts=$6 m=$7 sv=$8 why="" t
  [ "$MX_RC" = "$rc" ] || why="$why exit $MX_RC, want $rc;"
  grep -qE -- "$e" <<<"$MX_OUT" || why="$why expected output missing;"
  [ -z "$f" ] || ! grep -qE -- "$f" <<<"$MX_OUT" || why="$why forbidden claim present: $(grep -m1 -oE -- "$f.*" <<<"$MX_OUT" | cut -c1-160);"
  if [ "$r" = held ]; then held_rec || why="$why no hold record;"; else ! held_rec || why="$why hold record present;"; fi
  t=$(tstate); [ "$t" = "$ts" ] || why="$why timer $t, want $ts;"
  mode_is "$m" || why="$why mode not $m;"
  [ "$sv" = - ] || [ "$(mx_svc)" = "$sv" ] || why="$why service $(mx_svc), want $sv;"
  [ "$(mx_expired)" = "${MX_X0:-0}" ] || why="$why the worker logged a deleting run;"
  if [ -z "$why" ]; then ok "matrix: $l: exit $rc, record $r, timer $ts, mode $m, worker: service $sv, no deleting run: $(grep -m1 -oE -- "$e" <<<"$MX_OUT" | cut -c1-150)"
  else bad "matrix: $l:$why output: $(tr '\n' ' ' <<<"$MX_OUT" | cut -c1-900)"; fi
}
mx_resume() { expect_ok "matrix: $1: resume (explicit)" "resumed \((enabled|disabled)/active, mode dry-run\); the hold record is removed" rb media-expiry-mode.sh resume; }
mx_repause() { mx_pause 5; mx_row "$1: pause again" 0 "$MXT paused: disabled and inactive, $MXS inactive \(no run in flight\)" "INCOMPLETE|SUPERSEDED" held disabled/inactive dry-run inactive; }
mx_nodisable_since() { local n; n=$(hsh "grep -nF -- '--- $1' /var/log/rehearsal-seq.log | tail -1 | cut -d: -f1"); ! hsh "awk 'NR>$n' /var/log/rehearsal-seq.log | grep -Eq '^systemctl (disable|stop|mask)( --now)? $MXT'"; }
pause_matrix() {
  echo "== matrix host: pause after its wait (same hold, timer, service), Guard Off reporting, one unknown-state budget"
  mkhost MATRIX
  rb 50-backup.sh >/dev/null
  expect_ok "matrix: setup: deploy $H1 (HERO-16 installed, every timer enabled and active)" "deployed and healthy: $H1" deploy $H1
  MX_X0=$(mx_expired)
  local PAUSED="$MXT paused: disabled and inactive, $MXS inactive \(no run in flight\), every future run blocked from deleting \(hold record $EXPHELD, hold_id [0-9a-f]{16}, mode dry-run, re-verified under the expiry lock after the wait\)"
  # P1
  setapply; mx_pause 5
  mx_row "P1 no run in flight" 0 "$PAUSED" "INCOMPLETE|SUPERSEDED|FAIL" held disabled/inactive dry-run inactive
  mx_resume P1
  # P2
  setapply; hsh "touch $MXF"; mx_pause 2
  mx_row "P2 run still in flight after the wait" 3 "INCOMPLETE: scheduled starts are blocked \($MXT disabled and inactive, mode dry-run, hold record $EXPHELD hold_id [0-9a-f]{16}, re-verified under the expiry lock\), but $MXS is still active after 2s" "paused:|SUPERSEDED" held disabled/inactive dry-run active
  hsh "rm -f $MXF"; mx_repause P2; mx_resume P2
  # P3: unknown answers (no output, exit 1) for every query of the service; the whole pause stays within its one budget
  setapply; fault is-active $MXS always; mx_pause 2
  mx_row "P3 service state unknown, BH_EXPIRY_WAIT=2 (${MX_SECS}s)" 3 "INCOMPLETE: .*but the state of $MXS is unknown \(systemd gave no verifiable answer within 2s\)" "paused:|SUPERSEDED" held disabled/inactive dry-run -
  check "matrix: P3 timing: one elapsed-time budget: the unknown-state pause with BH_EXPIRY_WAIT=2 took ${MX_SECS}s (limit 2 + 3 s for the docker exec and the lock work; 51519e4 took 14 s)" test "$MX_SECS" -le 5
  setapply; mx_pause 5
  mx_row "P3 service state unknown, BH_EXPIRY_WAIT=5 (${MX_SECS}s)" 3 "state of $MXS is unknown \(systemd gave no verifiable answer within 5s\)" "paused:|SUPERSEDED" held disabled/inactive dry-run -
  check "matrix: P3 timing: BH_EXPIRY_WAIT=5 took ${MX_SECS}s (limit 5 + 3 s)" test "$MX_SECS" -le 8
  nofault is-active $MXS; mx_repause P3; mx_resume P3
  # P4: the timer disable fails once
  setapply; fault disable $MXT; mx_pause 5
  mx_row "P4 the timer disable fails" 1 "^FAIL: (the pause is NOT complete|future runs are blocked from deleting durably, but $MXT is not verified disabled and inactive \(is-enabled: enabled, is-active: active\))" "paused:|INCOMPLETE|SUPERSEDED" held enabled/active dry-run inactive
  mx_repause P4; mx_resume P4
  # P5: the reviewer's race: a supported resume during the unlocked wait
  setapply; hsh "touch $MXF"
  if mx_bg_pause 15; then
    local h5; h5=$(mx_hid)
    expect_ok "matrix: P5 a supported resume while the pause waits" "resumed \(enabled/active, mode dry-run\); the hold record is removed" rb media-expiry-mode.sh resume
    seqmark MXP5; hsh "rm -f $MXF"; mx_bg_end
    mx_row "P5 resume during the wait (old pause)" 4 "^SUPERSEDED: the hold this pause put in place \(hold_id $h5\) no longer applies after the wait: a supported resume removed it \(no hold record\)" "paused:|INCOMPLETE" none enabled/active dry-run inactive
    grep -q "now: $MXT is-enabled enabled, is-active active; mode dry-run (verified non-deleting); .*does NOT report expiry as paused" <<<"$MX_OUT" && mx_nodisable_since MXP5 \
      && ok "matrix: P5 ... the old pause reports the current state and took nothing back (no disable, stop or record after the resume)" || bad "matrix: P5 old pause wrote or misreported: $(tr '\n' ' ' <<<"$MX_OUT" | cut -c1-600)"
  fi
  # P6: a newer hold (a second pause after a resume) during the old pause's wait
  setapply; hsh "touch $MXF"
  if mx_bg_pause 15; then
    local h6a h6b s6; h6a=$(mx_hid)
    expect_ok "matrix: P6 a supported resume while the first pause waits" "resumed \(enabled/active, mode dry-run\)" rb media-expiry-mode.sh resume
    local o6 r6=0; o6=$(docker exec -i -e BH_EXPIRY_WAIT=1 "$C" /root/runbook/media-expiry-mode.sh pause 2>&1 </dev/null) || r6=$?
    h6b=$(mx_hid); s6=$(hsh "sha256sum $EXPHELD")
    [ "$r6" = 3 ] && [ -n "$h6b" ] && [ "$h6b" != "$h6a" ] && ok "matrix: P6 a second pause puts a NEW hold in place (hold_id $h6b, not $h6a; INCOMPLETE while the run is active)" || bad "matrix: P6 second pause: exit $r6, ids $h6a/$h6b: $(tr '\n' ' ' <<<"$o6" | cut -c1-400)"
    seqmark MXP6; hsh "rm -f $MXF"; mx_bg_end
    mx_row "P6 newer hold during the wait (old pause)" 4 "^SUPERSEDED: the hold this pause put in place \(hold_id $h6a\) no longer applies after the wait: a newer hold replaced it \(hold_id $h6b, held by the operator" "paused:|INCOMPLETE" held disabled/inactive dry-run inactive
    [ "$(hsh "sha256sum $EXPHELD")" = "$s6" ] && mx_nodisable_since MXP6 && ok "matrix: P6 ... the newer hold record is byte-identical after the old pause ended (it wrote nothing)" || bad "matrix: P6 the old pause changed the newer record or the timer"
    mx_repause P6; mx_resume P6
  fi
  # P7: same hold, but the timer was started again by hand during the wait (unsupported drift): never paused
  setapply; hsh "touch $MXF"
  if mx_bg_pause 15; then
    hsh "systemctl enable --now $MXT" >/dev/null; hsh "rm -f $MXF"; mx_bg_end
    mx_row "P7 timer enabled again during the wait (same hold)" 3 "^INCOMPLETE: the hold record is still in place \(hold_id [0-9a-f]{16}, mode dry-run\), but $MXT is not verified disabled and inactive after the wait \(is-enabled: enabled, is-active: active\)" "paused:|SUPERSEDED" held enabled/active dry-run inactive
    mx_repause P7; mx_resume P7
  fi
  # P8: another expiry change holds the lock when the wait ends
  setapply; hsh "touch $MXF"
  if mx_bg_pause 15 -e BH_EXP_LOCK_WAIT=1; then
    hsh '(flock /run/beachhero-expiry.lock sleep 6) </dev/null >/dev/null 2>&1 &'; sleep 1; hsh "rm -f $MXF"; mx_bg_end
    mx_row "P8 expiry lock busy after the wait" 3 "^INCOMPLETE: could not re-verify under /run/beachhero-expiry.lock after the wait" "paused:|SUPERSEDED" held disabled/inactive dry-run inactive
    local i; for i in $(seq 1 20); do hsh 'flock -n /run/beachhero-expiry.lock true' && break; sleep 1; done
    mx_repause P8; mx_resume P8
  fi
  # P9: a run that ends within the wait
  setapply; hsh "touch $MXF; (sleep 3; rm -f $MXF) </dev/null >/dev/null 2>&1 &"; mx_pause 20
  mx_row "P9 run ends within the wait" 0 "$PAUSED" "INCOMPLETE|SUPERSEDED" held disabled/inactive dry-run inactive
  grep -q "waiting up to 20s for $MXS to finish the run in flight (it is not interrupted)" <<<"$MX_OUT" && ok "matrix: P9 ... it waited (not interrupted)" || bad "matrix: P9 no wait line"
  mx_resume P9
  # Guard Off: hold and timer reported separately; PAUSED only when the timer answers disabled/inactive
  mx_cycle() { setapply; expect_ok "matrix: $1: restore-guard.sh on" "restore guard ON: app stopped" rb restore-guard.sh on; expect_ok "matrix: $1: capture" "CAPTURED: session [0-9a-f]{32}" rb restore-guard.sh capture; }
  mx_off() { MX_RC=0; MX_OUT=$(hsh "$1 /root/runbook/restore-guard.sh off" 2>&1) || MX_RC=$?; }
  local RES3="timers resumed \(enabled and active\): $MXT, beachhero-media-sweep.timer, beachhero-draft-expiry.timer" RES2="timers resumed \(enabled and active\): beachhero-media-sweep.timer, beachhero-draft-expiry.timer\."
  mx_cycle G1; mx_off ""
  mx_row "G1 off, no hold" 0 "$RES3 \(beachhero-media-expiry in mode dry-run; $MXT enabled/active\)" "PAUSED|NOT verified|Expiry hold|stays paused" none enabled/active dry-run inactive
  mx_cycle G2; expect_ok "matrix: G2: pause during the restore" "$MXT paused: disabled and inactive" rb media-expiry-mode.sh pause; mx_off ""
  mx_row "G2 off, hold placed before off" 0 "$RES2 $MXT stays PAUSED by the expiry hold \($EXPHELD: held by the operator.*\): disabled/inactive, mode dry-run" "NOT verified" held disabled/inactive dry-run inactive
  grep -q "NEXT: expiry stays paused until 'media-expiry-mode.sh resume'" <<<"$MX_OUT" && ok "matrix: G2 ... NEXT says it stays paused (verified)" || bad "matrix: G2 NEXT line"
  mx_resume G2
  # G3/G4: the reviewer's timing: a supported pause runs right after the reopening's record is removed (all three timers verified back)
  hsh 'mkdir -p /opt/mx-bin; cat >/opt/mx-bin/rm; chmod 755 /opt/mx-bin/rm' <<'SHIM'
#!/bin/sh
/bin/rm "$@" || exit
if [ "$*" = "-f /var/lib/beachhero-recovery/reopen-pending" ]; then
  rc=0; /root/runbook/media-expiry-mode.sh pause >/var/log/mx-pause-at-reopen.log 2>&1 || rc=$?; echo "pause exit=$rc" >>/var/log/mx-pause-at-reopen.log
fi
SHIM
  mx_cycle G3; fault disable $MXT; mx_off "PATH=/opt/mx-bin:\$PATH"
  mx_row "G3 off, concurrent pause whose timer disable fails" 0 "$RES3\. Expiry hold: in place \($EXPHELD: held by the operator.*\), mode dry-run: every future expiry run is non-deleting\. $MXT: is-enabled enabled, is-active active: NOT verified paused" "stays PAUSED|stays paused|stays held" held enabled/active dry-run inactive
  grep -q "NEXT: expiry is NOT verified paused; run 'media-expiry-mode.sh pause' again" <<<"$MX_OUT" && hsh 'grep -q "^FAIL: " /var/log/mx-pause-at-reopen.log && grep -qx "pause exit=1" /var/log/mx-pause-at-reopen.log' \
    && ok "matrix: G3 ... the concurrent pause failed (exit 1) and off says to pause again, not that expiry stays paused" || bad "matrix: G3 NEXT or pause log: $(hsh 'cat /var/log/mx-pause-at-reopen.log' | tr '\n' ' ' | cut -c1-300)"
  mx_repause G3; mx_resume G3
  mx_cycle G4; mx_off "PATH=/opt/mx-bin:\$PATH"
  mx_row "G4 off, concurrent pause that succeeds" 0 "$RES3\. $MXT stays PAUSED by the expiry hold \($EXPHELD: held by the operator.*\), put in place after it was resumed: disabled/inactive, mode dry-run" "NOT verified" held disabled/inactive dry-run inactive
  hsh 'grep -qx "pause exit=0" /var/log/mx-pause-at-reopen.log' && ok "matrix: G4 ... the concurrent pause completed (exit 0)" || bad "matrix: G4 pause log: $(hsh 'cat /var/log/mx-pause-at-reopen.log' | tr '\n' ' ' | cut -c1-300)"
  mx_resume G4
  # ---- incomplete hold matrix: the EFFECTIVE mode (lib.sh exp_mode_verdict) is verified under the expiry lock, separately from the hold
  # record, the timer and the worker, at every confirmation point (pause, no-op Guard Off, Guard Off after a restore, resume). Synthetic
  # faults only: the mode write fails (/usr/local/bin/sed refuses 'sed -i' on media-sweep.env while /var/lib/fakesd/fail-mode-write
  # exists) and/or the timer disable fails (fault disable). No expiry service is started in these rows (worker: service state and no
  # "Expired" line, i.e. no deleting run, in its journal). Guard Off never repairs: the record, the mode and the timer stay as found.
  mx_sedshim() { hsh 'cat >/usr/local/bin/sed <<"EOF"
#!/bin/bash
if [ -e /var/lib/fakesd/fail-mode-write ]; then i=0; f=0; for x in "$@"; do case $x in -i|-i*) i=1;; /etc/beachhero/media-sweep.env) f=1;; esac; done
  [ $i$f != 11 ] || { echo "sed: cannot rename /etc/beachhero/media-sweep.env: Read-only file system (injected fault)" >&2; exit 4; }; fi
exec /usr/bin/sed "$@"
EOF
chmod 0755 /usr/local/bin/sed'; }
  mx_wfail() { hsh 'touch /var/lib/fakesd/fail-mode-write'; }; mx_wok() { hsh 'rm -f /var/lib/fakesd/fail-mode-write'; }
  # the hold record text read fails (I/O error) or comes back empty: /usr/local/bin/head on the record path only, while
  # /var/lib/fakesd/fail-hold-read holds 'fail' or 'empty'; the record itself is not touched
  mx_headshim() { hsh 'cat >/usr/local/bin/head <<"EOF"
#!/bin/bash
m=$(cat /var/lib/fakesd/fail-hold-read 2>/dev/null || true)
if [ -n "$m" ] && [ "${!#}" = /var/lib/beachhero-deploy/expiry-timer-held ]; then
  [ "$m" = empty ] && exit 0; echo "head: error reading /var/lib/beachhero-deploy/expiry-timer-held: Input/output error (injected fault)" >&2; exit 1; fi
exec /usr/bin/head "$@"
EOF
chmod 0755 /usr/local/bin/head'; }
  mx_apply_rec() { hsh "echo $1 >/var/lib/fakesd/fail-hold-read"; mx_apply; hsh 'rm -f /var/lib/fakesd/fail-hold-read'; }   # fail|empty
  mx_rec() { hsh "sha256sum $EXPHELD 2>/dev/null" || true; }
  mx_kept() {   # label, record checksum before[, who]: the record stayed byte-identical (mode and timer are asserted by the row)
    [ "$(mx_rec)" = "$2" ] && ok "matrix: $1 ... ${3:-Guard Off} kept the hold record byte-identical (no repair, no newer decision undone)" || bad "matrix: $1 the hold record changed"; }
  mx_apply() { MX_RC=0; MX_OUT=$(docker exec -i -e BH_MEDIA_EXPIRY_APPLY_APPROVED=yes-adrian-approved "$C" /root/runbook/media-expiry-mode.sh apply 2>&1 </dev/null) || MX_RC=$?; }
  mx_setmode() { hsh "sed -i '/^BEACHHERO_MEDIA_EXPIRY=/d' /etc/beachhero/media-sweep.env; printf 'BEACHHERO_MEDIA_EXPIRY=$1\n' >>/etc/beachhero/media-sweep.env"; }
  mx_sedshim; mx_headshim
  local INC="expiry hold record is in place \($EXPHELD\) but INCOMPLETE: deleting runs are NOT verified blocked \(/etc/beachhero/media-sweep.env mode: "
  local NEXTI="NEXT: deletion is NOT verified off: run 'media-expiry-mode.sh dry-run', then 'media-expiry-mode.sh pause' until it says paused \(the hold record is kept as it is\)"
  local FALSE="every future (expiry )?run is non-deleting|only as a dry run|blocked from deleting|stays held|is held|stays PAUSED|paused:|durable: every"
  local APPLY="apply \(deleting runs selected\)\)\." ENA="$MXT: is-enabled enabled, is-active active: NOT verified paused, a scheduled, boot or manual start may DELETE"
  local DIS="$MXT: is-enabled disabled, is-active inactive \(disabled and inactive, but a manual start may DELETE\)"
  local MXM=/root/runbook/media-expiry-mode.sh
  # approved apply while a hold record exists: always refused, changes nothing, and reports what it observed under the expiry lock
  local AFALSE="deletion stays off|REFUSED: the expiry hold is in place|verified non-deleting\)|stays dry-run"
  local AINC="^REFUSED: the expiry hold record is in place \($EXPHELD: held by .*\) but INCOMPLETE: deleting runs are NOT verified blocked \(mode "
  local RECU="record present, its text unreadable or empty"
  local AINCU="^REFUSED: the expiry hold record is in place \($EXPHELD: $RECU\) but INCOMPLETE: deleting runs are NOT verified blocked \(mode "
  local ASTEP="Run '$MXM dry-run', then '$MXM pause' until it says paused; resume and apply only after that"
  local AREAL="^REFUSED: the expiry hold is in place \($EXPHELD: held by .*\); this command changed nothing \(mode dry-run \(verified non-deleting\), read under the expiry lock; $MXT is-enabled "
  local AREALU="^REFUSED: the expiry hold is in place \($EXPHELD: $RECU\); this command changed nothing \(mode dry-run \(verified non-deleting\), read under the expiry lock; $MXT is-enabled "
  local HELDV="^$MXT is held \(expiry hold record $EXPHELD\): disabled/inactive, mode dry-run \(verified non-deleting\); media-expiry-mode.sh resume brings it back"
  local h1 s1
  # C1: the case Reviewer and Security hold: mode write AND timer disable fail
  setapply; mx_wfail; fault disable $MXT; mx_pause 5; h1=$(mx_hid)
  mx_row "C1 pause: mode write AND timer disable fail" 1 "expiry hold: WARNING: $MXT could NOT be verified disabled and stopped \(is-enabled: enabled, is-active: active\), AND the mode is NOT verified non-deleting \(mode: apply \(deleting runs selected\)\): a reboot, a scheduled or a manual start may run it and it MAY DELETE" "$FALSE" held enabled/active apply inactive
  grep -q "This is NOT a durable hold: the hold record $EXPHELD stays as an INCOMPLETE hold (it records the intent; it does not block deletion)" <<<"$MX_OUT" && grep -q '^FAIL: the pause is NOT complete' <<<"$MX_OUT" \
    && ok "matrix: C1 ... the first warning and the hold line call it an INCOMPLETE hold, never non-deleting" || bad "matrix: C1 hold lines: $(tr '\n' ' ' <<<"$MX_OUT" | cut -c1-600)"
  s1=$(mx_rec); mx_off ""
  mx_row "C1 no-op Guard Off (incomplete hold, timer on)" 1 "^${INC}${APPLY} $ENA" "$FALSE" held enabled/active apply inactive
  grep -qE "^$NEXTI" <<<"$MX_OUT" && ok "matrix: C1 ... NEXT: dry-run, then pause (actionable)" || bad "matrix: C1 NEXT line"
  mx_kept C1 "$s1"
  expect_refused "matrix: C1: resume refuses while the mode is apply (the hold stays)" "REFUSED: the mode is apply" rb media-expiry-mode.sh resume
  s1=$(mx_rec); mx_apply
  mx_row "A1 approved apply, incomplete hold (apply, timer on)" 1 "${AINC}apply \(deleting runs selected\), read under the expiry lock; $MXT is-enabled enabled, is-active active: NOT verified paused, a scheduled, boot or manual start may DELETE\)\. This command changed nothing: deletion is already selected and this refusal does not turn it off\. $ASTEP" "$AFALSE" held enabled/active apply inactive
  mx_kept A1 "$s1" "the refused apply"
  # A1u/A1e: the optional record excerpt cannot be read (I/O error) or reads empty: the same refusal, exit 1, mode, timer and steps
  local r; for r in fail:A1u empty:A1e; do
    mx_apply_rec ${r%%:*}
    mx_row "${r#*:} approved apply, incomplete hold, record text read: ${r%%:*}" 1 "${AINCU}apply \(deleting runs selected\), read under the expiry lock; $MXT is-enabled enabled, is-active active: NOT verified paused, a scheduled, boot or manual start may DELETE\)\. This command changed nothing: deletion is already selected and this refusal does not turn it off\. $ASTEP" "$AFALSE" held enabled/active apply inactive
    mx_kept ${r#*:} "$s1" "the refused apply"
  done
  # C2: the mode write still fails, the timer disable now succeeds
  mx_pause 5
  mx_row "C2 pause: mode write fails, timer disable succeeds" 1 "expiry hold: FAILED: deleting runs are NOT verified blocked \(/etc/beachhero/media-sweep.env mode reads 'apply'\)\. This is NOT a durable hold: the hold record $EXPHELD stays as an INCOMPLETE hold" "$FALSE" held disabled/inactive apply inactive
  s1=$(mx_rec); mx_off ""
  mx_row "C2 no-op Guard Off (incomplete hold, timer disabled and inactive)" 1 "^${INC}${APPLY} $DIS" "$FALSE" held disabled/inactive apply inactive
  mx_kept C2 "$s1"
  mx_apply
  mx_row "A2 approved apply, incomplete hold (apply, timer disabled and inactive)" 1 "${AINC}apply \(deleting runs selected\), read under the expiry lock; $MXT is-enabled disabled, is-active inactive: disabled and inactive, but a manual start may DELETE\)\. This command changed nothing: deletion is already selected" "$AFALSE" held disabled/inactive apply inactive
  mx_kept A2 "$s1" "the refused apply"
  # C3: the printed steps complete the SAME hold
  mx_wok; expect_ok "matrix: C3: the printed first step: dry-run" "BEACHHERO_MEDIA_EXPIRY=dry-run" rb media-expiry-mode.sh dry-run
  mx_pause 5
  mx_row "C3 pause after dry-run: the incomplete hold completes" 0 "$PAUSED" "INCOMPLETE|SUPERSEDED|FAIL" held disabled/inactive dry-run inactive
  [ -n "$h1" ] && [ "$(mx_hid)" = "$h1" ] && ok "matrix: C3 ... the same hold_id $h1 (completed, not replaced)" || bad "matrix: C3 hold_id $(mx_hid), want $h1"
  s1=$(mx_rec); mx_off ""
  mx_row "N1 no-op Guard Off, real issued hold (verified)" 0 "$HELDV" "INCOMPLETE|MAY DELETE" held disabled/inactive dry-run inactive
  mx_kept N1 "$s1"
  mx_apply
  mx_row "A3 approved apply, real hold (verified, paused)" 1 "${AREAL}disabled, is-active inactive\)\. Resume first" "deletion stays off|INCOMPLETE|MAY DELETE" held disabled/inactive dry-run inactive
  mx_kept A3 "$s1" "the refused apply"
  for r in fail:A3u empty:A3e; do
    mx_apply_rec ${r%%:*}
    mx_row "${r#*:} approved apply, real hold, record text read: ${r%%:*}" 1 "${AREALU}disabled, is-active inactive\)\. Resume first" "deletion stays off|INCOMPLETE|MAY DELETE" held disabled/inactive dry-run inactive
    mx_kept ${r#*:} "$s1" "the refused apply"
  done
  # C4: an unrecognised value under a real hold (a hand edit): never called non-deleting; pause does not overwrite it, resume refuses
  hsh "sed -i 's/^BEACHHERO_MEDIA_EXPIRY=.*/BEACHHERO_MEDIA_EXPIRY=yes/' /etc/beachhero/media-sweep.env"
  s1=$(mx_rec); mx_off ""
  mx_row "C4 no-op Guard Off, invalid mode under the hold" 1 "^${INC}'yes', not dry-run, off or unset \(NOT verified non-deleting\)\)\. $DIS" "$FALSE" held disabled/inactive yes inactive
  mx_kept C4 "$s1"
  expect_refused "matrix: C4: resume refuses an unverified mode (the hold stays)" "REFUSED: the mode is NOT verified non-deleting \('yes', not dry-run, off or unset" rb media-expiry-mode.sh resume
  mx_apply
  mx_row "A5 approved apply, incomplete hold (invalid mode)" 1 "${AINC}'yes', not dry-run, off or unset \(NOT verified non-deleting\), read under the expiry lock; $MXT is-enabled disabled, is-active inactive: disabled and inactive, but a manual start may DELETE\)\. This command changed nothing\. $ASTEP" "deletion stays off|REFUSED: the expiry hold is in place|already selected" held disabled/inactive yes inactive
  mx_kept A5 "$s1" "the refused apply"
  mx_pause 5
  mx_row "C4 pause, invalid mode" 1 "expiry hold: FAILED: deleting runs are NOT verified blocked \(/etc/beachhero/media-sweep.env mode reads 'yes'\)\. This is NOT a durable hold: the hold record" "$FALSE" held disabled/inactive yes inactive
  expect_ok "matrix: C4: dry-run" "BEACHHERO_MEDIA_EXPIRY=dry-run" rb media-expiry-mode.sh dry-run
  mx_off ""; mx_row "C4 no-op Guard Off after dry-run" 0 "$HELDV" "INCOMPLETE" held disabled/inactive dry-run inactive
  # C5: an unsafe mode file (group-writable): unknown, never non-deleting; dry-run (setmode) makes it root 0600 again
  hsh 'chmod 0620 /etc/beachhero/media-sweep.env'
  s1=$(mx_rec); mx_off ""
  mx_row "C5 no-op Guard Off, unsafe mode file" 1 "^${INC}unverifiable: /etc/beachhero/media-sweep.env is not a regular root file closed to group and others \(NOT verified non-deleting\)\)\. $DIS" "$FALSE" held disabled/inactive dry-run inactive
  mx_kept C5 "$s1"
  expect_ok "matrix: C5: status names the mode as unverified, never as dry-run" "^mode: unverifiable: /etc/beachhero/media-sweep.env is not a regular root file" rb media-expiry-mode.sh status
  expect_ok "matrix: C5: dry-run" "BEACHHERO_MEDIA_EXPIRY=dry-run  \(600 root:root\)" rb media-expiry-mode.sh dry-run
  mx_off ""; mx_row "C5 no-op Guard Off after dry-run" 0 "$HELDV" "INCOMPLETE" held disabled/inactive dry-run inactive
  mx_resume C5
  # N2: a real hold whose timer disable failed (mode verified): non-deleting is true, the timer is NOT verified paused
  setapply; fault disable $MXT; mx_pause 5
  mx_row "N2 pause: timer disable fails, mode verified" 1 "expiry hold: WARNING: $MXT could NOT be verified disabled and stopped \(is-enabled: enabled, is-active: active\): a reboot or a later start may run it, but only as a dry run \(nondeleting\) while the hold holds \(mode dry-run, verified just now\)" "INCOMPLETE|MAY DELETE|paused:" held enabled/active dry-run inactive
  mx_off ""
  mx_row "N2 no-op Guard Off, real hold, timer on" 0 "^expiry hold in place \(record $EXPHELD, mode dry-run \(verified non-deleting\)\): every future run is non-deleting, but $MXT is NOT verified paused \(is-enabled: enabled, is-active: active\)" "INCOMPLETE|MAY DELETE|is held" held enabled/active dry-run inactive
  s1=$(mx_rec); mx_apply
  mx_row "A4 approved apply, real hold, timer on" 1 "${AREAL}enabled, is-active active\)\. Resume first" "deletion stays off|INCOMPLETE|MAY DELETE" held enabled/active dry-run inactive
  mx_kept A4 "$s1" "the refused apply"
  mx_repause N2; mx_resume N2
  # N3: the supported mode off under a hold whose timer disable fails: non-deleting is true, but it is no dry run (no inventory)
  mx_setmode off; fault disable $MXT; mx_pause 5
  mx_row "N3 pause in mode off: timer disable fails" 1 "expiry hold: WARNING: $MXT could NOT be verified disabled and stopped \(is-enabled: enabled, is-active: active\): a reboot or a later start may run it, but only as an overdue check \(mode off: no deletion and no dry-run inventory\) while the hold holds \(mode off, verified just now\)" "only as a dry run|dry-run inventory still runs|start dry-run inventories|MAY DELETE" held enabled/active off inactive
  grep -q "mode off runs only an overdue check, no dry-run inventory" <<<"$MX_OUT" && grep -q "it may still start non-deleting runs (mode off (verified non-deleting))" <<<"$MX_OUT" \
    && ok "matrix: N3 ... the durable and FAIL lines say off runs no inventory (no dry-run promise)" || bad "matrix: N3 durable/FAIL lines: $(tr '\n' ' ' <<<"$MX_OUT" | cut -c1-600)"
  mx_pause 5
  mx_row "N3: pause again (mode off)" 0 "$MXT paused: disabled and inactive" "INCOMPLETE|SUPERSEDED" held disabled/inactive off inactive
  expect_ok "matrix: N3: resume (explicit, mode off kept)" "resumed \(enabled/active, mode off\); the hold record is removed" rb media-expiry-mode.sh resume
  # W1/W2: BH_EXPIRY_WAIT is decimal (08 = 8 s) and checked before anything changes
  setapply; fault is-active $MXS always; mx_pause 08
  mx_row "W1 BH_EXPIRY_WAIT=08, service state unknown (${MX_SECS}s)" 3 "INCOMPLETE: .*but the state of $MXS is unknown \(systemd gave no verifiable answer within 8s\)" "paused:|SUPERSEDED|value too great|FAIL" held disabled/inactive dry-run -
  check "matrix: W1 timing: BH_EXPIRY_WAIT=08 took ${MX_SECS}s (8 s budget for the retries + 3 s for the docker exec and the lock work)" test "$MX_SECS" -le 11
  nofault is-active $MXS; mx_repause W1; mx_resume W1
  setapply; mx_pause abc
  mx_row "W2 BH_EXPIRY_WAIT=abc: default wait, said first" 0 "$PAUSED" "INCOMPLETE|SUPERSEDED|FAIL" held disabled/inactive dry-run inactive
  [[ "$(head -1 <<<"$MX_OUT")" == "note: BH_EXPIRY_WAIT is not a whole number of seconds (0 to 99999): waiting the default 300 s" ]] \
    && ok "matrix: W2 ... the note is the first line, before any state change" || bad "matrix: W2 first line: $(head -1 <<<"$MX_OUT")"
  mx_resume W2
  # G5: a normal reopening where, right after the give-back, a hand edit selects apply and a pause runs whose mode write AND timer disable fail
  hsh 'mkdir -p /opt/mx-bin5; cat >/opt/mx-bin5/rm; chmod 755 /opt/mx-bin5/rm' <<'SHIM'
#!/bin/sh
/bin/rm "$@" || exit
if [ "$*" = "-f /var/lib/beachhero-recovery/reopen-pending" ]; then
  printf 'BEACHHERO_MEDIA_EXPIRY=apply\n' >>/etc/beachhero/media-sweep.env
  touch /var/lib/fakesd/fail-mode-write; echo once >/var/lib/fakesd/fail-disable-beachhero-media-expiry.timer
  rc=0; /root/runbook/media-expiry-mode.sh pause >/var/log/mx-pause-at-reopen.log 2>&1 || rc=$?; echo "pause exit=$rc" >>/var/log/mx-pause-at-reopen.log
  /bin/rm -f /var/lib/fakesd/fail-mode-write
fi
SHIM
  mx_cycle G5; mx_off "PATH=/opt/mx-bin5:\$PATH"
  mx_row "G5 off after a restore, concurrent pause leaves an incomplete hold" 1 "$RES3\. Start the app: systemctl start beachhero\. But the ${INC}${APPLY} $ENA" "$FALSE" held enabled/active apply inactive
  grep -qE "^$NEXTI" <<<"$MX_OUT" && hsh 'grep -qx "pause exit=1" /var/log/mx-pause-at-reopen.log && grep -q "INCOMPLETE hold" /var/log/mx-pause-at-reopen.log' \
    && ok "matrix: G5 ... the concurrent pause failed (exit 1, INCOMPLETE hold) and off names the next step" || bad "matrix: G5 NEXT or pause log: $(hsh 'cat /var/log/mx-pause-at-reopen.log' | tr '\n' ' ' | cut -c1-400)"
  expect_ok "matrix: G5: dry-run" "BEACHHERO_MEDIA_EXPIRY=dry-run" rb media-expiry-mode.sh dry-run
  mx_repause G5; mx_resume G5
  hsh 'rm -rf /opt/mx-bin5'
  # G6/G7: the supported mode off survives a proved reopening; Guard Off reports it and never promises a dry run (no inventory in mode off)
  local OFFNEXT="in mode off: an overdue check only, NOT a dry-run inventory \(no deletion\)\. For the inventory that apply needs: media-expiry-mode.sh dry-run first, review the next run's journal, then media-expiry-mode.sh apply if wanted"
  mx_setmode off; expect_ok "matrix: G6: restore-guard.sh on (mode off)" "restore guard ON: app stopped.*mode off" rb restore-guard.sh on
  expect_ok "matrix: G6: capture" "CAPTURED: session [0-9a-f]{32}" rb restore-guard.sh capture
  expect_ok "matrix: G6: pause during the restore (mode off)" "$MXT paused: disabled and inactive" rb media-expiry-mode.sh pause; mx_off ""
  mx_row "G6 off, mode off, hold placed before off" 0 "$RES2 $MXT stays PAUSED by the expiry hold \($EXPHELD: held by the operator.*\): disabled/inactive, mode off" "is a DRY RUN|NOT verified" held disabled/inactive off inactive
  grep -qE "^NEXT: expiry stays paused until 'media-expiry-mode.sh resume' \(an explicit decision\); its first run after that is $OFFNEXT" <<<"$MX_OUT" && ok "matrix: G6 ... NEXT names mode off and the dry-run step, no dry-run promise" || bad "matrix: G6 NEXT line: $(grep NEXT <<<"$MX_OUT")"
  expect_ok "matrix: G6: resume (explicit, mode off kept)" "resumed \(enabled/active, mode off\)" rb media-expiry-mode.sh resume
  expect_ok "matrix: G7: restore-guard.sh on (mode off)" "restore guard ON: app stopped.*mode off" rb restore-guard.sh on
  expect_ok "matrix: G7: capture" "CAPTURED: session [0-9a-f]{32}" rb restore-guard.sh capture
  mx_off ""
  mx_row "G7 off, mode off, no hold" 0 "$RES3 \(beachhero-media-expiry in mode off; $MXT enabled/active\)" "is a DRY RUN|PAUSED|NOT verified" none enabled/active off inactive
  grep -qE "^NEXT: the next expiry run \(timer, or systemctl start $MXS\) is $OFFNEXT" <<<"$MX_OUT" && ok "matrix: G7 ... NEXT names mode off and the dry-run step, no dry-run promise (Security's off-mode case)" || bad "matrix: G7 NEXT line: $(grep NEXT <<<"$MX_OUT")"
  expect_ok "matrix: G7: back to dry-run" "BEACHHERO_MEDIA_EXPIRY=dry-run" rb media-expiry-mode.sh dry-run
  hsh 'rm -rf /opt/mx-bin'
  docker rm -f "$C" >/dev/null
  legacy_matrix
}
legacy_matrix() {
  echo "== matrix legacy host: pre-HERO-16 install (no restore proof): pause and Guard Off name hold, effective mode and timer; resume unavailable"
  mkhost MATRIXL
  rb 50-backup.sh >/dev/null
  old_release
  check "matrix: L setup: legacy install, no /usr/local/sbin/beachhero-restore-proof" hsh 'test ! -e /usr/local/sbin/beachhero-restore-proof'
  MX_X0=$(mx_expired); mx_sedshim
  local INC="expiry hold record is in place \($EXPHELD\) but INCOMPLETE: deleting runs are NOT verified blocked \(/etc/beachhero/media-sweep.env mode: "
  local FALSE="every future (expiry )?run is non-deleting|only as a dry run|blocked from deleting|stays held|is held|stays PAUSED|paused:|durable: every"
  local NOTE_R="\(NOT available on this install: resume refuses until 60-deploy\.sh installs /usr/local/sbin/beachhero-restore-proof; until then the hold stays\)"
  local s1
  # L1: the combined failure on a legacy install, the guard not on
  setapply; mx_wfail; fault disable $MXT; mx_pause 5
  mx_row "L1 legacy pause: mode write AND timer disable fail" 1 "AND the mode is NOT verified non-deleting \(mode: apply \(deleting runs selected\)\): a reboot, a scheduled or a manual start may run it and it MAY DELETE" "$FALSE" held enabled/active apply inactive
  s1=$(mx_rec); mx_off ""
  mx_row "L1 legacy Guard Off, guard not on, incomplete hold" 1 "^FAIL: nothing changed \(the restore guard was not on\); the ${INC}apply \(deleting runs selected\)\)\. $MXT: is-enabled enabled, is-active active: NOT verified paused" "$FALSE" held enabled/active apply inactive
  mx_kept L1 "$s1"
  mx_apply
  mx_row "LA legacy approved apply, incomplete hold" 1 "^REFUSED: /usr/local/sbin/beachhero-restore-proof missing \(run 60-deploy.sh\)" "$FALSE|deletion stays off" held enabled/active apply inactive
  mx_kept LA "$s1" "the refused apply"
  # L2: the printed steps; the paused message says resume is NOT available here; Guard Off after a legacy on keeps it held
  mx_wok; expect_ok "matrix: L2: dry-run" "BEACHHERO_MEDIA_EXPIRY=dry-run" rb media-expiry-mode.sh dry-run
  mx_pause 5
  mx_row "L2 legacy pause completes" 0 "$MXT paused: disabled and inactive, $MXS inactive \(no run in flight\), every future run blocked from deleting .*until '/root/runbook/media-expiry-mode.sh resume' $NOTE_R" "INCOMPLETE|SUPERSEDED|FAIL" held disabled/inactive dry-run inactive
  grep -qE "Only a verified 'media-expiry-mode.sh resume' $NOTE_R clears it" <<<"$MX_OUT" && ok "matrix: L2 ... the durable line also says resume is not available here" || bad "matrix: L2 durable line"
  expect_ok "matrix: L2: legacy restore-guard.sh on" "restore guard ON" rb restore-guard.sh on
  s1=$(mx_rec); mx_off ""
  mx_row "L2 legacy Guard Off after on, real hold" 0 "^restore guard OFF: guard check passed; $MXT stays held \(expiry hold record $EXPHELD\): disabled/inactive, mode dry-run \(verified non-deleting\): media-expiry-mode.sh resume $NOTE_R" "INCOMPLETE|MAY DELETE" held disabled/inactive dry-run inactive
  mx_kept L2 "$s1"
  expect_refused "matrix: L2: resume on the legacy install refuses (unavailable, as the messages said)" "REFUSED: /usr/local/sbin/beachhero-restore-proof missing" rb media-expiry-mode.sh resume
  check "matrix: L2 ... the hold stays after the refused resume (record, disabled/inactive)" bash -c "docker exec $C test -f $EXPHELD && [ \"\$(docker exec $C systemctl is-enabled $MXT || true)\" = disabled ]"
  # L3: an unrecognised value with the legacy guard ON: off refuses, the marker stays
  hsh "sed -i 's/^BEACHHERO_MEDIA_EXPIRY=.*/BEACHHERO_MEDIA_EXPIRY=yes/' /etc/beachhero/media-sweep.env"
  expect_ok "matrix: L3: legacy restore-guard.sh on" "restore guard ON" rb restore-guard.sh on
  s1=$(mx_rec); mx_off ""
  mx_row "L3 legacy Guard Off, guard on, invalid mode under the hold" 1 "^FAIL: nothing changed \(restore guard stays ON\); the ${INC}'yes', not dry-run, off or unset \(NOT verified non-deleting\)\)\. $MXT: is-enabled disabled, is-active inactive \(disabled and inactive, but a manual start may DELETE\)" "$FALSE" held disabled/inactive yes inactive
  mx_kept L3 "$s1"
  check "matrix: L3 ... the restore marker stays (guard ON)" hsh 'test -e /var/lib/beachhero/RESTORE-IN-PROGRESS'
  expect_ok "matrix: L3: dry-run" "BEACHHERO_MEDIA_EXPIRY=dry-run" rb media-expiry-mode.sh dry-run
  # L4: a real hold whose timer was started again by hand: non-deleting (verified), NOT verified paused
  hsh "systemctl enable --now $MXT" >/dev/null
  mx_off ""
  mx_row "L4 legacy Guard Off, real hold, timer on" 0 "^restore guard OFF: guard check passed; expiry hold in place \(record $EXPHELD, mode dry-run \(verified non-deleting\), read under the expiry lock\): every future run is non-deleting, but $MXT is NOT verified paused" "INCOMPLETE|MAY DELETE|stays held" held enabled/active dry-run inactive
  docker rm -f "$C" >/dev/null
}
finish() {
  echo
  echo "runbook rehearsal${RB_SCOPE:+ (scope $RB_SCOPE)}: $PASS passed, $FAIL failed"
  if [ -n "$EVIDENCE" ]; then mkdir -p "$EVIDENCE"; echo "${RB_SCOPE:+scope $RB_SCOPE: }$PASS passed, $FAIL failed" >"$EVIDENCE/runbook-rehearsal-summary${RB_SCOPE:+-$RB_SCOPE}.txt"; fi
  [ "$FAIL" = 0 ]
}
# ==== SCOPED ROLLBACK HEALTH (RB_SCOPE=rollback-health deploy/recovery/runbook.rehearsal.sh [evidence-dir]) ====
# A paired fallback F (synthetic, this tree's proof) installed first; then: 60-deploy rollback() reports success only when healthy, and exits 2
# when the fallback does not answer; rollback.sh <name> returns to the previously current release when the target is unhealthy, and exits 2
# when neither answers; a migrate failure after the guard install leaves F serving and paired, and the same deploy rerun completes.
# BH_HEALTH_TRIES=2 only shortens the wait for the unhealthy cases (default 30 x 2 s).
expect_rc() {   # label, exit code, expected ERE, command...
  local l=$1 want=$2 e=$3 out r=0; shift 3
  out=$("$@" 2>&1) || r=$?
  if [ "$r" = "$want" ] && grep -qE -- "$e" <<<"$out"; then ok "$l: exit $r: $(grep -m1 -oE -- "$e.*" <<<"$out" | cut -c1-170)"
  else bad "$l: exit $r (want $want): $(tail -8 <<<"$out" | tr '\n' ' ' | cut -c1-700)"; fi
  LAST_OUT=$out
}
rollback_health() {
  local F=fallbackf000001 RELF RELH dep
  mkart $F
  dep() { docker exec -i -e BH_DEPLOY_APPROVED=yes-adrian-approved -e BH_MEDIA_EXPIRY_APPLY_APPROVED=yes-adrian-approved -e BH_HEALTH_TRIES=2 "$C" /root/runbook/60-deploy.sh "/root/art/$1.tar.gz" "$(cat "$W/$1.sum")" "$1"; }
  rbh() { docker exec -i -e BH_HEALTH_TRIES=2 "$C" /root/runbook/rollback.sh "$@"; }
  cur() { hsh 'readlink -f /opt/beachhero/current'; }
  paired() {   # label, release dir: current, proof == release proof, check-candidate paired, pin
    check "$1" bash -c "[ \"\$(docker exec $C readlink -f /opt/beachhero/current)\" = $2 ] && docker exec $C cmp -s /usr/local/sbin/beachhero-restore-proof $2/deploy/recovery/restore-proof.sh \
      && docker exec $C /usr/local/sbin/beachhero-restore-proof check-candidate | grep -q 'candidate paired' && docker exec $C test -e /etc/beachhero/recovery-pin"
  }
  mkhost RH; docker cp "$W/$F.tar.gz" "$C:/root/art/$F.tar.gz"
  expect_ok "rh: LIVE 50-backup.sh layout" "status: ok" on_host /root/live/50-backup.sh
  old_release
  expect_ok "rh: first install of the paired fallback F" "deployed and healthy: $F" deploy $F
  RELF=$(hsh "ls -1d /opt/beachhero/releases/$F-* | tail -1")
  paired "rh: F current and paired" "$RELF"

  echo "== rh 1: 60-deploy automatic fallback, healthy"
  fault restart beachhero.service
  expect_rc "rh 1: candidate restart fails: rollback() to F reports healthy only after the health check" 1 "rolled back to $RELF and healthy" dep $H1
  check "rh 1: ... app active on F" bash -c "docker exec $C systemctl is-active --quiet beachhero"
  paired "rh 1: ... F current and paired" "$RELF"

  echo "== rh 2: 60-deploy automatic fallback, F does not come back"
  hsh 'touch /var/lib/fakesd/fail-health'
  expect_rc "rh 2: candidate unhealthy (health 500) and F unhealthy after the fallback: ROLLBACK NOT HEALTHY, exit 2, no success line" 2 "ROLLBACK NOT HEALTHY: switched to $RELF .*treat the site as DOWN" dep $H1
  grep -q "rolled back to $RELF and healthy" <<<"$LAST_OUT" && bad "rh 2: success line printed" || ok "rh 2: ... no 'healthy' success line"
  hsh 'rm -f /var/lib/fakesd/fail-health'
  expect_ok "rh 2: REPAIR as printed: rollback.sh F by name" "rolled back and healthy" rbh "$(basename "$RELF")"
  paired "rh 2: ... F current and paired" "$RELF"

  echo "== rh 3: explicit rollback.sh to an unhealthy target returns to the previously current release"
  expect_ok "rh 3: deploy the candidate (fault cleared)" "deployed and healthy: $H1" deploy $H1
  RELH=$(cur)
  check "rh 3: named fallback F still available after the candidate deploy (prune keeps current + 2)" bash -c "docker exec $C test -d $RELF"
  hsh "echo $RELF >/var/lib/fakesd/fail-health-at"
  expect_rc "rh 3: rollback.sh F while F is broken (health 500 only on F): returns to the candidate and verifies it, exit 1" 1 "RETURNED: $RELH is current again, running and healthy" rbh "$(basename "$RELF")"
  grep -q "ROLLBACK TARGET NOT VERIFIED: $RELF" <<<"$LAST_OUT" && ok "rh 3: ... names the unhealthy target" || bad "rh 3: target not named"
  paired "rh 3: ... candidate current, app paired" "$RELH"
  check "rh 3: ... app active" bash -c "docker exec $C systemctl is-active --quiet beachhero"
  hsh 'rm -f /var/lib/fakesd/fail-health-at'

  echo "== rh 4: explicit rollback.sh, target and return both unhealthy"
  hsh 'touch /var/lib/fakesd/fail-health'
  expect_rc "rh 4: rollback.sh F with health 500 everywhere: ROLLBACK FAILED, exit 2" 2 "ROLLBACK FAILED: neither $RELF nor the previously current $RELH was verified running and serving" rbh "$(basename "$RELF")"
  check "rh 4: ... current is the previously current release (not left on the failed target)" bash -c "[ \"\$(docker exec $C readlink -f /opt/beachhero/current)\" = $RELH ]"
  hsh 'rm -f /var/lib/fakesd/fail-health'
  expect_ok "rh 4: REPAIR: rollback.sh F by name" "rolled back and healthy" rbh "$(basename "$RELF")"
  paired "rh 4: ... F current and paired (installed proof kept)" "$RELF"
  expect_refused "rh 4: rollback.sh to the pre-HERO-16 release stays refused" "does not carry the installed restore proof" rbh 4070f4f-20261101T000000

  # ---- success contract (HERO-16 correction): link, restart outcome, running release, complete bounded probe. Stand-ins: the fake app
  # process's cwd is the release it runs; /var/lib/fakesd/serve-from makes the next start run from another directory; health-cut-at and
  # health-hang-at cut or stall the response of one release (or "any"); ln and mv shims refuse a switch of current to one release.
  # the shim matches only what the command would make current (ln -sfn TARGET LINK: TARGET; mv -T SRC DST: what SRC names), never the
  # destination it replaces, so it breaks exactly the intended switch (the fault file names a release or a glob)
  hsh 'for t in ln mv; do printf "#!/bin/bash\nf=/var/lib/fakesd/fail-%s-to; a=(); for x in \"\$@\"; do case \$x in -*) ;; *) a+=(\"\$x\");; esac; done\nif [ -e \$f ] && [ \${#a[@]} -ge 1 ] && [[ \"\$(readlink -f \"\${a[0]}\" 2>/dev/null)\" == \$(cat \$f) ]]; then echo \"%s: cannot switch to \${a[0]}: Input/output error (injected fault)\" >&2; exit 1; fi\nexec /usr/bin/%s \"\$@\"\n" $t $t $t >/usr/local/bin/$t; chmod 0755 /usr/local/bin/$t; done'
  running() { check "$1" bash -c "[ \"\$(docker exec $C readlink -f /opt/beachhero/current)\" = $2 ] && p=\$(docker exec $C systemctl show -p MainPID --value beachhero) && [ \"\$(docker exec $C readlink -f /proc/\$p/cwd | sed 's|/apps/web\$||')\" = $2 ]"; }
  nosuccess() { grep -qE "rolled back (to .* )?and healthy" <<<"$LAST_OUT" && bad "$1: success line printed" || ok "$1: ... no success line"; }
  bounded() { local l=$1 t0 t; shift; t0=$(date +%s); "$@"; t=$(( $(date +%s) - t0 )); [ $t -le 90 ] && ok "$l: ... finished in ${t}s (bounded)" || bad "$l: took ${t}s"; }
  rbt() { docker exec -i -e BH_HEALTH_TRIES=2 -e BH_HEALTH_TIMEOUT=3 "$C" timeout 120 /root/runbook/rollback.sh "$@"; }
  dept() { docker exec -i -e BH_DEPLOY_APPROVED=yes-adrian-approved -e BH_MEDIA_EXPIRY_APPLY_APPROVED=yes-adrian-approved -e BH_HEALTH_TRIES=2 -e BH_HEALTH_TIMEOUT=3 "$C" timeout 300 /root/runbook/60-deploy.sh "/root/art/$1.tar.gz" "$(cat "$W/$1.sum")" "$1"; }
  expect_ok "rc 0: healthy named control: rollback.sh <candidate> (rh 4 left F current)" "rolled back and healthy \(restart ok, running $RELH, complete HTTP 200\)" rbt "$(basename "$RELH")"
  running "rc 0: ... candidate current, app process runs it" "$RELH"

  echo "== rc 1: named target whose restart fails while the previous process still answers 200 (reviewer case)"
  fault restart beachhero.service
  expect_rc "rc 1: rollback.sh F, restart of F fails: not success; return to the candidate verified, exit 1" 1 "RETURNED: $RELH is current again, running and healthy" rbt "$(basename "$RELF")"
  grep -qE "ROLLBACK TARGET NOT VERIFIED: $RELF" <<<"$LAST_OUT" && grep -qE "observed: restart failed; .*restart exit 1; app main process runs $RELH; last probe HTTP 200, curl exit 0" <<<"$LAST_OUT" \
    && ok "rc 1: ... reports the observed state (restart exit 1, still running the candidate, which answers 200)" || bad "rc 1: observed state: $(grep observed <<<"$LAST_OUT" | head -1)"
  nosuccess "rc 1"; running "rc 1: ... candidate current and running" "$RELH"

  echo "== rc 2: named target, restart exits 0 but the app runs another release"
  hsh "echo $RELH >/var/lib/fakesd/serve-from"
  expect_rc "rc 2: rollback.sh F, app restarted from the candidate's tree: not success, return verified, exit 1" 1 "RETURNED: $RELH is current again" rbt "$(basename "$RELF")"
  grep -qE "observed: another release is running; wanted $RELF; current -> $RELF; restart exit 0; app main process runs $RELH" <<<"$LAST_OUT" && ok "rc 2: ... names the release really running" || bad "rc 2: $(grep observed <<<"$LAST_OUT" | head -1)"
  nosuccess "rc 2"; running "rc 2: ... candidate current and running" "$RELH"

  echo "== rc 3: named target answers 200 with a cut response"
  hsh "echo $RELF >/var/lib/fakesd/health-cut-at"
  expect_rc "rc 3: rollback.sh F, F's response is cut (200 printed, curl exit 18): not success, return verified, exit 1" 1 "RETURNED: $RELH is current again" rbt "$(basename "$RELF")"
  grep -qE "observed: health probe failed; wanted $RELF; .*app main process runs $RELF; last probe HTTP 200, curl exit 18" <<<"$LAST_OUT" && ok "rc 3: ... reports HTTP 200 with curl exit 18 as a failure" || bad "rc 3: $(grep observed <<<"$LAST_OUT" | head -1)"
  nosuccess "rc 3"; running "rc 3: ... candidate current and running" "$RELH"; hsh 'rm -f /var/lib/fakesd/health-cut-at'

  echo "== rc 4: named target accepts and stalls"
  hsh "echo $RELF >/var/lib/fakesd/health-hang-at"
  bounded "rc 4" expect_rc "rc 4: rollback.sh F, F stalls: each probe ends at --max-time, return verified, exit 1" 1 "RETURNED: $RELH is current again" rbt "$(basename "$RELF")"
  grep -qE "observed: health probe failed; wanted $RELF; .*last probe HTTP 000, curl exit 28" <<<"$LAST_OUT" && ok "rc 4: ... reports the timeout (curl exit 28)" || bad "rc 4: $(grep observed <<<"$LAST_OUT" | head -1)"
  running "rc 4: ... candidate current and running" "$RELH"

  echo "== rc 5: return target also stalls: bounded, exit 2, lock released"
  hsh 'echo any >/var/lib/fakesd/health-hang-at'
  bounded "rc 5" expect_rc "rc 5: rollback.sh F, every release stalls: ROLLBACK FAILED, exit 2" 2 "ROLLBACK FAILED: neither $RELF nor the previously current $RELH was verified" rbt "$(basename "$RELF")"
  grep -qE "return observed: health probe failed; wanted $RELH; current -> $RELH; restart exit 0; app main process runs $RELH; last probe HTTP 000, curl exit 28" <<<"$LAST_OUT" && ok "rc 5: ... reports the observed return state" || bad "rc 5: $(grep observed <<<"$LAST_OUT" | tail -1)"
  hsh 'rm -f /var/lib/fakesd/health-hang-at'
  check "rc 5: ... maintenance lock released (flock -n succeeds)" docker exec $C flock -n /run/beachhero-maintenance.lock true

  echo "== rc 6: named target, link switch fails (ln, then mv)"
  for t in ln mv; do
    hsh "echo $RELF >/var/lib/fakesd/fail-$t-to"
    expect_rc "rc 6 $t: rollback.sh F, $t of current fails: nothing restarted on F, return verified, exit 1" 1 "RETURNED: $RELH is current again" rbt "$(basename "$RELF")"
    grep -qE "observed: link switch failed; wanted $RELF; current -> $RELH; restart exit not-run" <<<"$LAST_OUT" && ok "rc 6 $t: ... reports the failed switch and the real current link" || bad "rc 6 $t: $(grep observed <<<"$LAST_OUT" | head -1)"
    nosuccess "rc 6 $t"; hsh "rm -f /var/lib/fakesd/fail-$t-to"; running "rc 6 $t: ... candidate current and running" "$RELH"
  done

  echo "== rc 7: return switch fails after an unhealthy target: reports where current really is"
  hsh "echo $RELF >/var/lib/fakesd/fail-health-at; echo $RELH >/var/lib/fakesd/fail-mv-to"
  expect_rc "rc 7: rollback.sh F, F unhealthy and the return mv fails: ROLLBACK FAILED, exit 2" 2 "ROLLBACK FAILED: neither $RELF nor the previously current $RELH" rbt "$(basename "$RELF")"
  grep -qE "return observed: link switch failed; wanted $RELH; current -> $RELF;" <<<"$LAST_OUT" && ok "rc 7: ... says current is still $RELF (not the candidate)" || bad "rc 7: $(grep observed <<<"$LAST_OUT" | tail -1)"
  hsh 'rm -f /var/lib/fakesd/fail-health-at /var/lib/fakesd/fail-mv-to'
  expect_ok "rc 7: REPAIR: rollback.sh <candidate> by name" "rolled back and healthy \(restart ok, running $RELH, complete HTTP 200\)" rbt "$(basename "$RELH")"
  running "rc 7: ... candidate current and running" "$RELH"

  echo "== rc 8: healthy named control"
  expect_ok "rc 8: rollback.sh F healthy: verified success, exit 0" "rolled back and healthy \(restart ok, running $RELF, complete HTTP 200\)" rbt "$(basename "$RELF")"
  paired "rc 8: ... F current and paired" "$RELF"; running "rc 8: ... F running" "$RELF"
  expect_ok "rc 8: back to the candidate (healthy control)" "rolled back and healthy" rbt "$(basename "$RELH")"

  echo "== rc 9: automatic fallback: restart of the fallback fails while the old process still serves"
  hsh 'echo always >/var/lib/fakesd/fail-restart-beachhero.service'
  expect_rc "rc 9: deploy, candidate and fallback restarts fail: ROLLBACK NOT HEALTHY, exit 2" 2 "ROLLBACK NOT HEALTHY: switched to $RELH but it is not verified" dept $H2
  grep -qE "observed: restart failed; wanted $RELH; current -> $RELH; restart exit 1" <<<"$LAST_OUT" && ok "rc 9: ... reports restart exit 1" || bad "rc 9: $(grep observed <<<"$LAST_OUT" | head -1)"
  nosuccess "rc 9"; nofault restart beachhero.service
  expect_ok "rc 9: REPAIR: rollback.sh <candidate> by name" "rolled back and healthy" rbt "$(basename "$RELH")"

  echo "== rc 10: automatic fallback starts another release"
  fault restart beachhero.service; hsh "echo $RELF >/var/lib/fakesd/serve-from"
  expect_rc "rc 10: deploy, candidate restart fails, fallback starts from F's tree: exit 2" 2 "ROLLBACK NOT HEALTHY: switched to $RELH" dept $H2
  grep -qE "observed: another release is running; wanted $RELH; current -> $RELH; restart exit 0; app main process runs $RELF" <<<"$LAST_OUT" && ok "rc 10: ... names the release really running" || bad "rc 10: $(grep observed <<<"$LAST_OUT" | head -1)"
  nosuccess "rc 10"; expect_ok "rc 10: REPAIR: rollback.sh <candidate>" "rolled back and healthy" rbt "$(basename "$RELH")"

  echo "== rc 11: automatic fallback, fallback cut and stalled (bounded)"
  for m in cut hang; do
    fault restart beachhero.service; hsh "echo $RELH >/var/lib/fakesd/health-$m-at"
    bounded "rc 11 $m" expect_rc "rc 11 $m: deploy, candidate restart fails, fallback response $m: exit 2" 2 "ROLLBACK NOT HEALTHY: switched to $RELH" dept $H2
    grep -qE "observed: health probe failed; wanted $RELH; .*curl exit (18|28)" <<<"$LAST_OUT" && ok "rc 11 $m: ... curl failure reported" || bad "rc 11 $m: $(grep observed <<<"$LAST_OUT" | head -1)"
    nosuccess "rc 11 $m"; hsh "rm -f /var/lib/fakesd/health-$m-at"
    expect_ok "rc 11 $m: REPAIR: rollback.sh <candidate>" "rolled back and healthy" rbt "$(basename "$RELH")"
  done

  echo "== rc 12: automatic fallback, switch back fails"
  fault restart beachhero.service; hsh "echo $RELH >/var/lib/fakesd/fail-mv-to"
  expect_rc "rc 12: deploy, candidate restart fails, mv back fails: ROLLBACK NOT DONE, exit 2, proof untouched" 2 "ROLLBACK NOT DONE: the switch back to $RELH failed; nothing was restarted" dept $H2
  grep -qE "observed: link switch failed; wanted $RELH; current -> /opt/beachhero/releases/$H2" <<<"$LAST_OUT" && ok "rc 12: ... says current is the candidate" || bad "rc 12: $(grep observed <<<"$LAST_OUT" | head -1)"
  hsh 'rm -f /var/lib/fakesd/fail-mv-to'
  expect_ok "rc 12: REPAIR: rollback.sh <previous> by name" "rolled back and healthy" rbt "$(basename "$RELH")"
  running "rc 12: ... previous current and running" "$RELH"

  echo "== rc 13: automatic fallback healthy control"
  fault restart beachhero.service
  expect_rc "rc 13: deploy, candidate restart fails, fallback verified: exit 1" 1 "rolled back to $RELH and healthy \(restart ok, running $RELH, complete HTTP 200\)" dept $H2
  paired "rc 13: ... previous current and paired" "$RELH"; running "rc 13: ... previous running" "$RELH"

  obs() { grep -m1 "observed" <<<"$LAST_OUT" || echo "(no observed line)"; }
  echo "== rc 14: a foreign process holds the port and answers 200 (stale listener)"
  hsh 'echo 1 >/var/lib/fakesd/listener-foreign'
  expect_rc "rc 14: rollback.sh F while pid 1 holds the port: neither verified, exit 2" 2 "ROLLBACK FAILED: neither $RELF nor the previously current $RELH was verified" rbt "$(basename "$RELF")"
  grep -qE "observed: port 3000 is not held by the app; wanted $RELF; .*app main process runs $RELF; last probe HTTP none, curl exit none; port 3000 listener foreign pid 1 \(" <<<"$LAST_OUT" \
    && ok "rc 14: ... the 200 of a foreign listener is never probed or accepted; the foreign pid is named" || bad "rc 14: $(obs)"
  nosuccess "rc 14"; hsh 'rm -f /var/lib/fakesd/listener-foreign'
  expect_ok "rc 14: REPAIR: rollback.sh <candidate>" "rolled back and healthy \(restart ok, running $RELH, complete HTTP 200\)" rbt "$(basename "$RELH")"

  echo "== rc 15: the listener cannot be identified (ss shows no process, ss fails)"
  for m in ss-noperm ss-fail; do
    hsh "touch /var/lib/fakesd/$m"
    expect_rc "rc 15 $m: rollback.sh F: not verified, exit 2" 2 "ROLLBACK FAILED: neither $RELF" rbt "$(basename "$RELF")"
    grep -qE "observed: port 3000 is not held by the app; wanted $RELF; .*port 3000 listener unreadable" <<<"$LAST_OUT" && ok "rc 15 $m: ... unreadable listener is a failure" || bad "rc 15 $m: $(obs)"
    hsh "rm -f /var/lib/fakesd/$m"
    expect_ok "rc 15 $m: REPAIR: rollback.sh <candidate>" "rolled back and healthy" rbt "$(basename "$RELH")"
  done

  echo "== rc 16: healthy control, the main process serves from a child (listener is a descendant)"
  hsh 'touch /var/lib/fakesd/app-forks'
  expect_ok "rc 16: rollback.sh F with a forking app: verified" "rolled back and healthy \(restart ok, running $RELF, complete HTTP 200\)" rbt "$(basename "$RELF")"
  check "rc 16: ... the listener pid is the child, not MainPID" bash -c "[ \"\$(docker exec $C cat /var/lib/fakesd/beachhero.child)\" != \"\$(docker exec $C systemctl show -p MainPID --value beachhero)\" ]"
  expect_ok "rc 16: back to the candidate (forking app)" "rolled back and healthy \(restart ok, running $RELH" rbt "$(basename "$RELH")"
  hsh 'rm -f /var/lib/fakesd/app-forks'

  # ---- the forward switch of 60-deploy.sh under the same contract (the new release of $H2 is unknown until the deploy: faults use a glob)
  NEW="/opt/beachhero/releases/$H2-*"
  echo "== dp 1: deploy restarts but the app runs another release"
  hsh "echo $RELF >/var/lib/fakesd/serve-from"
  expect_rc "dp 1: deploy $H2, the app starts from F's tree: not deployed, fallback to the candidate verified, exit 1" 1 "rolled back to $RELH and healthy" dept $H2
  grep -qE "FAILED: app health check: /opt/beachhero/releases/$H2-[0-9T]+ is not verified running and serving \(observed: another release is running; .*app main process runs $RELF" <<<"$LAST_OUT" \
    && ok "dp 1: ... names the release really running" || bad "dp 1: $(obs)"
  grep -q "deployed and healthy" <<<"$LAST_OUT" && bad "dp 1: deploy claimed success" || ok "dp 1: ... no deploy success line"
  running "dp 1: ... candidate current and running" "$RELH"

  echo "== dp 2: deploy, the new release answers 200 with a cut response"
  hsh "echo '$NEW' >/var/lib/fakesd/health-cut-at"
  expect_rc "dp 2: deploy $H2, cut response: fallback verified, exit 1" 1 "rolled back to $RELH and healthy" dept $H2
  grep -qE "FAILED: app health check: .*observed: health probe failed; .*last probe HTTP 200, curl exit 18" <<<"$LAST_OUT" && ok "dp 2: ... 200 with curl exit 18 is a failure" || bad "dp 2: $(obs)"
  hsh 'rm -f /var/lib/fakesd/health-cut-at'; running "dp 2: ... candidate current and running" "$RELH"

  echo "== dp 3: deploy, the new release accepts and stalls"
  hsh "echo '$NEW' >/var/lib/fakesd/health-hang-at"
  bounded "dp 3" expect_rc "dp 3: deploy $H2, stalled response: each probe bounded, fallback verified, exit 1" 1 "rolled back to $RELH and healthy" dept $H2
  grep -qE "FAILED: app health check: .*last probe HTTP 000, curl exit 28" <<<"$LAST_OUT" && ok "dp 3: ... timeout reported (curl exit 28)" || bad "dp 3: $(obs)"
  hsh 'rm -f /var/lib/fakesd/health-hang-at'; running "dp 3: ... candidate current and running" "$RELH"

  echo "== dp 4: deploy, the switch of current to the new release fails"
  hsh "echo '$NEW' >/var/lib/fakesd/fail-mv-to"
  expect_rc "dp 4: deploy $H2, mv of current fails: never started, previous verified, exit 1" 1 "rolled back to $RELH and healthy" dept $H2
  grep -qE "FAILED: the switch of current to /opt/beachhero/releases/$H2-[0-9T]+ failed; .* was never started \(observed: link switch failed; .*current -> $RELH; restart exit not-run" <<<"$LAST_OUT" \
    && ok "dp 4: ... reports the failed switch and the real current link (previously a silent set -e exit)" || bad "dp 4: $(obs)"
  hsh 'rm -f /var/lib/fakesd/fail-mv-to'; running "dp 4: ... candidate current and running" "$RELH"

  echo "== dp 5: deploy, a foreign process holds the port"
  hsh 'echo 1 >/var/lib/fakesd/listener-foreign'
  expect_rc "dp 5: deploy $H2 while pid 1 holds the port: not deployed; the fallback is not verified either, exit 2" 2 "ROLLBACK NOT HEALTHY: switched to $RELH" dept $H2
  grep -qE "FAILED: app health check: .*port 3000 listener foreign pid 1" <<<"$LAST_OUT" && ok "dp 5: ... foreign listener named" || bad "dp 5: $(obs)"
  grep -q "deployed and healthy" <<<"$LAST_OUT" && bad "dp 5: deploy claimed success" || ok "dp 5: ... no deploy success line"
  hsh 'rm -f /var/lib/fakesd/listener-foreign'
  expect_ok "dp 5: REPAIR: rollback.sh <candidate>" "rolled back and healthy" rbt "$(basename "$RELH")"

  echo "== dp 6: deploy, the keyless 403 check is cut"
  hsh "echo '$NEW' >/var/lib/fakesd/nokey-cut-at"
  expect_rc "dp 6: deploy $H2, the 403 without the key is cut: rolled back, exit 1" 1 "rolled back to $RELH and healthy" dept $H2
  grep -qE "FAILED: app answered 403 \(curl exit 18\) without the ingress key \(expected a complete 403\)" <<<"$LAST_OUT" && ok "dp 6: ... an incomplete 403 is a failure" || bad "dp 6: $(grep -m1 'without the ingress key' <<<"$LAST_OUT")"
  hsh 'rm -f /var/lib/fakesd/nokey-cut-at'

  echo "== dp 7: healthy deploy control (forking app)"
  hsh "touch $RELF $RELH /var/lib/fakesd/app-forks"   # keep F and the candidate the two newest others, so the prune of a good deploy keeps them
  expect_ok "dp 7: deploy $H2 healthy: verified" "deployed and healthy: $H2" dept $H2
  grep -qE "app verified: restart ok, running /opt/beachhero/releases/$H2-[0-9T]+, port 3000 held by it, complete HTTP 200" <<<"$LAST_OUT" && ok "dp 7: ... the deploy names the verified release" || bad "dp 7: $(grep -m1 'app verified' <<<"$LAST_OUT")"
  running "dp 7: ... new release current and running" "$(cur)"; hsh 'rm -f /var/lib/fakesd/app-forks'
  check "dp 7: ... F and the candidate survive the prune" docker exec $C test -d "$RELF" -a -d "$RELH"

  # rh 5 starts from F serving (the cases above end on another release)
  expect_ok "rh 5 setup: rollback.sh F by name" "rolled back and healthy \(restart ok, running $RELF, complete HTTP 200\)" rbt "$(basename "$RELF")"

  echo "== rh 5: migrate failure after the guard install while F serves"
  hsh 'cp /root/runbook/migrate.sh /root/migrate.ok; printf "#!/usr/bin/env bash\n. \"\$(dirname \"\$0\")/lib.sh\"; need_root; maint_lock\necho \"migrate \$1 (lab fault: failing)\" >>/var/log/rehearsal-seq.log\necho \"migration 20261212110000 failed (lab fault)\" >&2; exit 1\n" >/root/runbook/migrate.sh; chmod 0755 /root/runbook/migrate.sh'
  expect_refused "rh 5: deploy the candidate with a failing migrate" "FAILED: migrate \(nothing switched\)" deploy $H2
  paired "rh 5: ... F still current, and paired with the candidate's installed proof (same proof)" "$RELF"
  check "rh 5: ... app active, gate open" bash -c "docker exec $C systemctl is-active --quiet beachhero && docker exec $C /usr/local/sbin/beachhero-restore-proof gate-check"
  hsh 'cp /root/migrate.ok /root/runbook/migrate.sh'
  expect_ok "rh 5: supported recovery: rerun the same deploy" "deployed and healthy: $H2" deploy $H2
  paired "rh 5: ... candidate current and paired" "$(cur)"
  docker rm -f "$C" >/dev/null
}
# ==== SCOPED FIRST INSTALL (RB_SCOPE=first-install deploy/recovery/runbook.rehearsal.sh [evidence-dir]) ====
# The live host as Launch confirmed it: the pre-HERO-16 app serving, every migration of its code applied (the ledger model of the migrate
# stub is seeded with the fallback's db/migrations), no recovery pin, no restore proof. Each case runs on a fresh disposable host and ends with
# a verified return to the live code: F2, the live base with this candidate's deploy/recovery (same restore-proof bytes), deployed with this
# 60-deploy.sh. F2 is synthetic by default (this tree's migrations minus the candidate's own, this tree's proof); FI_F2_ART=<artifact .tar.gz>
# FI_F2_SHA=<sha> rehearses the real F2 artifact instead (its MANIFEST must name the sha; its proof must be this tree's, its migrations a
# subset of this tree's). Cases: (a) refusal before the pin; (b) interrupted after the pin, before the proof (expiry stop fails); (d) migrate
# fails part way after the proof and hooks are installed (candidate migration 2 of 3); (e) the candidate is unhealthy after the switch
# (automatic fallback to the old unpaired release); (f) F-first order. The gate-closed HOLD after the hooks (c) is the abort host of the full run.
first_install() {
  local FI_NEW="20261212100000_profile_activity.sql 20261212110000_profile_pins.sql 20261212120000_profile_release_fixes.sql"
  local CAND=hero16cccccccc3 F2=${FI_F2_SHA:-fallbackf2000002} OLDREL=/opt/beachhero/releases/4070f4f-20261101T000000 PIN0 m
  for m in $FI_NEW; do [ -f "$ROOT/db/migrations/$m" ] || { bad "fi: this tree lacks the candidate migration $m"; return 0; }; done
  # candidate: this tree's real migration file names; F2 (synthetic): the same set minus the candidate's own
  mkart $CAND; rm -f "$W/art-$CAND/db/migrations/"*; cp "$ROOT"/db/migrations/*.sql "$W/art-$CAND/db/migrations/"
  tar -czf "$W/$CAND.tar.gz" -C "$W/art-$CAND" .; sha256sum "$W/$CAND.tar.gz" | cut -d' ' -f1 >"$W/$CAND.sum"
  if [ -n "${FI_F2_ART:-}" ]; then
    [ -n "${FI_F2_SHA:-}" ] || { bad "fi: FI_F2_ART needs FI_F2_SHA"; return 0; }
    cp "$FI_F2_ART" "$W/$F2.tar.gz"; sha256sum "$W/$F2.tar.gz" | cut -d' ' -f1 >"$W/$F2.sum"
    mkdir -p "$W/art-$F2"; tar -xzf "$W/$F2.tar.gz" -C "$W/art-$F2" ./MANIFEST ./deploy/recovery/restore-proof.sh ./db/migrations 2>/dev/null \
      || tar -xzf "$W/$F2.tar.gz" -C "$W/art-$F2" MANIFEST deploy/recovery/restore-proof.sh db/migrations
    echo "fi: REAL F2 artifact $FI_F2_ART ($(cat "$W/$F2.sum"))"
  else
    mkart $F2; rm -f "$W/art-$F2/db/migrations/"*; cp "$ROOT"/db/migrations/*.sql "$W/art-$F2/db/migrations/"
    for m in $FI_NEW; do rm -f "$W/art-$F2/db/migrations/$m"; done
    tar -czf "$W/$F2.tar.gz" -C "$W/art-$F2" .; sha256sum "$W/$F2.tar.gz" | cut -d' ' -f1 >"$W/$F2.sum"
  fi
  check "fi: F2 MANIFEST names $F2" grep -q "$F2" "$W/art-$F2/MANIFEST"
  check "fi: F2 carries this tree's restore-proof.sh byte for byte (the pair holds across F2 and the candidate)" cmp -s "$W/art-$F2/deploy/recovery/restore-proof.sh" "$PROOF"
  check "fi: F2's migrations are this tree's minus exactly the candidate's three ($(ls "$W/art-$F2/db/migrations" | wc -l) files)" bash -c "
    diff <(ls '$W/art-$F2/db/migrations') <(ls '$ROOT/db/migrations' | grep -vxF -e ${FI_NEW// / -e }) >/dev/null \
    && for f in \$(ls '$W/art-$F2/db/migrations'); do cmp -s '$W/art-$F2/db/migrations/'\$f '$ROOT/db/migrations/'\$f || exit 1; done"

  fdep() { docker exec -i -e BH_DEPLOY_APPROVED=yes-adrian-approved -e BH_MEDIA_EXPIRY_APPLY_APPROVED=yes-adrian-approved -e BH_HEALTH_TRIES=2 -e BH_HEALTH_TIMEOUT=3 "$C" timeout 300 /root/runbook/60-deploy.sh "/root/art/$1.tar.gz" "$(cat "$W/$1.sum")" "$1"; }
  fcur() { hsh 'readlink -f /opt/beachhero/current'; }
  pinsha() { hsh 'sha256sum </etc/beachhero/recovery-pin 2>/dev/null' || true; }
  ledger() { hsh 'cat /var/lib/fakesd/ledger 2>/dev/null | tr "\n" " "' || true; }
  napplied() { hsh 'wc -l </var/lib/fakesd/ledger'; }
  fi_host() {   # name: a fresh host as live today, ledger = F2's migrations
    mkhost "$1"; docker cp "$W/$CAND.tar.gz" "$C:/root/art/$CAND.tar.gz"; docker cp "$W/$F2.tar.gz" "$C:/root/art/$F2.tar.gz"
    expect_ok "fi $1: LIVE 50-backup.sh layout" "status: ok" on_host /root/live/50-backup.sh
    old_release
    ls "$W/art-$F2/db/migrations" | docker exec -i "$C" sh -c 'cat >/var/lib/fakesd/ledger'
    check "fi $1: live as Launch confirmed: old release serving, $(napplied) migrations applied, no pin, no proof" bash -c "
      [ \"\$(docker exec $C readlink -f /opt/beachhero/current)\" = $OLDREL ] && docker exec $C systemctl is-active --quiet beachhero \
      && ! docker exec $C test -e /etc/beachhero/recovery-pin && ! docker exec $C test -e /usr/local/sbin/beachhero-restore-proof"
    L0=$(napplied)
  }
  paired_on() {   # label, release dir
    check "$1" bash -c "[ \"\$(docker exec $C readlink -f /opt/beachhero/current)\" = $2 ] && docker exec $C cmp -s /usr/local/sbin/beachhero-restore-proof $2/deploy/recovery/restore-proof.sh \
      && docker exec $C /usr/local/sbin/beachhero-restore-proof check-candidate | grep -q 'candidate paired' && docker exec $C systemctl is-active --quiet beachhero \
      && p=\$(docker exec $C systemctl show -p MainPID --value beachhero) && [ \"\$(docker exec $C readlink -f /proc/\$p/cwd | sed 's|/apps/web\$||')\" = $2 ]"
  }
  unpaired_refusals() {   # label prefix: the old release serves with the candidate's proof installed: every recovery entry point refuses, nothing stopped
    expect_refused "$1: check-candidate refuses (the release in place does not carry the installed proof)" "not paired with the release in place" on_host /usr/local/sbin/beachhero-restore-proof check-candidate
    expect_refused "$1: rollback.sh to the old release refuses" "does not carry the installed restore proof" rb rollback.sh 4070f4f-20261101T000000
    expect_refused "$1: restore-guard.sh on refuses before stopping anything" "restore guard NOT turned on" rb restore-guard.sh on
    check "$1: ... no marker, app still active" bash -c "! docker exec $C test -e /var/lib/beachhero/RESTORE-IN-PROGRESS && docker exec $C systemctl is-active --quiet beachhero"
  }
  to_f2() {   # label: the supported return to the live code (F2), then the candidate deploy completes
    local t=$1 l1
    seqmark "$t F2"
    expect_ok "$t: RETURN to the live base: deploy F2" "deployed and healthy: $F2" fdep $F2
    RELF2=$(hsh "ls -1d /opt/beachhero/releases/$F2-* | tail -1")
    paired_on "$t: ... F2 current, running, paired with the installed proof" "$RELF2"
    l1=$(hsh "awk 'f && /^migrate-apply /{n++} f && /^migrate \\//{m++} index(\$0, \"--- $t F2\"){f=1} END{print n+0, m+0}' /var/log/rehearsal-seq.log")
    [ "$l1" = "0 1" ] && ok "$t: ... F2's migrate ran once and applied nothing (every F2 migration was already applied)" || bad "$t: F2 applied $l1 migrations"
    [ "$(pinsha)" = "$PIN0" ] && ok "$t: ... pin byte-identical" || bad "$t: pin changed"
  }

  echo "== fi a: refusal before the pin"
  fi_host FIA
  hsh 'touch /var/lib/fakesd/pgbr-down'
  expect_refused "fi a: the first-install pin cannot read the repository" "could not pin the database \(nothing stopped or switched\)" fdep $CAND
  hsh 'rm -f /var/lib/fakesd/pgbr-down'
  check "fi a: ... no pin, no proof, old release serving, ledger unchanged" bash -c "! docker exec $C test -e /etc/beachhero/recovery-pin && ! docker exec $C test -e /usr/local/sbin/beachhero-restore-proof \
    && [ \"\$(docker exec $C readlink -f /opt/beachhero/current)\" = $OLDREL ] && docker exec $C systemctl is-active --quiet beachhero && [ \"\$(docker exec $C sh -c 'wc -l </var/lib/fakesd/ledger')\" = $L0 ]"
  docker rm -f "$C" >/dev/null

  echo "== fi b: interrupted after the pin, before the proof (the expiry timer stop fails)"
  fi_host FIB
  fault stop beachhero-media-expiry.timer
  expect_refused "fi b: first install, expiry stop fails after the pin" "SAFE ABORT, nothing installed or switched" fdep $CAND
  grep -q "PINNED: system" <<<"$LAST_OUT" && ok "fi b: ... the pin was written first" || bad "fi b: no pin line"
  PIN0=$(pinsha)
  local INT="recovery-pin exists but /usr/local/sbin/beachhero-restore-proof is missing"
  expect_refused "fi b: rollback.sh refuses (interrupted first install)" "$INT" rb rollback.sh 4070f4f-20261101T000000
  expect_refused "fi b: restore-guard.sh on refuses" "$INT" rb restore-guard.sh on
  expect_refused "fi b: migrate.sh refuses" "$INT" rb migrate.sh "$OLDREL"
  expect_refused "fi b: media-expiry-mode.sh apply refuses" "$INT" approved rb media-expiry-mode.sh apply
  check "fi b: ... old release serving, nothing migrated, pin unchanged" bash -c "[ \"\$(docker exec $C readlink -f /opt/beachhero/current)\" = $OLDREL ] && docker exec $C systemctl is-active --quiet beachhero && [ \"\$(docker exec $C sh -c 'wc -l </var/lib/fakesd/ledger')\" = $L0 ] && [ \"\$(docker exec $C sh -c 'sha256sum </etc/beachhero/recovery-pin')\" = '$PIN0' ]"
  to_f2 "fi b"
  grep -q "resuming an interrupted first install" <<<"$LAST_OUT" && grep -q "existing pin validated by the release preflight (unchanged)" <<<"$LAST_OUT" && ok "fi b: ... F2 resumed the interrupted first install with the existing pin" || bad "fi b: no resume line"
  expect_ok "fi b: then the candidate deploy completes" "deployed and healthy: $CAND" fdep $CAND
  paired_on "fi b: ... candidate current, running, paired" "$(fcur)"
  [ "$(napplied)" = $((L0 + 3)) ] && [ "$(pinsha)" = "$PIN0" ] && ok "fi b: ... the candidate's 3 migrations applied once, pin byte-identical" || bad "fi b: ledger $(napplied) pin $(pinsha)"
  docker rm -f "$C" >/dev/null

  echo "== fi d: migrate fails part way after the proof and hooks are installed (candidate migration 2 of 3)"
  fi_host FID
  hsh 'echo 20261212110000_profile_pins.sql >/var/lib/fakesd/migrate-fail-at'
  expect_refused "fi d: first install, migration 20261212110000 fails" "FAILED: migrate \(nothing switched\)" fdep $CAND
  PIN0=$(pinsha); RELC=$(hsh "ls -1d /opt/beachhero/releases/$CAND-* | tail -1")
  grep -q "WARNING: $OLDREL does not carry the installed restore proof" <<<"$LAST_OUT" && grep -q "deploy the paired fallback" <<<"$LAST_OUT" && ok "fi d: ... the failure names the broken pair and both supported returns" || bad "fi d: no pair warning: $(tail -6 <<<"$LAST_OUT" | tr '\n' ' ' | cut -c1-600)"
  hsh 'grep -qx 20261212100000_profile_activity.sql /var/lib/fakesd/ledger && ! grep -q 20261212110000 /var/lib/fakesd/ledger && ! grep -q 20261212120000 /var/lib/fakesd/ledger' \
    && ok "fi d: ... partial migration: 20261212100000 applied, 20261212110000 rolled back with its transaction, 20261212120000 not run" || bad "fi d: ledger $(ledger)"
  check "fi d: ... old release current and serving, the candidate's proof and hooks installed, pin present" bash -c "[ \"\$(docker exec $C readlink -f /opt/beachhero/current)\" = $OLDREL ] && docker exec $C systemctl is-active --quiet beachhero \
    && docker exec $C cmp -s /usr/local/sbin/beachhero-restore-proof $RELC/deploy/recovery/restore-proof.sh && docker exec $C test -e /etc/beachhero/recovery-pin"
  unpaired_refusals "fi d"
  hsh 'rm -f /var/lib/fakesd/migrate-fail-at'
  to_f2 "fi d"
  hsh 'grep -qx 20261212100000_profile_activity.sql /var/lib/fakesd/ledger' && ok "fi d: ... the applied candidate migration stays recorded (the live code runs on an additive schema ahead of it)" || bad "fi d: ledger lost 20261212100000"
  expect_ok "fi d: then the candidate deploy completes the remaining migrations" "deployed and healthy: $CAND" fdep $CAND
  paired_on "fi d: ... candidate current, running, paired" "$(fcur)"
  [ "$(napplied)" = $((L0 + 3)) ] && [ "$(pinsha)" = "$PIN0" ] && ok "fi d: ... all 3 candidate migrations applied exactly once, pin byte-identical" || bad "fi d: ledger $(napplied) pin"
  docker rm -f "$C" >/dev/null

  echo "== fi e: the candidate is unhealthy after the switch (automatic fallback to the old unpaired release)"
  fi_host FIE
  hsh "echo '/opt/beachhero/releases/$CAND-*' >/var/lib/fakesd/fail-health-at"
  expect_rc "fi e: first install, the candidate answers 500: fallback to the old release verified, exit 1" 1 "rolled back to $OLDREL and healthy \(restart ok, running $OLDREL, complete HTTP 200\)" fdep $CAND
  PIN0=$(pinsha); RELC=$(hsh "ls -1d /opt/beachhero/releases/$CAND-* | tail -1")
  grep -q "WARNING: $OLDREL predates HERO-16 (no restore proof)" <<<"$LAST_OUT" && ok "fi e: ... warns that the old release is unpaired and names the repair" || bad "fi e: no unpaired warning"
  [ "$(napplied)" = $((L0 + 3)) ] && ok "fi e: ... the candidate's migrations were applied before the switch" || bad "fi e: ledger $(napplied)"
  unpaired_refusals "fi e"
  hsh 'rm -f /var/lib/fakesd/fail-health-at'
  to_f2 "fi e"
  expect_ok "fi e: from F2, rollback.sh to the candidate release (it carries the same proof)" "rolled back and healthy \(restart ok, running $RELC, complete HTTP 200\)" rb rollback.sh "$(basename "$RELC")"
  expect_ok "fi e: and back to F2 by name" "rolled back and healthy \(restart ok, running $RELF2, complete HTTP 200\)" rb rollback.sh "$(basename "$RELF2")"
  [ "$(pinsha)" = "$PIN0" ] && ok "fi e: ... pin byte-identical" || bad "fi e: pin changed"
  docker rm -f "$C" >/dev/null

  echo "== fi f: F-first order (proposal): F2 takes the first pin with no app change, then the candidate falls back onto a paired release"
  fi_host FIF
  seqmark "fi f F2"
  expect_ok "fi f: first install with F2" "deployed and healthy: $F2" fdep $F2
  RELF2=$(hsh "ls -1d /opt/beachhero/releases/$F2-* | tail -1"); PIN0=$(pinsha)
  grep -q "PINNED: system" <<<"$LAST_OUT" && [ "$(napplied)" = "$L0" ] && ok "fi f: ... F2 pinned, applied no migration" || bad "fi f: pin/ledger $(napplied)"
  paired_on "fi f: ... F2 current, running, paired" "$RELF2"
  hsh "echo '/opt/beachhero/releases/$CAND-*' >/var/lib/fakesd/fail-health-at"
  expect_rc "fi f: the candidate answers 500: fallback to F2 verified, exit 1" 1 "rolled back to $RELF2 and healthy" fdep $CAND
  grep -q "predates HERO-16" <<<"$LAST_OUT" && bad "fi f: unpaired warning on F2" || ok "fi f: ... no unpaired warning: the fallback is paired"
  paired_on "fi f: ... F2 current, running, paired after the fallback" "$RELF2"
  hsh 'rm -f /var/lib/fakesd/fail-health-at'
  expect_ok "fi f: the candidate deploy completes" "deployed and healthy: $CAND" fdep $CAND
  paired_on "fi f: ... candidate current, running, paired" "$(fcur)"
  expect_ok "fi f: rollback.sh F2 by name" "rolled back and healthy \(restart ok, running $RELF2, complete HTTP 200\)" rb rollback.sh "$(basename "$RELF2")"
  [ "$(pinsha)" = "$PIN0" ] && [ "$(napplied)" = $((L0 + 3)) ] && ok "fi f: ... pin byte-identical, candidate migrations applied once" || bad "fi f: pin or ledger"
  docker rm -f "$C" >/dev/null
}
case "${RB_SCOPE:-}" in
  "") ;;
  pause-matrix) pause_matrix; finish; exit $?;;
  rollback-health) rollback_health; finish; exit $?;;
  first-install) first_install; finish; exit $?;;
  *) echo "unknown RB_SCOPE '$RB_SCOPE' (only: pause-matrix, rollback-health, first-install)" >&2; exit 2;;
esac

echo "== fresh host: candidate 50-backup.sh first install, first deploy, first expiry activation"
mkhost FRESH
expect_ok "fresh: candidate 50-backup.sh (no /etc/pgbackrest yet)" "pgBackRest configuration: root:postgres 0640 \(root-managed\)" rb 50-backup.sh
check "fresh: /etc/pgbackrest root:root 0755, configuration root:postgres 0640, cipher.pass root:root 0600, no conf.d" bash -c "[ \"\$(docker exec $C stat -c '%U:%G %a' /etc/pgbackrest /etc/pgbackrest/pgbackrest.conf /etc/pgbackrest/cipher.pass | tr '\n' ' ')\" = 'root:root 755 root:postgres 640 root:root 600 ' ] && ! docker exec $C test -e /etc/pgbackrest/conf.d"
check "fresh: postgres archives through the root-managed configuration (archive-push as postgres, pgbackrest check passed)" bash -c "[ \"\$(docker exec $C sh -c 'ls /var/backups/beachhero/pgbackrest/archive/main | grep -cE \"^[0-9A-F]{24}\$\"')\" -ge 1 ] && docker exec $C grep -q 'pgbackrest(postgres) .*archive-push' /var/log/rehearsal-seq.log"
expect_ok "fresh: deploy dry run names the new order" "adopt the pgBackRest configuration as root:postgres 0640 -> pin \(first install\) -> release proof preflight -> stop the expiry timer" env BH_DRY_RUN=1 docker exec -e BH_DRY_RUN=1 "$C" /root/runbook/60-deploy.sh "/root/art/$H1.tar.gz" "$(cat "$W/$H1.sum")" "$H1"
expect_ok "fresh: first deploy" "deployed and healthy: $H1" deploy $H1
grep -q "PINNED: system [0-9]*, timeline 1" <<<"$LAST_OUT" && grep -q "preflight ok: pinned system" <<<"$LAST_OUT" && ok "fresh: the deploy pinned the database and ran the release preflight" || bad "fresh: no pin/preflight in the deploy output"
grep -q "media-expiry: not installed yet (verified absent" <<<"$LAST_OUT" && ok "fresh: genuine first install: the expiry units were positively verified absent (not-found, no unit file, no script)" || bad "fresh: no positive absence line"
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
repo_reads() { hsh "awk -v a=$1 -v b=$2 'NR>a && NR<b && index(\$0, \"pgbackrest(postgres) --config=/etc/pgbackrest/pgbackrest.conf --stanza=main --repo1-path=/var/backups/beachhero/pgbackrest --repo=1 --output=json info\") {n++} END {print n+0}' /var/log/rehearsal-seq.log"; }
PF=$(repo_reads "$D0" "${STOP:-0}"); PF2=$(repo_reads "${STOP:-0}" "${MIG:-0}")
[ -n "$STOP" ] && [ -n "$MIG" ] && [ "$PF" -ge 2 ] && [ "$PF2" -ge 2 ] && [ "$STOP" -lt "$MIG" ] && ok "upgrade: order in the deploy: pin and preflight read the repository ($PF reads) before the expiry timer stop (seq line $STOP), the second preflight and the gate-check after it ($PF2 reads), migrate last ($MIG)" || bad "upgrade: order: repository reads before stop=$PF, between stop and migrate=$PF2, stop=$STOP migrate=$MIG"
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
NODRY="no completed expiry dry-run inventory from beachhero-media-expiry.service since the last 7 days"
expect_refused "upgrade: apply with an empty expiry history" "$NODRY" approved rb media-expiry-mode.sh apply
hsh "printf 'BEACHHERO_MEDIA_EXPIRY=off\n' >>/etc/beachhero/media-sweep.env; systemctl start beachhero-media-expiry.service; sed -i '/^BEACHHERO_MEDIA_EXPIRY=/d' /etc/beachhero/media-sweep.env"
expect_refused "upgrade: apply with only an off-mode run logged" "$NODRY.*Run one \(systemctl start beachhero-media-expiry.service; mode unset \(= dry-run, verified non-deleting\), read under the expiry lock" approved rb media-expiry-mode.sh apply
hsh "printf 'BEACHHERO_MEDIA_EXPIRY=off\n' >>/etc/beachhero/media-sweep.env"
expect_refused "upgrade: apply in mode off: the first step is the dry-run setting (an off-mode run is no inventory), nothing changed" "$NODRY.*The mode is off \(mode off \(verified non-deleting\), read under the expiry lock.*Set '/root/runbook/media-expiry-mode.sh dry-run' first, then run one.*nothing was changed\$" approved rb media-expiry-mode.sh apply
check "upgrade: ... the refused apply left mode off" bash -c "[ \"\$(docker exec $C sed -n 's/^BEACHHERO_MEDIA_EXPIRY=//p' /etc/beachhero/media-sweep.env | tail -1)\" = off ]"
hsh "sed -i '/^BEACHHERO_MEDIA_EXPIRY=/d' /etc/beachhero/media-sweep.env"
hsh 'touch /var/lib/fakesd/expiry-crash; systemctl start beachhero-media-expiry.service || true'
check "upgrade: ... the crashed run logged its dry-run start banner but no completion line" bash -c "docker exec $C journalctl -u beachhero-media-expiry.service | grep -q 'Media expiry dry run (BEACHHERO_MEDIA_EXPIRY=dry-run)' && ! docker exec $C journalctl -u beachhero-media-expiry.service | grep -q 'inventory complete'"
expect_refused "upgrade: apply with a start banner but no completed inventory (crash)" "$NODRY" approved rb media-expiry-mode.sh apply
hsh "echo \"\$(date +%s) - Media expiry dry run inventory complete (invocation 0123456789abcdef0123456789abcdef): due 0 of 3, would expire 0. Nothing was deleted.\" >>/var/log/fakejournal/beachhero-media-expiry.service"
expect_refused "upgrade: apply with a completion line outside any run of the unit (forged)" "$NODRY.*a completion line was found, but no unit invocation recorded both its start and its completion" approved rb media-expiry-mode.sh apply
hsh 'systemctl start beachhero-media-expiry.service; touch /var/lib/fakesd/ntp-off'
expect_refused "upgrade: apply with the clock not NTP-synchronised" "clock not NTP-synchronised" approved rb media-expiry-mode.sh apply
hsh 'rm -f /var/lib/fakesd/ntp-off'
expect_refused "upgrade: apply without the approval flag" "needs BH_MEDIA_EXPIRY_APPLY_APPROVED" rb media-expiry-mode.sh apply
expect_ok "upgrade: first approved activation with zero records" "no restore release recorded: first activation" approved rb media-expiry-mode.sh apply
grep -q "BEACHHERO_MEDIA_EXPIRY=apply  (600 root:root)" <<<"$LAST_OUT" && grep -q "== overview (due|total) ==" <<<"$LAST_OUT" && grep -qE "^== completed dry-run inventory to review \(invocation [0-9a-f]{32}," <<<"$LAST_OUT" && grep -q "^Media expiry dry run inventory complete (invocation" <<<"$LAST_OUT" && ok "upgrade: ... mode apply (600 root:root) after the completed inventory and the overview were shown" || bad "upgrade: apply output $(tail -4 <<<"$LAST_OUT" | tr '\n' ' ')"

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
expect_ok "upgrade: off retry once the cause is fixed" "restore guard OFF: restore proven, guard check passed; timers resumed \(enabled and active\): beachhero-media-expiry.timer, beachhero-media-sweep.timer, beachhero-draft-expiry.timer \(beachhero-media-expiry in mode" rb restore-guard.sh off
check "upgrade: ... every timer enabled and active, mode dry-run, reopen pending cleared, gate open" bash -c "
  for t in beachhero-media-expiry beachhero-media-sweep beachhero-draft-expiry; do [ \"\$(docker exec $C systemctl is-enabled \$t.timer)\" = enabled ] && [ \"\$(docker exec $C systemctl is-active \$t.timer)\" = active ] || exit 1; done
  ! docker exec $C test -e /var/lib/beachhero-recovery/reopen-pending && docker exec $C grep -qx 'BEACHHERO_MEDIA_EXPIRY=dry-run' /etc/beachhero/media-sweep.env && docker exec $C /usr/local/sbin/beachhero-restore-proof gate-check >/dev/null"
expect_ok "upgrade: the app starts through its gate-check hook" "active" bash -c "docker exec $C systemctl start beachhero && docker exec $C systemctl is-active beachhero"
expect_ok "upgrade: off once more is a no-op" "restore guard is not on and no release is pending" rb restore-guard.sh off

echo "== expiry activation after a recovery needs a dry-run inventory completed after the complete reopening"
SES=$(hsh 'ls /var/lib/beachhero-recovery | sed -n "s/^released\.//p"' | tail -1)
check "upgrade: the off retry wrote the reopening record (root 0400, session $SES, epoch)" bash -c "[ \"\$(docker exec $C stat -c '%U %a' /var/lib/beachhero-recovery/reopened.$SES)\" = 'root 400' ] && docker exec $C grep -qx 'format=beachhero-reopened-v1' /var/lib/beachhero-recovery/reopened.$SES && docker exec $C grep -qx 'session=$SES' /var/lib/beachhero-recovery/reopened.$SES && docker exec $C grep -qE '^reopened_epoch=[0-9]{10}$' /var/lib/beachhero-recovery/reopened.$SES"
check "upgrade: completed dry-run inventories exist from before the reopening" bash -c "docker exec $C journalctl -u beachhero-media-expiry.service | grep -q 'inventory complete'"
NOPOST="no completed expiry dry-run inventory from beachhero-media-expiry.service since the last complete reopening"
expect_refused "upgrade: apply right after the reopening (only evidence from before it)" "$NOPOST" approved rb media-expiry-mode.sh apply
hsh "sleep 2; systemctl start beachhero-media-expiry.service; mv /var/lib/beachhero-recovery/reopened.$SES /root/reopened.aside"
expect_refused "upgrade: apply with the reopening record missing (release not verified reopened)" "session $SES has no complete reopening record" approved rb media-expiry-mode.sh apply
hsh "mv /root/reopened.aside /var/lib/beachhero-recovery/reopened.$SES"
# from here on, only runs after the reopening: drop the completed one that the record check above used
hsh "awk -v r=\$(sed -n 's/^reopened_epoch=//p' /var/lib/beachhero-recovery/reopened.$SES) '\$1 <= r' /var/log/fakejournal/beachhero-media-expiry.service >/tmp/j && cat /tmp/j >/var/log/fakejournal/beachhero-media-expiry.service"
hsh "sed -i 's/^BEACHHERO_MEDIA_EXPIRY=.*/BEACHHERO_MEDIA_EXPIRY=off/' /etc/beachhero/media-sweep.env; systemctl start beachhero-media-expiry.service; sed -i 's/^BEACHHERO_MEDIA_EXPIRY=.*/BEACHHERO_MEDIA_EXPIRY=dry-run/' /etc/beachhero/media-sweep.env"
expect_refused "upgrade: apply with only an off-mode run after the reopening" "$NOPOST" approved rb media-expiry-mode.sh apply
hsh 'touch /var/lib/fakesd/expiry-crash; systemctl start beachhero-media-expiry.service || true'
expect_refused "upgrade: apply with a crashed dry run (banner, no completion) after the reopening" "$NOPOST" approved rb media-expiry-mode.sh apply
hsh 'touch /var/lib/fakesd/expiry-warn; systemctl start beachhero-media-expiry.service || true'
expect_ok "upgrade: apply after a completed dry run that reports tripwire and overdue warnings (reviewed path)" "BEACHHERO_MEDIA_EXPIRY=apply" approved rb media-expiry-mode.sh apply
grep -q "refused (max_due), 2 overdue" <<<"$LAST_OUT" && grep -q "^Refused: 12 due" <<<"$LAST_OUT" && grep -q "^Overdue: 2 item" <<<"$LAST_OUT" && ok "upgrade: ... the warnings were shown for review before apply" || bad "upgrade: warnings not shown: $(tr '\n' ' ' <<<"$LAST_OUT" | cut -c1-500)"
expect_ok "upgrade: a normal deploy after the recovery" "deployed and healthy: $H2" deploy $H2
grep -q "pgBackRest configuration: root:postgres 0640 (root-managed)" <<<"$LAST_OUT" && ! grep -q PINNED <<<"$LAST_OUT" && ok "upgrade: ... configuration already root-managed, the pin is not re-created" || bad "upgrade: deploy 2 output"
hsh "systemctl stop beachhero-media-expiry.timer; printf 'BEACHHERO_MEDIA_EXPIRY=apply\n' >>/etc/beachhero/media-sweep.env"
expect_ok "upgrade: a successful deploy with the expiry timer paused by the operator (mode apply)" "deployed and healthy: $H2" deploy $H2
grep -q "note: beachhero-media-expiry.timer stays paused as found before the deploy" <<<"$LAST_OUT" && grep -q "WARNINGS: .*left paused as found" <<<"$LAST_OUT" && grep -q "forced dry-run run OK" <<<"$LAST_OUT" \
  && [ "$(hsh 'systemctl is-active beachhero-media-expiry.timer' || true)" = inactive ] && [ "$(hsh 'systemctl is-enabled beachhero-media-expiry.timer')" = enabled ] && hsh "grep -qx 'BEACHHERO_MEDIA_EXPIRY=apply' /etc/beachhero/media-sweep.env" \
  && [ "$(hsh 'systemctl is-active beachhero-media-sweep.timer')" = active ] \
  && ok "upgrade: ... the paused timer stays paused (enabled, inactive, mode apply untouched; one forced dry run only), the other timers run, a warning names it" || bad "upgrade: paused-timer deploy: $(tail -6 <<<"$LAST_OUT" | tr '\n' ' ')"
hsh "sed -i '/^BEACHHERO_MEDIA_EXPIRY=/d' /etc/beachhero/media-sweep.env; systemctl start beachhero-media-expiry.timer"

echo "== a second restore cycle with expiry paused by the operator during the restore: off names what it resumed"
expect_ok "upgrade: on (second cycle)" "restore guard ON: app stopped" rb restore-guard.sh on
expect_ok "upgrade: capture (second cycle)" "CAPTURED: session [0-9a-f]{32}" rb restore-guard.sh capture
expect_ok "upgrade: the supported pause during the restore (marker present, maintenance work running)" "paused: disabled and inactive, beachhero-media-expiry.service inactive \(no run in flight\)" rb media-expiry-mode.sh pause
expect_ok "upgrade: off with expiry paused: the completion line names the two resumed timers and says expiry stays paused" "restore guard OFF: restore proven, guard check passed; timers resumed \(enabled and active\): beachhero-media-sweep.timer, beachhero-draft-expiry.timer. beachhero-media-expiry.timer stays PAUSED by the expiry hold \(/var/lib/beachhero-deploy/expiry-timer-held: held by the operator" rb restore-guard.sh off
grep -q "NEXT: expiry stays paused until 'media-expiry-mode.sh resume'" <<<"$LAST_OUT" && ! grep -q "timers enabled and active" <<<"$LAST_OUT" && ! grep -q "NEXT: the next expiry run" <<<"$LAST_OUT" \
  && [ "$(hsh 'systemctl is-enabled beachhero-media-expiry.timer' || true)/$(hsh 'systemctl is-active beachhero-media-expiry.timer' || true)" = disabled/inactive ] \
  && [ "$(hsh 'systemctl is-active beachhero-media-sweep.timer')" = active ] && [ "$(hsh 'systemctl is-active beachhero-draft-expiry.timer')" = active ] \
  && ok "upgrade: ... expiry disabled and inactive, sweep and draft-expiry active, NEXT says expiry stays paused" || bad "upgrade: held off: $(tr '\n' ' ' <<<"$LAST_OUT" | cut -c1-600)"
hsh "grep -qx prior_enablement=enabled /var/lib/beachhero-deploy/expiry-timer-held" && ok "upgrade: ... the hold record keeps the enablement off would have restored (enabled), not the guard's disabled state" || bad "upgrade: prior enablement: $(hsh "cat /var/lib/beachhero-deploy/expiry-timer-held" | tr '\n' ' ')"
expect_ok "upgrade: resume after the restore: enabled and active again" "resumed \(enabled/active, mode (dry-run|unset \(= dry-run\))\)" rb media-expiry-mode.sh resume
expect_ok "upgrade: the app starts after the second cycle" "active" bash -c "docker exec $C systemctl start beachhero && docker exec $C systemctl is-active beachhero"

echo "== abort host: a first install that stops before the switch: safe aborts, an intentional hold, and the supported retry"
mkhost ABORT
expect_ok "abort: LIVE 50-backup.sh (read-only copy) writes today's layout" "status: ok" on_host /root/live/50-backup.sh
old_release
OLDREL=/opt/beachhero/releases/4070f4f-20261101T000000
OLDHOOKS=$(hsh 'for f in /etc/systemd/system/*.service.d/restore-guard.conf; do echo "$f $(sha256sum <$f)"; done')
PINSHA() { hsh 'sha256sum </etc/beachhero/recovery-pin 2>/dev/null' || true; }
# the running pre-HERO-16 release as it was: current link, app active and restartable through its own (old) hooks, no proof, old hooks,
# expiry timer enabled and active
old_intact() {   # label
  check "abort: $1: old release current, app restarts and answers 200, no proof, old hooks unchanged, expiry timer enabled and active" bash -c "
    [ \"\$(docker exec $C readlink -f /opt/beachhero/current)\" = $OLDREL ] && docker exec $C systemctl restart beachhero && docker exec $C systemctl is-active --quiet beachhero \
    && [ \"\$(docker exec $C curl -s -o /dev/null -w '%{http_code}' -H 'X-BeachHero-Ingress-Key: synthetic-ingress-key-not-a-secret' http://127.0.0.1:3000/)\" = 200 ] \
    && ! docker exec $C test -e /usr/local/sbin/beachhero-restore-proof \
    && [ \"\$(docker exec $C bash -c 'for f in /etc/systemd/system/*.service.d/restore-guard.conf; do echo \"\$f \$(sha256sum <\$f)\"; done')\" = \"$OLDHOOKS\" ] \
    && [ \"\$(docker exec $C systemctl is-enabled beachhero-media-expiry.timer)\" = enabled ] && [ \"\$(docker exec $C systemctl is-active beachhero-media-expiry.timer)\" = active ]"
}
fault stop beachhero-media-expiry.timer
expect_refused "abort: first install with a failing expiry timer stop" "could not stop beachhero-media-expiry.timer: SAFE ABORT, nothing installed or switched" deploy $H1
grep -q "PINNED: system" <<<"$LAST_OUT" && ok "abort: ... the pin had been written before the stop (an interrupted first install)" || bad "abort: no pin line"
old_intact "after the timer stop failure"
PIN0=$(PINSHA)
check "abort: pin root 0600" bash -c "[ \"\$(docker exec $C stat -c '%U %a' /etc/beachhero/recovery-pin)\" = 'root 600' ]"
INTERRUPTED="recovery-pin exists but /usr/local/sbin/beachhero-restore-proof is missing"
expect_refused "abort: migrate.sh on the interrupted first install" "$INTERRUPTED" rb migrate.sh "$OLDREL"
expect_refused "abort: rollback.sh on the interrupted first install" "$INTERRUPTED" rb rollback.sh 4070f4f-20261101T000000
expect_refused "abort: restore-guard.sh on on the interrupted first install" "$INTERRUPTED" rb restore-guard.sh on
expect_refused "abort: media-expiry-mode.sh apply on the interrupted first install" "$INTERRUPTED" approved rb media-expiry-mode.sh apply
[ "$(PINSHA)" = "$PIN0" ] && ! hsh 'test -e /var/lib/beachhero/RESTORE-IN-PROGRESS' && ok "abort: ... pin unchanged, no marker" || bad "abort: pin or marker changed by a refused entry point"

hsh 'cp -p /etc/beachhero/recovery-pin /root/pin.good; sed -i "s/^timeline=.*/timeline=7/" /etc/beachhero/recovery-pin'; PINT=$(PINSHA)
expect_refused "abort: resume with a pin that does not describe the running primary" "restore-proof preflight refused \(nothing stopped or switched\)" deploy $H1
grep -q "resuming an interrupted first install" <<<"$LAST_OUT" && ! grep -q PINNED <<<"$LAST_OUT" && [ "$(PINSHA)" = "$PINT" ] && ok "abort: ... resume path taken, the pin was not rewritten (byte-identical, still the tampered one)" || bad "abort: tampered-pin resume output or pin: $(tr '\n' ' ' <<<"$LAST_OUT" | cut -c1-400)"
old_intact "after the tampered-pin refusal"
hsh 'cp -p /root/pin.good /etc/beachhero/recovery-pin'; [ "$(PINSHA)" = "$PIN0" ] || bad "abort: pin fixture not restored"

hsh 'touch /var/lib/fakesd/beachhero-media-expiry.service.active'
expect_refused "abort: an expiry run still in flight after BH_EXPIRY_WAIT=2s" "beachhero-media-expiry.service is active .*SAFE ABORT, nothing installed or switched" bash -c "docker exec -e BH_DEPLOY_APPROVED=yes-adrian-approved -e BH_EXPIRY_WAIT=2 $C /root/runbook/60-deploy.sh /root/art/$H1.tar.gz $(cat "$W/$H1.sum") $H1"
grep -q "waiting up to 2s for the media expiry run in flight to finish" <<<"$LAST_OUT" && grep -q "note: beachhero-media-expiry.timer started again" <<<"$LAST_OUT" && ok "abort: ... it waited (never killed the run) and the timer came back on exit" || bad "abort: wait/timer output: $(tail -4 <<<"$LAST_OUT" | tr '\n' ' ')"
hsh 'rm -f /var/lib/fakesd/beachhero-media-expiry.service.active'
old_intact "after the in-flight expiry refusal"

# REVIEW 970f0bd #1: systemd cannot answer for the expiry service while a run of the previous release is in flight
nomigrate_since() { local n; n=$(seqline "--- $1"); ! hsh "awk 'NR>$n' /var/log/rehearsal-seq.log | grep -q '^migrate '"; }
hsh 'touch /var/lib/fakesd/beachhero-media-expiry.service.active'; fault is-active beachhero-media-expiry.service always; seqmark U1
expect_refused "abort: expiry service state unreadable (error, no output) with a run in flight" "systemd gave no readable state for beachhero-media-expiry.timer/beachhero-media-expiry.service .*SAFE ABORT, nothing stopped, installed or switched" deploy $H1
! grep -q "timer and service verified stopped" <<<"$LAST_OUT" && nomigrate_since U1 && ! hsh 'grep -A99 -- "--- U1" /var/log/rehearsal-seq.log | grep -q "systemctl stop beachhero-media-expiry.timer"' \
  && ok "abort: ... never reported stopped, nothing stopped, no migration" || bad "abort: unreadable state output: $(tr '\n' ' ' <<<"$LAST_OUT" | cut -c1-500)"
hsh 'rm -f /var/lib/fakesd/fail-is-active-beachhero-media-expiry.service'
check "abort: ... the run in flight was left alone (service still active) and the timer never stopped" bash -c "docker exec $C test -e /var/lib/fakesd/beachhero-media-expiry.service.active && [ \"\$(docker exec $C systemctl is-active beachhero-media-expiry.timer)\" = active ]"
hsh 'rm -f /var/lib/fakesd/beachhero-media-expiry.service.active'
old_intact "after the unreadable service state"
hsh 'touch /var/lib/fakesd/beachhero-media-expiry.service.active; echo "echo always >/var/lib/fakesd/fail-is-active-beachhero-media-expiry.service" >/var/lib/fakesd/on-stop-beachhero-media-expiry.timer'; seqmark U2
expect_refused "abort: expiry service state becomes unreadable after the timer stop" "no readable state for beachhero-media-expiry.service \(error, empty or unknown answer\): it is not verified stopped: SAFE ABORT, nothing installed or switched" bash -c "docker exec -e BH_DEPLOY_APPROVED=yes-adrian-approved -e BH_EXPIRY_WAIT=2 $C /root/runbook/60-deploy.sh /root/art/$H1.tar.gz $(cat "$W/$H1.sum") $H1"
! grep -q "timer and service verified stopped" <<<"$LAST_OUT" && grep -q "note: beachhero-media-expiry.timer started again" <<<"$LAST_OUT" && nomigrate_since U2 && ok "abort: ... unreadable is never stopped: refused before any hook or migration, the timer it stopped came back" || bad "abort: unreadable-after-stop output: $(tr '\n' ' ' <<<"$LAST_OUT" | cut -c1-500)"
hsh 'rm -f /var/lib/fakesd/fail-is-active-beachhero-media-expiry.service /var/lib/fakesd/beachhero-media-expiry.service.active'
old_intact "after the state became unreadable"
hsh 'echo "touch /var/lib/fakesd/beachhero-media-expiry.service.active" >/var/lib/fakesd/on-daemon-reload'; seqmark U3
expect_refused "abort: an expiry run started after the verified stop, while the hooks were written" "beachhero-media-expiry.service is active .*SAFE ABORT before migrating, nothing switched" deploy $H1
grep -q "the previous restore proof and hooks were put back" <<<"$LAST_OUT" && nomigrate_since U3 && ok "abort: ... re-verified right before migrating: hooks put back, no migration" || bad "abort: pre-migrate re-check output: $(tr '\n' ' ' <<<"$LAST_OUT" | cut -c1-500)"
hsh 'rm -f /var/lib/fakesd/beachhero-media-expiry.service.active'
old_intact "after the run started before migrating"

# REVIEW 970f0bd #2: the operator paused the timer (enabled, inactive) with the mode apply; a safe abort must leave it paused
hsh "systemctl stop beachhero-media-expiry.timer; printf 'BEACHHERO_MEDIA_EXPIRY=apply\n' >>/etc/beachhero/media-sweep.env"
hsh 'echo "chown postgres /etc/pgbackrest/pgbackrest.conf" >/var/lib/fakesd/on-stop-beachhero-media-expiry.timer'; seqmark P1
expect_refused "abort: safe abort with the timer paused by the operator (enabled, inactive, mode apply)" "preflight refused after the expiry stop: SAFE ABORT, nothing installed or switched" deploy $H1
grep -q "media-expiry before the deploy: timer enabled/inactive" <<<"$LAST_OUT" && grep -q "was already stopped (paused by the operator)" <<<"$LAST_OUT" && ! grep -q "started again" <<<"$LAST_OUT" && nomigrate_since P1 \
  && ok "abort: ... the deploy saw the pause and did not start the timer on exit" || bad "abort: paused-timer output: $(tr '\n' ' ' <<<"$LAST_OUT" | cut -c1-500)"
check "abort: ... timer still enabled and inactive, mode still apply, old release current and serving" bash -c "
  [ \"\$(docker exec $C systemctl is-enabled beachhero-media-expiry.timer)\" = enabled ] && [ \"\$(docker exec $C systemctl is-active beachhero-media-expiry.timer || true)\" = inactive ] \
  && [ \"\$(docker exec $C sed -n 's/^BEACHHERO_MEDIA_EXPIRY=//p' /etc/beachhero/media-sweep.env | tail -1)\" = apply ] \
  && [ \"\$(docker exec $C readlink -f /opt/beachhero/current)\" = $OLDREL ] && docker exec $C systemctl is-active --quiet beachhero && ! docker exec $C test -e /usr/local/sbin/beachhero-restore-proof"
hsh 'chown root /etc/pgbackrest/pgbackrest.conf'
# enabled and active are independent: a timer started by hand but not enabled comes back active and still not enabled
hsh "systemctl start beachhero-media-expiry.timer; systemctl disable beachhero-media-expiry.timer"
hsh 'echo "chown postgres /etc/pgbackrest/pgbackrest.conf" >/var/lib/fakesd/on-stop-beachhero-media-expiry.timer'
expect_refused "abort: safe abort with the timer active but not enabled (mode apply)" "preflight refused after the expiry stop: SAFE ABORT" deploy $H1
grep -q 'media-expiry before the deploy: timer disabled/active' <<<"$LAST_OUT" && grep -q "note: beachhero-media-expiry.timer started again" <<<"$LAST_OUT" \
  && [ "$(hsh 'systemctl is-active beachhero-media-expiry.timer')" = active ] && [ "$(hsh 'systemctl is-enabled beachhero-media-expiry.timer' || true)" = disabled ] && hsh "grep -qx 'BEACHHERO_MEDIA_EXPIRY=apply' /etc/beachhero/media-sweep.env" \
  && ok "abort: ... the timer it stopped is active again and still disabled (enablement untouched), mode still apply" || bad "abort: disabled/active timer: $(tr '\n' ' ' <<<"$LAST_OUT" | cut -c1-400)"
hsh "chown root /etc/pgbackrest/pgbackrest.conf; sed -i '/^BEACHHERO_MEDIA_EXPIRY=/d' /etc/beachhero/media-sweep.env; systemctl enable --now beachhero-media-expiry.timer"
old_intact "after the paused-timer cases (fixture reset to enabled and active, mode unset)"

hsh 'echo "chown postgres /etc/pgbackrest/pgbackrest.conf" >/var/lib/fakesd/on-stop-beachhero-media-expiry.timer'
expect_refused "abort: CHECKPOINT A (Launch): the configuration owner reset while expiry stops" "preflight refused after the expiry stop: SAFE ABORT, nothing installed or switched" deploy $H1
grep -q "media-expiry: timer and service verified stopped" <<<"$LAST_OUT" && ! grep -q "^HOLD" <<<"$LAST_OUT" && ok "abort: ... refused by the second preflight after the verified stop, before any hook (safe abort, not a hold)" || bad "abort: checkpoint A output: $(tr '\n' ' ' <<<"$LAST_OUT" | cut -c1-500)"
old_intact "after checkpoint A"
[ "$(PINSHA)" = "$PIN0" ] && ok "abort: ... pin unchanged" || bad "abort: pin changed at checkpoint A"
hsh 'chown root /etc/pgbackrest/pgbackrest.conf'

fault daemon-reload all
expect_refused "abort: loading the newly written hooks fails" "could not install the restore proof and hooks: SAFE ABORT, nothing switched" deploy $H1
grep -q "the previous restore proof and hooks were put back" <<<"$LAST_OUT" && ok "abort: ... the previous (pre-HERO-16) hooks were put back and the proof removed" || bad "abort: no put-back line: $(tail -4 <<<"$LAST_OUT" | tr '\n' ' ')"
old_intact "after the hook install failure"

# helpers for the expiry hold cases below (EXPHELD, held_rec, mode_is, tstate, setapply: defined before the hosts)
expired_runs() { hsh 'grep -c " Expired " /var/log/fakejournal/beachhero-media-expiry.service || true'; }
nostart_since() { local n; n=$(seqline "--- $1" tail); ! hsh "awk 'NR>$n' /var/log/rehearsal-seq.log | grep -Eq '^systemctl (start|enable|restart|reenable)( --now)? beachhero-media-expiry.timer'"; }
deploy_wait2() { bash -c "docker exec -e BH_DEPLOY_APPROVED=yes-adrian-approved -e BH_EXPIRY_WAIT=2 $C /root/runbook/60-deploy.sh /root/art/$H1.tar.gz $(cat "$W/$H1.sum") $H1"; }
setapply
hsh 'echo "chown postgres /etc/pgbackrest/pgbackrest.conf" >/var/lib/fakesd/on-daemon-reload'
expect_refused "abort: the configuration owner reset after the hooks were written (real safety condition, mode apply)" "^HOLD: the startup gate closed for a safety reason" deploy $H1
grep -q "GATE CLOSED" <<<"$LAST_OUT" && grep -q "rerun this same 60-deploy.sh command" <<<"$LAST_OUT" && grep -q "note: the startup gate is closed (deploy HOLD): the expiry hold is put in place" <<<"$LAST_OUT" && ! grep -q "SAFE ABORT, nothing" <<<"$LAST_OUT" && ok "abort: ... HOLD names the closed gate and the supported recovery, and puts the expiry hold in place" || bad "abort: hold output: $(tr '\n' ' ' <<<"$LAST_OUT" | cut -c1-600)"
REL1=$(hsh "ls -1d /opt/beachhero/releases/$H1-* | tail -1")
hsh 'f='"$EXPHELD"'; grep -q "^held by the deploy of '"$H1"' at .*the startup gate is closed" $f && grep -qx "prior_enablement=enabled" $f && grep -qx "prior_mode=apply" $f && [ "$(stat -c "%U %a" $f)" = "root 600" ]' && ok "abort: ... the hold record names the deploy, the prior enablement (enabled) and mode (apply), root 0600" || bad "abort: hold record: $(hsh "cat $EXPHELD; stat -c '%U %a' $EXPHELD" 2>&1 | tr '\n' ' ')"
grep -q "expiry hold: beachhero-media-expiry.timer disabled and inactive (verified; no boot starts it; it was enabled)" <<<"$LAST_OUT" && grep -q "expiry hold: durable: every FUTURE expiry run is blocked from deleting (mode dry-run, lowered from apply, verified" <<<"$LAST_OUT" \
  && grep -q "deleting expiry runs are blocked across a reboot and a gate reopen" <<<"$LAST_OUT" && [ "$(tstate)" = disabled/inactive ] && mode_is dry-run \
  && ok "abort: ... 47e6320 (2): durable hold: mode lowered from apply to dry-run and verified (the enforcement point every run reads), timer disabled and inactive" || bad "abort: HOLD expiry hold: $(grep -i expiry <<<"$LAST_OUT" | tr '\n' ' ' | cut -c1-700) state $(tstate)"
check "abort: HOLD state: old release current and still serving, proof and gate-check hooks of $H1 installed, expiry timer stopped, no migration" bash -c "
  [ \"\$(docker exec $C readlink -f /opt/beachhero/current)\" = $OLDREL ] && docker exec $C systemctl is-active --quiet beachhero \
  && docker exec $C cmp -s /usr/local/sbin/beachhero-restore-proof $REL1/deploy/recovery/restore-proof.sh \
  && [ \"\$(docker exec $C sh -c 'grep -l gate-check /etc/systemd/system/*.service.d/restore-guard.conf | wc -l')\" = 4 ] \
  && [ \"\$(docker exec $C systemctl is-active beachhero-media-expiry.timer || true)\" = inactive ] && ! docker exec $C grep -q '^migrate ' /var/log/rehearsal-seq.log"
expect_refused "abort: HOLD: a guarded unit cannot start while the gate is closed" "control process exited" on_host systemctl start beachhero-media-sweep.service
expect_refused "abort: HOLD: migrate.sh refuses while the gate is closed" "REFUSED: the startup gate is closed" rb migrate.sh "$REL1"
[ "$(PINSHA)" = "$PIN0" ] && ok "abort: ... pin unchanged in the hold" || bad "abort: pin changed in the hold"
hsh 'chown root /etc/pgbackrest/pgbackrest.conf'
expect_ok "abort: recovery step 2: the gate is open once the cause is fixed" "gate open" on_host /usr/local/sbin/beachhero-restore-proof gate-check
# SECURITY e92f05e / 47e6320: an ordinary reboot after the gate reopened, before any explicit resume. Boot is MODELED: every timer stops,
# then each enabled timer starts (WantedBy=timers.target); no real reboot, no calendar catch-up, and the expiry stand-in never deletes
# anything (it only logs lines). The final control below shows the same model does start an enabled timer.
fakeboot() { hsh 'echo "--- boot (modeled)" >>/var/log/rehearsal-seq.log; rm -f /var/lib/fakesd/*.timer.active; for f in /var/lib/fakesd/*.timer.enabled; do [ -e "$f" ] || continue; t=${f##*/}; systemctl start "${t%.enabled}"; done'; }
seqmark BOOT1
fakeboot
check "abort: boot after HOLD + reopened gate: expiry timer stays disabled and inactive, never started, mode still dry-run; the other enabled timers start" bash -c "
  [ \"\$(docker exec $C systemctl is-enabled beachhero-media-expiry.timer || true)\" = disabled ] && [ \"\$(docker exec $C systemctl is-active beachhero-media-expiry.timer || true)\" = inactive ] \
  && [ \"\$(docker exec $C sed -n 's/^BEACHHERO_MEDIA_EXPIRY=//p' /etc/beachhero/media-sweep.env | tail -1)\" = dry-run ] \
  && ! docker exec $C sh -c \"awk 'NR>$(seqline '--- BOOT1' tail)' /var/log/rehearsal-seq.log | grep -q 'start beachhero-media-expiry.timer'\" \
  && n=0 && for t in beachhero-media-sweep beachhero-draft-expiry beachhero-media-space; do if docker exec $C test -e /var/lib/fakesd/\$t.timer.enabled; then n=\$((n+1)); [ \"\$(docker exec $C systemctl is-active \$t.timer)\" = active ] || exit 1; fi; done && [ \$n -ge 1 ] \
  && docker exec $C /usr/local/sbin/beachhero-restore-proof gate-check >/dev/null"
expect_refused "abort: HOLD: approved media-expiry-mode.sh apply is refused while the expiry hold is in place (separate apply approval kept)" "REFUSED: the expiry hold is in place" approved rb media-expiry-mode.sh apply
mode_is dry-run && held_rec && ok "abort: ... nothing changed (mode dry-run, record kept)" || bad "abort: refused apply changed the mode or the record"
expiry_kept_off() {   # label seqmark [mode]: the expiry timer stayed off (disabled, inactive, never started or enabled since the mark, mode as given)
  local n m=${3:-apply}; n=$(seqline "--- $2" tail)
  [ "$(tstate)" = disabled/inactive ] && mode_is "$m" \
    && ! hsh "awk 'NR>$n' /var/log/rehearsal-seq.log | grep -Eq '^systemctl (start|enable|restart|reenable)( --now)? beachhero-media-expiry.timer'" \
    && ok "abort: $1: expiry timer still disabled and inactive, never started or enabled by the deploy, mode $m" \
    || bad "abort: $1: expiry timer not kept off: $(tstate), mode $(hsh "sed -n 's/^BEACHHERO_MEDIA_EXPIRY=//p' /etc/beachhero/media-sweep.env | tail -1")"
}
# REVIEW/SECURITY 47e6320: the hold is enforced, not history: both retry paths re-assert it before anything is stopped and keep it.
# path 1: the retry aborts before migrating (the configuration owner resets while expiry stops)
hsh 'echo "chown postgres /etc/pgbackrest/pgbackrest.conf" >/var/lib/fakesd/on-stop-beachhero-media-expiry.timer'; seqmark R1
expect_refused "abort: retry while held that aborts before migrating" "preflight refused after the expiry stop: SAFE ABORT, nothing installed or switched" deploy $H1
grep -q "note: the expiry hold is in place (held by the deploy of $H1 .*re-asserting it" <<<"$LAST_OUT" && grep -q "expiry hold: durable" <<<"$LAST_OUT" && grep -q "beachhero-media-expiry.timer stays held, also when this deploy succeeds" <<<"$LAST_OUT" \
  && ! grep -q "beachhero-media-expiry.timer started again" <<<"$LAST_OUT" && nomigrate_since R1 \
  && ok "abort: ... the hold was re-asserted (durable) before the stop and kept; no restart, no migration" || bad "abort: aborted retry output: $(grep -i expiry <<<"$LAST_OUT" | tr '\n' ' ' | cut -c1-700)"
expiry_kept_off "after the aborted retry" R1 dry-run
hsh 'chown root /etc/pgbackrest/pgbackrest.conf'
# path 2: the retry succeeds
seqmark R2
expect_ok "abort: recovery step 3: the same deploy command completes" "deployed and healthy: $H1" deploy $H1
grep -q "re-asserting it" <<<"$LAST_OUT" && grep -q "note: beachhero-media-expiry.timer stays stopped: the expiry hold is in place (held by the deploy of $H1" <<<"$LAST_OUT" \
  && grep -q "WARNINGS: .*beachhero-media-expiry.timer held" <<<"$LAST_OUT" && hsh "grep -qx 'prior_enablement=enabled' $EXPHELD && [ \$(grep -c '^also held by the deploy of $H1 .*re-asserted at the start of a deploy' $EXPHELD) -ge 2 ]" \
  && ok "abort: ... the successful retry kept the hold and named it in WARNINGS; the record keeps the first prior enablement and lists each re-assertion" || bad "abort: successful retry output: $(grep -iE 'expiry|WARNINGS' <<<"$LAST_OUT" | tr '\n' ' ' | cut -c1-700)"
expiry_kept_off "after the successful retry" R2 dry-run
! grep -q PINNED <<<"$LAST_OUT" && ! grep -q "resuming an interrupted first install" <<<"$LAST_OUT" && [ "$(PINSHA)" = "$PIN0" ] && ok "abort: ... the pin of the first attempt was kept byte for byte throughout" || bad "abort: pin rewritten or wrong path on the final deploy"
# the explicit resume (runbook README, "Pause and resume the expiry timer"): media-expiry-mode.sh resume, under both locks and the gate,
# refused while deletion is selected; it restores the enablement the hold recorded, verifies it, and only then removes the record
seqmark RS
setapply   # an out-of-band edit (unsupported): resume must still refuse while deletion is selected
expect_refused "abort: resume refused while the mode is apply (deletion selected)" "REFUSED: the mode is apply" rb media-expiry-mode.sh resume
expect_ok "abort: resume step 1: gate open" "gate open" on_host /usr/local/sbin/beachhero-restore-proof gate-check
expect_ok "abort: resume step 2: the operator sets dry-run before resuming" "BEACHHERO_MEDIA_EXPIRY=dry-run" rb media-expiry-mode.sh dry-run
hsh 'chown postgres /etc/pgbackrest/pgbackrest.conf'
expect_refused "abort: resume refused while the startup gate is closed" "REFUSED: the startup gate is closed" rb media-expiry-mode.sh resume
hsh 'chown root /etc/pgbackrest/pgbackrest.conf'
expect_refused "abort: resume refused while another maintenance task holds the lock" "another maintenance task holds" on_host flock /run/beachhero-maintenance.lock /root/runbook/media-expiry-mode.sh resume
expect_refused "abort: resume refused while another expiry change holds the expiry lock" "REFUSED: another expiry change holds" on_host env BH_EXP_LOCK_WAIT=1 flock /run/beachhero-expiry.lock /root/runbook/media-expiry-mode.sh resume
check "abort: ... the refused resumes changed nothing: timer disabled and inactive, hold record kept, no start or enable" bash -c "
  [ \"\$(docker exec $C systemctl is-enabled beachhero-media-expiry.timer || true)\" = disabled ] && [ \"\$(docker exec $C systemctl is-active beachhero-media-expiry.timer || true)\" = inactive ] \
  && docker exec $C test -f $EXPHELD \
  && ! docker exec $C sh -c \"awk 'NR>$(seqline '--- RS' tail)' /var/log/rehearsal-seq.log | grep -Eq '^systemctl (start|enable)( --now)? beachhero-media-expiry.timer'\""
fault start beachhero-media-expiry.timer
expect_refused "abort: a resume whose timer start fails" "FAIL: could not enable and start beachhero-media-expiry.timer; the hold record stays" rb media-expiry-mode.sh resume
grep -q "put back to held: disabled/inactive" <<<"$LAST_OUT" && held_rec && [ "$(tstate)" = disabled/inactive ] && ok "abort: ... not verified, so not cleared: the record stays and the timer is put back to disabled and inactive" || bad "abort: failed resume: $(tr '\n' ' ' <<<"$LAST_OUT" | cut -c1-400) $(tstate)"
expect_ok "abort: resume step 3: media-expiry-mode.sh resume restores the recorded enablement" "resumed \(enabled/active, mode dry-run\); the hold record is removed" rb media-expiry-mode.sh resume
check "abort: ... timer enabled and active, mode dry-run, hold record removed" bash -c "
  [ \"\$(docker exec $C systemctl is-enabled beachhero-media-expiry.timer)\" = enabled ] && [ \"\$(docker exec $C systemctl is-active beachhero-media-expiry.timer)\" = active ] \
  && [ \"\$(docker exec $C sed -n 's/^BEACHHERO_MEDIA_EXPIRY=//p' /etc/beachhero/media-sweep.env | tail -1)\" = dry-run ] && ! docker exec $C test -e $EXPHELD"
# a hold record this attempt did not write (an older deploy's, written by hand with loose permissions) is never dropped by a deploy: it is
# re-asserted (made root 0600 again, appended to) and the timer the attempt found running stays held when the attempt aborts
hsh 'printf "held by the deploy of 0000000 at 2026-01-01T00:00:00Z: the startup gate is closed (synthetic older record)\nprior_enablement=enabled\n" >'"$EXPHELD"'; chmod 0644 '"$EXPHELD"
hsh 'echo "touch /var/lib/fakesd/beachhero-media-expiry.service.active" >/var/lib/fakesd/on-stop-beachhero-media-expiry.timer'; seqmark R3
expect_refused "abort: an attempt that finds an older hold record and aborts before migrating" "beachhero-media-expiry.service is active .*SAFE ABORT, nothing installed or switched" deploy_wait2
grep -q "media-expiry before the deploy: timer enabled/active" <<<"$LAST_OUT" && grep -q "re-asserting it" <<<"$LAST_OUT" && grep -q "expiry hold: durable" <<<"$LAST_OUT" && ! grep -q "beachhero-media-expiry.timer started again" <<<"$LAST_OUT" \
  && nomigrate_since R3 && hsh "[ \"\$(stat -c '%U %a' $EXPHELD)\" = 'root 600' ] && grep -q '^held by the deploy of 0000000' $EXPHELD && grep -q '^also held by the deploy of $H1' $EXPHELD" && [ "$(tstate)" = disabled/inactive ] \
  && ok "abort: ... the older record was kept (root 0600 again, appended), the timer stays held and disabled, no migration" || bad "abort: older-record output: $(grep -i expiry <<<"$LAST_OUT" | tr '\n' ' ' | cut -c1-900) $(tstate)"
hsh 'rm -f /var/lib/fakesd/beachhero-media-expiry.service.active'
expect_ok "abort: ... the explicit resume brings it back" "resumed \(enabled/active, mode dry-run\)" rb media-expiry-mode.sh resume
# REVIEW e92f05e: the operator disables expiry with a RAW 'systemctl disable --now' (not the supported pause, so not coordinated by the
# expiry lock; the enablement re-read is best effort, see the runbook README) while the deploy's own stop is in flight, mode apply.
# Only a stop this attempt made succeed may be given back, and only while the enablement still reads as found: neither a refused stop nor a
# successful deploy may start the timer or undo the newer disable. The operator action is a one-shot before-stop hook of the systemd stand-in.
op_disable_during_stop() { hsh 'cat >/var/lib/fakesd/before-stop-beachhero-media-expiry.timer' <<'EOF'
echo "operator: systemctl disable --now beachhero-media-expiry.timer" >>/var/log/rehearsal-seq.log
rm -f /var/lib/fakesd/beachhero-media-expiry.timer.enabled /var/lib/fakesd/beachhero-media-expiry.timer.active
EOF
}
hsh "printf 'BEACHHERO_MEDIA_EXPIRY=apply\n' >>/etc/beachhero/media-sweep.env"
CUR0=$(hsh 'readlink -f /opt/beachhero/current')
# stop path 1: the deploy's stop is refused (systemd error) while the operator disables
op_disable_during_stop; fault stop beachhero-media-expiry.timer; seqmark S1
expect_refused "abort: stop race 1: the deploy's stop is refused while the operator disables" "could not stop beachhero-media-expiry.timer: SAFE ABORT, nothing installed or switched" deploy $H1
grep -q "media-expiry before the deploy: timer enabled/active" <<<"$LAST_OUT" && ! grep -q "beachhero-media-expiry.timer started again" <<<"$LAST_OUT" && nomigrate_since S1 && [ "$(hsh 'readlink -f /opt/beachhero/current')" = "$CUR0" ] \
  && hsh "grep -A99 -- '--- S1' /var/log/rehearsal-seq.log | grep -q '^operator: systemctl disable --now'" \
  && ok "abort: ... the refused stop authorized nothing: no restart on exit, nothing switched, no migration" || bad "abort: stop race 1 output: $(grep -i expiry <<<"$LAST_OUT" | tr '\n' ' ' | cut -c1-600)"
expiry_kept_off "after stop race 1 (refused stop)" S1
hsh 'systemctl enable --now beachhero-media-expiry.timer'
# stop path 2a: the deploy's stop succeeds after the operator's disable, then the attempt aborts (an expiry run that does not finish; gate open)
op_disable_during_stop; hsh 'echo "touch /var/lib/fakesd/beachhero-media-expiry.service.active" >/var/lib/fakesd/on-stop-beachhero-media-expiry.timer'; seqmark S2
expect_refused "abort: stop race 2a: the stop succeeds after the operator's disable, then the attempt aborts" "beachhero-media-expiry.service is active .*SAFE ABORT, nothing installed or switched" bash -c "docker exec -e BH_DEPLOY_APPROVED=yes-adrian-approved -e BH_EXPIRY_WAIT=2 $C /root/runbook/60-deploy.sh /root/art/$H1.tar.gz $(cat "$W/$H1.sum") $H1"
grep -q "enablement changed during the deploy (enabled -> disabled)" <<<"$LAST_OUT" && ! grep -q "beachhero-media-expiry.timer started again" <<<"$LAST_OUT" && nomigrate_since S2 \
  && ok "abort: ... the stale snapshot (found active) did not authorize a restart: the newer disable was seen and kept" || bad "abort: stop race 2a output: $(grep -i expiry <<<"$LAST_OUT" | tr '\n' ' ' | cut -c1-600)"
expiry_kept_off "after stop race 2a (aborted attempt)" S2
hsh 'rm -f /var/lib/fakesd/beachhero-media-expiry.service.active; systemctl enable --now beachhero-media-expiry.timer'
# stop path 2b: the same race, and the deploy completes
op_disable_during_stop; seqmark S3
expect_ok "abort: stop race 2b: the stop succeeds after the operator's disable and the deploy completes" "deployed and healthy: $H1" deploy $H1
grep -q "enablement changed during the deploy (enabled -> disabled)" <<<"$LAST_OUT" && grep -q "beachhero-media-expiry.timer stays stopped as the operator left it" <<<"$LAST_OUT" \
  && grep -q "WARNINGS: .*beachhero-media-expiry.timer left stopped: its enablement changed during the deploy" <<<"$LAST_OUT" && ! grep -q "beachhero-media-expiry.timer started again" <<<"$LAST_OUT" \
  && ok "abort: ... the successful deploy kept the newer disable and named it in WARNINGS" || bad "abort: stop race 2b output: $(grep -iE 'expiry|WARNINGS' <<<"$LAST_OUT" | tr '\n' ' ' | cut -c1-700)"
expiry_kept_off "after stop race 2b (successful deploy)" S3
hsh 'systemctl enable --now beachhero-media-expiry.timer'
# the enablement cannot be read when the attempt would give the timer back: unprovable, so it is not restarted
hsh 'printf "%s\n" "touch /var/lib/fakesd/beachhero-media-expiry.service.active" "echo always >/var/lib/fakesd/fail-is-enabled-beachhero-media-expiry.timer" >/var/lib/fakesd/on-stop-beachhero-media-expiry.timer'; seqmark S4
expect_refused "abort: the timer's enablement becomes unreadable after the deploy's stop" "beachhero-media-expiry.service is active .*SAFE ABORT, nothing installed or switched" bash -c "docker exec -e BH_DEPLOY_APPROVED=yes-adrian-approved -e BH_EXPIRY_WAIT=2 $C /root/runbook/60-deploy.sh /root/art/$H1.tar.gz $(cat "$W/$H1.sum") $H1"
grep -q "enablement is unreadable now: not restoring it" <<<"$LAST_OUT" && ! grep -q "beachhero-media-expiry.timer started again" <<<"$LAST_OUT" && [ "$(hsh 'systemctl is-active beachhero-media-expiry.timer' || true)" = inactive ] \
  && ! hsh "awk 'NR>$(seqline '--- S4' tail)' /var/log/rehearsal-seq.log | grep -Eq '^systemctl (start|enable)( --now)? beachhero-media-expiry.timer'" && nomigrate_since S4 \
  && ok "abort: ... unreadable enablement is not proof: the timer stays stopped, no migration" || bad "abort: unreadable enablement output: $(grep -i expiry <<<"$LAST_OUT" | tr '\n' ' ' | cut -c1-600)"
hsh 'rm -f /var/lib/fakesd/fail-is-enabled-beachhero-media-expiry.timer /var/lib/fakesd/beachhero-media-expiry.service.active; systemctl start beachhero-media-expiry.timer'
# no race, timer active but not enabled: a successful deploy gives back exactly that (start only, enablement untouched)
hsh 'systemctl disable beachhero-media-expiry.timer'; seqmark S5
expect_ok "abort: successful deploy with the timer active but not enabled" "deployed and healthy: $H1" deploy $H1
grep -q "beachhero-media-expiry.timer started again with its enablement as found (disabled)" <<<"$LAST_OUT" && [ "$(hsh 'systemctl is-active beachhero-media-expiry.timer')" = active ] && [ "$(hsh 'systemctl is-enabled beachhero-media-expiry.timer' || true)" = disabled ] \
  && ! hsh "awk 'NR>$(seqline '--- S5' tail)' /var/log/rehearsal-seq.log | grep -Eq '^systemctl enable( --now)? beachhero-media-expiry.timer'" \
  && ok "abort: ... active again and still disabled (no enable)" || bad "abort: active-not-enabled success output: $(grep -i expiry <<<"$LAST_OUT" | tr '\n' ' ' | cut -c1-500)"
# 47e6320 (1): the supported operator pause ('media-expiry-mode.sh pause', which takes only the expiry lock, never the maintenance lock)
# during a deploy, before its give-back decides. The timer is active but not enabled, so the enablement check alone would give it back:
# only the hold record, read under the same expiry lock, keeps it stopped. The pause runs from a one-shot hook of the systemd stand-in.
op_pause_during_stop() { hsh 'cat >/var/lib/fakesd/on-stop-beachhero-media-expiry.timer' <<EOF
rm -f /var/lib/fakesd/on-stop-beachhero-media-expiry.timer
$1
echo "operator: media-expiry-mode.sh pause" >>/var/log/rehearsal-seq.log
/root/runbook/media-expiry-mode.sh pause >/var/log/mid-pause.log 2>&1
EOF
}
setapply; op_pause_during_stop "touch /var/lib/fakesd/beachhero-media-expiry.service.active"; seqmark M1
expect_refused "abort: pause 1: media-expiry-mode.sh pause during the deploy's stop, then the attempt aborts (mode apply)" "beachhero-media-expiry.service is active .*SAFE ABORT, nothing installed or switched" deploy_wait2
grep -q "media-expiry before the deploy: timer disabled/active" <<<"$LAST_OUT" && grep -q "note: beachhero-media-expiry.timer stays stopped: the expiry hold is in place (held by the operator (media-expiry-mode.sh pause)" <<<"$LAST_OUT" \
  && ! grep -q "beachhero-media-expiry.timer started again" <<<"$LAST_OUT" && nomigrate_since M1 \
  && hsh 'grep -q "INCOMPLETE: scheduled starts are blocked .*beachhero-media-expiry.service is still active after 2s: a run that started before the pause may still be in flight" /var/log/mid-pause.log && ! grep -q "paused:" /var/log/mid-pause.log' \
  && ok "abort: ... the abort's give-back saw the pause under the expiry lock and kept it; the pause reports INCOMPLETE (the run in flight is still active, not interrupted)" || bad "abort: pause 1 output: $(grep -i expiry <<<"$LAST_OUT" | tr '\n' ' ' | cut -c1-700) / $(hsh 'cat /var/log/mid-pause.log' | tr '\n' ' ' | cut -c1-300)"
expiry_kept_off "after pause 1 (aborted attempt)" M1 dry-run
hsh 'rm -f /var/lib/fakesd/beachhero-media-expiry.service.active'   # the run in flight ends by itself
expect_ok "abort: ... pause again once the run in flight has ended: complete" "paused: disabled and inactive, beachhero-media-expiry.service inactive \(no run in flight\)" rb media-expiry-mode.sh pause
expect_ok "abort: ... resume restores the enablement found by the pause (start only)" "resumed \(disabled/active, mode dry-run\)" rb media-expiry-mode.sh resume
setapply; op_pause_during_stop ""; seqmark M2
expect_ok "abort: pause 2: media-expiry-mode.sh pause during the deploy's stop, then the deploy completes (mode apply)" "deployed and healthy: $H1" deploy $H1
grep -q "note: beachhero-media-expiry.timer stays stopped: the expiry hold is in place (held by the operator (media-expiry-mode.sh pause)" <<<"$LAST_OUT" && grep -q "WARNINGS: .*beachhero-media-expiry.timer held" <<<"$LAST_OUT" \
  && ! grep -q "beachhero-media-expiry.timer started again" <<<"$LAST_OUT" && hsh 'grep -q "paused: disabled and inactive" /var/log/mid-pause.log' \
  && ok "abort: ... the successful deploy saw the pause under the expiry lock, kept it and named it in WARNINGS" || bad "abort: pause 2 output: $(grep -iE 'expiry|WARNINGS' <<<"$LAST_OUT" | tr '\n' ' ' | cut -c1-700)"
expiry_kept_off "after pause 2 (successful deploy)" M2 dry-run
expect_ok "abort: ... resume" "resumed \(disabled/active, mode dry-run\)" rb media-expiry-mode.sh resume
# 47e6320 (1): the LATE pause: launched while the deploy is already giving the timer back (inside its start, under the expiry lock). The
# pause waits for the lock and lands after the give-back, on abort and on success; nothing starts the timer after it.
op_pause_during_start() { hsh 'cat >/var/lib/fakesd/before-start-beachhero-media-expiry.timer' <<'EOF'
echo "operator: media-expiry-mode.sh pause launched" >>/var/log/rehearsal-seq.log
: >/var/log/late-pause.log
( exec 3>&- 4>&- 5>&- 6>&- 7>&- 8>&- 9>&-; exec env BH_EXPIRY_WAIT=3 /root/runbook/media-expiry-mode.sh pause ) </dev/null >/var/log/late-pause.log 2>&1 &
sleep 2
if [ -s /var/log/late-pause.log ]; then echo "operator: pause did NOT wait" >>/var/log/rehearsal-seq.log; else echo "operator: pause waiting for the expiry lock" >>/var/log/rehearsal-seq.log; fi
EOF
}
wait_pause() { local i; for i in $(seq 1 60); do hsh 'grep -qE "paused:|FAIL|INCOMPLETE" /var/log/late-pause.log' && return 0; sleep 1; done; return 1; }
late_pause_landed() {   # seqmark [expected pause result]: the pause waited for the give-back, then disabled and stopped the timer; nothing started it afterwards
  local n r=${2:-paused: disabled and inactive}; n=$(seqline "--- $1" tail)
  hsh "awk 'NR>$n' /var/log/rehearsal-seq.log >/tmp/seq.$1; grep -q '^operator: pause waiting for the expiry lock' /tmp/seq.$1 \
    && s=\$(grep -nE '^systemctl (start|enable)( --now)? beachhero-media-expiry.timer' /tmp/seq.$1 | tail -1 | cut -d: -f1) \
    && d=\$(grep -n '^systemctl disable --now beachhero-media-expiry.timer' /tmp/seq.$1 | tail -1 | cut -d: -f1) \
    && [ -n \"\$s\" ] && [ -n \"\$d\" ] && [ \"\$s\" -lt \"\$d\" ] \
    && grep -q '$r' /var/log/late-pause.log && grep -q '^held by the operator (media-expiry-mode.sh pause) at .*: operator pause' $EXPHELD" \
    && [ "$(tstate)" = disabled/inactive ] && mode_is dry-run
}
hsh 'systemctl enable beachhero-media-expiry.timer'; setapply
op_pause_during_start; hsh 'echo "touch /var/lib/fakesd/beachhero-media-expiry.service.active" >/var/lib/fakesd/on-stop-beachhero-media-expiry.timer'; seqmark L1
expect_refused "abort: late pause 1: pause launched while an aborting deploy gives the timer back (mode apply)" "beachhero-media-expiry.service is active .*SAFE ABORT, nothing installed or switched" deploy_wait2
grep -q "note: beachhero-media-expiry.timer started again (this attempt stopped it while it was active)" <<<"$LAST_OUT" && nomigrate_since L1 && ok "abort: ... the abort gave back the timer it stopped (the pause was launched inside that start)" || bad "abort: late pause 1 output: $(grep -i expiry <<<"$LAST_OUT" | tr '\n' ' ' | cut -c1-600)"
wait_pause; check "abort: ... the late pause waited for the expiry lock and landed after the give-back: disabled and inactive, mode dry-run, hold record (operator pause), no start after it; INCOMPLETE while the run in flight is still active" late_pause_landed L1 "INCOMPLETE: scheduled starts are blocked .*may still be in flight"
hsh 'rm -f /var/lib/fakesd/beachhero-media-expiry.service.active'   # the run in flight ends by itself
expect_ok "abort: ... pause again once the run in flight has ended: complete" "paused: disabled and inactive, beachhero-media-expiry.service inactive \(no run in flight\)" rb media-expiry-mode.sh pause
expect_ok "abort: ... resume" "resumed \(enabled/active, mode dry-run\)" rb media-expiry-mode.sh resume
setapply; op_pause_during_start; seqmark L2
expect_ok "abort: late pause 2: pause launched while a successful deploy gives the timer back (mode apply)" "deployed and healthy: $H1" deploy $H1
wait_pause; check "abort: ... the late pause waited for the expiry lock and landed after the give-back: disabled and inactive, mode dry-run, hold record (operator pause), no start after it" late_pause_landed L2
expect_ok "abort: ... resume" "resumed \(enabled/active, mode dry-run\)" rb media-expiry-mode.sh resume
# the supported pause and its locks
seqmark PL
expect_refused "abort: pause refused while another expiry change holds the expiry lock" "FAIL: another expiry change holds" on_host env BH_EXP_LOCK_WAIT=1 flock /run/beachhero-expiry.lock /root/runbook/media-expiry-mode.sh pause
! held_rec && [ "$(tstate)" = enabled/active ] && ok "abort: ... nothing changed (no record, timer enabled and active)" || bad "abort: refused pause changed something: $(tstate)"
setapply
expect_ok "abort: pause works while another task holds the maintenance lock (as during a deploy, HOLD or restore)" "paused: disabled and inactive, beachhero-media-expiry.service inactive \(no run in flight\), every future run blocked from deleting" on_host flock /run/beachhero-maintenance.lock /root/runbook/media-expiry-mode.sh pause
grep -q "expiry hold: durable: every FUTURE expiry run is blocked from deleting (mode dry-run, lowered from apply" <<<"$LAST_OUT" && held_rec && mode_is dry-run && ok "abort: ... the pause is durable: record, mode lowered from apply and verified" || bad "abort: pause output: $(tr '\n' ' ' <<<"$LAST_OUT" | cut -c1-500)"
setapply
expect_refused "abort: resume after a pause is refused while the mode is apply" "REFUSED: the mode is apply" rb media-expiry-mode.sh resume
hsh "sed -i '/^BEACHHERO_MEDIA_EXPIRY=/d' /etc/beachhero/media-sweep.env"
expect_ok "abort: resume after a pause enables and starts the timer (mode unset = dry-run)" "resumed \(enabled/active, mode unset" rb media-expiry-mode.sh resume
# 47e6320 (2): a deploy HOLD whose timer disable FAILS: deleting runs stay blocked by the mode, across the gate repair, a modeled boot and
# the retry; the retry re-asserts the hold (now disabling the timer) and a boot after it does not start the timer
setapply; fault disable beachhero-media-expiry.timer
hsh 'echo "chown postgres /etc/pgbackrest/pgbackrest.conf" >/var/lib/fakesd/on-daemon-reload'; seqmark F1
expect_refused "abort: failed disable 1: HOLD with the timer disable failing once (mode apply)" "^HOLD: the startup gate closed for a safety reason" deploy $H1
grep -q "expiry hold: WARNING: beachhero-media-expiry.timer could NOT be verified disabled and stopped (is-enabled: enabled" <<<"$LAST_OUT" && grep -q "expiry hold: durable: every FUTURE expiry run is blocked from deleting (mode dry-run, lowered from apply" <<<"$LAST_OUT" \
  && grep -q "whether or not systemd disabled the timer" <<<"$LAST_OUT" && [ "$(tstate)" = enabled/inactive ] && mode_is dry-run && held_rec \
  && ok "abort: ... the failed disable is reported; the hold is still durable (mode lowered to dry-run and verified, record in place)" || bad "abort: failed disable 1 HOLD: $(grep -i expiry <<<"$LAST_OUT" | tr '\n' ' ' | cut -c1-700) $(tstate)"
hsh 'chown root /etc/pgbackrest/pgbackrest.conf'
expect_ok "abort: failed disable 1: gate repaired" "gate open" on_host /usr/local/sbin/beachhero-restore-proof gate-check
X0=$(expired_runs); seqmark F1B; fakeboot
check "abort: failed disable 1: modeled boot after the gate repair, before the retry: the still-enabled timer starts, and its run is a nondeleting dry run" bash -c "
  [ \"\$(docker exec $C systemctl is-active beachhero-media-expiry.timer)\" = active ] && docker exec $C systemctl start beachhero-media-expiry.service \
  && docker exec $C tail -4 /var/log/fakejournal/beachhero-media-expiry.service | grep -q 'Media expiry dry run (BEACHHERO_MEDIA_EXPIRY=dry-run)' \
  && [ \"\$(docker exec $C sh -c 'grep -c \" Expired \" /var/log/fakejournal/beachhero-media-expiry.service || true')\" = '$X0' ]"
expect_refused "abort: failed disable 1: approved apply stays refused while held" "REFUSED: the expiry hold is in place" approved rb media-expiry-mode.sh apply
seqmark F1R
expect_ok "abort: failed disable 1: the retry (the disable now succeeds) completes" "deployed and healthy: $H1" deploy $H1
grep -q "re-asserting it" <<<"$LAST_OUT" && grep -q "expiry hold: beachhero-media-expiry.timer disabled and inactive (verified" <<<"$LAST_OUT" && grep -q "note: beachhero-media-expiry.timer stays stopped: the expiry hold is in place" <<<"$LAST_OUT" \
  && ok "abort: ... the retry re-asserted the hold and disabled the timer this time" || bad "abort: failed disable 1 retry: $(grep -i expiry <<<"$LAST_OUT" | tr '\n' ' ' | cut -c1-700)"
expiry_kept_off "failed disable 1: after the retry" F1R dry-run
seqmark F1C; fakeboot
check "abort: failed disable 1: modeled boot after the retry: the expiry timer stays disabled and inactive, never started" bash -c "
  [ \"\$(docker exec $C systemctl is-enabled beachhero-media-expiry.timer || true)\" = disabled ] && [ \"\$(docker exec $C systemctl is-active beachhero-media-expiry.timer || true)\" = inactive ] \
  && ! docker exec $C sh -c \"awk 'NR>$(seqline '--- F1C' tail)' /var/log/rehearsal-seq.log | grep -q 'start beachhero-media-expiry.timer'\""
expect_ok "abort: failed disable 1: resume" "resumed \(enabled/active, mode dry-run\)" rb media-expiry-mode.sh resume
# the disable keeps failing: the retry still completes (the hold is durable without it); a boot starts the enabled timer, but only for dry runs
setapply; fault disable beachhero-media-expiry.timer always
hsh 'echo "chown postgres /etc/pgbackrest/pgbackrest.conf" >/var/lib/fakesd/on-daemon-reload'; seqmark F2
expect_refused "abort: failed disable 2: HOLD with the timer disable always failing (mode apply)" "^HOLD: the startup gate closed for a safety reason" deploy $H1
grep -q "expiry hold: WARNING" <<<"$LAST_OUT" && grep -q "expiry hold: durable" <<<"$LAST_OUT" && mode_is dry-run && held_rec && ok "abort: ... durable hold despite the failed disable" || bad "abort: failed disable 2 HOLD: $(grep -i expiry <<<"$LAST_OUT" | tr '\n' ' ' | cut -c1-600)"
hsh 'chown root /etc/pgbackrest/pgbackrest.conf'
expect_ok "abort: failed disable 2: the retry completes although the disable still fails" "deployed and healthy: $H1" deploy $H1
grep -q "re-asserting it" <<<"$LAST_OUT" && grep -q "expiry hold: WARNING" <<<"$LAST_OUT" && grep -q "expiry hold: durable" <<<"$LAST_OUT" && grep -q "WARNINGS: .*beachhero-media-expiry.timer held" <<<"$LAST_OUT" && [ "$(tstate)" = enabled/inactive ] \
  && ok "abort: ... re-asserted (durable, disable warned), the deploy did not start the timer" || bad "abort: failed disable 2 retry: $(grep -iE 'expiry|WARNINGS' <<<"$LAST_OUT" | tr '\n' ' ' | cut -c1-700) $(tstate)"
X0=$(expired_runs); fakeboot
check "abort: failed disable 2: modeled boot: the enabled timer starts, its run is a nondeleting dry run (deletion blocked by the mode)" bash -c "
  [ \"\$(docker exec $C systemctl is-active beachhero-media-expiry.timer)\" = active ] && docker exec $C systemctl start beachhero-media-expiry.service \
  && docker exec $C tail -4 /var/log/fakejournal/beachhero-media-expiry.service | grep -q 'Media expiry dry run (BEACHHERO_MEDIA_EXPIRY=dry-run)' \
  && [ \"\$(docker exec $C sh -c 'grep -c \" Expired \" /var/log/fakejournal/beachhero-media-expiry.service || true')\" = '$X0' ]"
expect_refused "abort: failed disable 2: approved apply stays refused while held" "REFUSED: the expiry hold is in place" approved rb media-expiry-mode.sh apply
nofault disable beachhero-media-expiry.timer
expect_ok "abort: failed disable 2: resume once systemd works" "resumed \(enabled/active, mode dry-run\)" rb media-expiry-mode.sh resume
# the non-deleting mode cannot be written (modeled: sed -i on media-sweep.env fails): no durable hold is claimed, the HOLD names the first
# step, and a retry refuses (SAFE ABORT) until the mode is verified non-deleting; the disabled timer and the closed gate keep expiry off
hsh 'cat >/usr/local/bin/sed <<"EOF"
#!/bin/bash
if [ -e /var/lib/fakesd/fail-mode-write ]; then i=0; f=0; for x in "$@"; do case $x in -i|-i*) i=1;; /etc/beachhero/media-sweep.env) f=1;; esac; done
  [ $i$f != 11 ] || { echo "sed: cannot rename /etc/beachhero/media-sweep.env: Read-only file system (injected fault)" >&2; exit 4; }; fi
exec /usr/bin/sed "$@"
EOF
chmod 0755 /usr/local/bin/sed'
setapply; hsh 'touch /var/lib/fakesd/fail-mode-write; echo "chown postgres /etc/pgbackrest/pgbackrest.conf" >/var/lib/fakesd/on-daemon-reload'; seqmark F3
expect_refused "abort: mode write fails: HOLD while the expiry mode cannot be lowered (mode apply)" "^HOLD: the startup gate closed for a safety reason" deploy $H1
grep -q "expiry hold: FAILED: deleting runs are NOT verified blocked" <<<"$LAST_OUT" && grep -q "This is NOT a durable hold" <<<"$LAST_OUT" && grep -q "the expiry hold is NOT durable" <<<"$LAST_OUT" && grep -q "FIRST make deletion verifiably off" <<<"$LAST_OUT" \
  && ! grep -q "expiry hold: durable" <<<"$LAST_OUT" && [ "$(tstate)" = disabled/inactive ] && mode_is apply \
  && ok "abort: ... no durable hold is claimed and the HOLD names the first step; the timer is disabled and stopped" || bad "abort: mode write HOLD: $(grep -iE 'expiry|FIRST' <<<"$LAST_OUT" | tr '\n' ' ' | cut -c1-800) $(tstate)"
expect_refused "abort: mode write fails: the expiry service cannot run while the gate is closed" "control process exited" on_host systemctl start beachhero-media-expiry.service
hsh 'chown root /etc/pgbackrest/pgbackrest.conf'   # against the printed advice: the retry must still refuse
seqmark F3R
expect_refused "abort: mode write fails: a retry while deletion is not verified blocked" "FAILED: the expiry hold could not be verified \(above\): SAFE ABORT, nothing stopped, installed or switched" deploy $H1
nomigrate_since F3R && nostart_since F3R && [ "$(tstate)" = disabled/inactive ] && held_rec && ok "abort: ... SAFE ABORT before anything was stopped: no migration, no timer start, timer disabled and inactive, record kept" || bad "abort: mode write retry: $(tstate)"
expect_refused "abort: mode write fails: approved apply refused while held, named an INCOMPLETE hold (mode apply), never 'deletion stays off'" "REFUSED: the expiry hold record is in place \(.*\) but INCOMPLETE: deleting runs are NOT verified blocked \(mode apply \(deleting runs selected\), read under the expiry lock; beachhero-media-expiry.timer is-enabled disabled, is-active inactive: disabled and inactive, but a manual start may DELETE\)\. This command changed nothing: deletion is already selected" approved rb media-expiry-mode.sh apply
grep -q 'deletion stays off' <<<"$LAST_OUT" && bad "abort: mode write fails: the refused apply still says deletion stays off" || ok "abort: ... the refused apply makes no non-deleting claim"
hsh 'rm -f /var/lib/fakesd/fail-mode-write /usr/local/bin/sed'
expect_ok "abort: mode write fixed: the printed first step (dry-run)" "BEACHHERO_MEDIA_EXPIRY=dry-run" rb media-expiry-mode.sh dry-run
seqmark F3S
expect_ok "abort: mode write fixed: the retry completes" "deployed and healthy: $H1" deploy $H1
grep -q "expiry hold: durable" <<<"$LAST_OUT" && grep -q "note: beachhero-media-expiry.timer stays stopped: the expiry hold is in place" <<<"$LAST_OUT" && ok "abort: ... the re-asserted hold is durable now, the timer stays held" || bad "abort: mode write fixed retry: $(grep -i expiry <<<"$LAST_OUT" | tr '\n' ' ' | cut -c1-600)"
expiry_kept_off "mode write fixed: after the retry" F3S dry-run
expect_ok "abort: mode write fixed: resume" "resumed \(enabled/active, mode dry-run\)" rb media-expiry-mode.sh resume
# 2efc970: a run already in flight keeps the mode it started with. A calendar catch-up run (Persistent=true) dispatched while the deploy gives
# the timer back reads mode apply; the supported pause launched at that moment waits for the expiry lock, blocks every future start, then
# waits for the run (never interrupts it) and reports INCOMPLETE while it is still active: on success, safe abort and automatic rollback.
# The in-flight run is a marker only: no expiry worker runs and nothing is deleted.
op_pause_catchup() { hsh 'cat >/var/lib/fakesd/before-start-beachhero-media-expiry.timer' <<'EOF'
echo "operator: media-expiry-mode.sh pause launched" >>/var/log/rehearsal-seq.log
: >/var/log/catchup-pause.log
( exec 3>&- 4>&- 5>&- 6>&- 7>&- 8>&- 9>&-; BH_EXPIRY_WAIT=3 /root/runbook/media-expiry-mode.sh pause; echo "pause exit=$?" ) </dev/null >/var/log/catchup-pause.log 2>&1 &
sleep 2
if [ -s /var/log/catchup-pause.log ]; then echo "operator: pause did NOT wait" >>/var/log/rehearsal-seq.log; else echo "operator: pause waiting for the expiry lock" >>/var/log/rehearsal-seq.log; fi
sed -n 's/^BEACHHERO_MEDIA_EXPIRY=//p' /etc/beachhero/media-sweep.env | tail -1 >/var/log/catchup-mode
touch /var/lib/fakesd/beachhero-media-expiry.service.active
echo "timer: catch-up run dispatched, in flight with mode $(cat /var/log/catchup-mode) (marker only)" >>/var/log/rehearsal-seq.log
EOF
}
catchup_incomplete() {   # seqmark: the pause landed after the give-back, blocked future starts, and reported the run in flight as INCOMPLETE (exit 3)
  local i n; n=$(seqline "--- $1" tail)
  for i in $(seq 1 60); do hsh 'grep -q "^pause exit=" /var/log/catchup-pause.log' && break; sleep 1; done
  hsh "awk 'NR>$n' /var/log/rehearsal-seq.log | grep -q '^operator: pause waiting for the expiry lock'" \
    && hsh 'grep -qx apply /var/log/catchup-mode && grep -q "INCOMPLETE: scheduled starts are blocked (beachhero-media-expiry.timer disabled and inactive, mode dry-run, hold record .*), but beachhero-media-expiry.service is still active after 3s: a run that started before the pause may still be in flight with the mode it started with and may still delete. It was not interrupted. Do not report expiry as paused yet" /var/log/catchup-pause.log && grep -qx "pause exit=3" /var/log/catchup-pause.log && ! grep -q "paused:" /var/log/catchup-pause.log && grep -q "expiry hold: NOTE: beachhero-media-expiry.service is active" /var/log/catchup-pause.log' \
    && held_rec && hsh "grep -q '^held by the operator (media-expiry-mode.sh pause) at .*: operator pause' $EXPHELD" && [ "$(tstate)" = disabled/inactive ] && mode_is dry-run \
    && [ "$(hsh 'systemctl is-active beachhero-media-expiry.service' || true)" = active ]
}
expired_runs() { hsh 'grep -c "Expired [0-9]* item" /var/log/fakejournal/beachhero-media-expiry.service || true'; }
catchup_case() {   # label seqmark scenario-check-regex deploy-command...
  local l=$1 m=$2 re=$3; shift 3
  hsh 'rm -f /var/log/catchup-pause.log /var/log/catchup-mode'; setapply; [ "$(tstate)" = enabled/active ] || bad "abort: $l: start state $(tstate)"
  op_pause_catchup; seqmark "$m"; x0=$(expired_runs)
  if out=$("$@" 2>&1); then rc=0; else rc=$?; fi; LAST_OUT=$out
  grep -qE -- "$re" <<<"$out" && ok "abort: $l: $(grep -m1 -oE -- "$re.*" <<<"$out" | cut -c1-150)" || bad "abort: $l: $(tr '\n' ' ' <<<"$out" | cut -c1-500)"
  check "abort: ... $l: the catch-up run read apply; the pause waited, blocked every future start (record, timer disabled and inactive, mode dry-run) and reports INCOMPLETE, exit 3, while the run is active (not interrupted)" catchup_incomplete "$m"
  [ "$(expired_runs)" = "$x0" ] && ok "abort: ... $l: no run in mode apply was started (the in-flight run is a marker; only dry-run inventories ran)" || bad "abort: $l: apply-mode expiry runs $x0 -> $(expired_runs)"
  hsh 'rm -f /var/lib/fakesd/before-start-beachhero-media-expiry.timer /var/lib/fakesd/beachhero-media-expiry.service.active'   # (hook unused if no give-back) the run in flight ends by itself
  expect_ok "abort: ... $l: pause again once the run has ended: complete" "paused: disabled and inactive, beachhero-media-expiry.service inactive \(no run in flight\), every future run blocked from deleting" rb media-expiry-mode.sh pause
  expect_ok "abort: ... $l: resume (explicit)" "resumed \(enabled/active, mode dry-run\)" rb media-expiry-mode.sh resume
}
catchup_case "in-flight catch-up 1: successful deploy" C1 "deployed and healthy: $H1" deploy $H1
# safe abort that keeps the gate open (a configuration owner change would close the installed gate, and a closed gate keeps the
# timer stopped, so no give-back and no catch-up): the deploy's stop finds an expiry run that does not finish within its wait
hsh 'echo "touch /var/lib/fakesd/beachhero-media-expiry.service.active" >/var/lib/fakesd/on-stop-beachhero-media-expiry.timer'
catchup_case "in-flight catch-up 2: safe abort" C2 "beachhero-media-expiry.service is active .*SAFE ABORT, nothing installed or switched" deploy_wait2
fault restart beachhero.service
catchup_case "in-flight catch-up 3: automatic rollback" C3 "rolled back to /opt/beachhero/releases/" deploy $H1
# unknown-state control: systemd gives no verifiable answer for the service: never taken as stopped
setapply; fault is-active beachhero-media-expiry.service always
expect_refused "abort: pause while the expiry service state is unknown: INCOMPLETE, exit 3" "INCOMPLETE: scheduled starts are blocked .*but the state of beachhero-media-expiry.service is unknown .*an existing run may still be in flight" on_host env BH_EXPIRY_WAIT=2 /root/runbook/media-expiry-mode.sh pause
grep -q "expiry hold: NOTE: beachhero-media-expiry.service is unknown" <<<"$LAST_OUT" && ! grep -q "paused:" <<<"$LAST_OUT" && held_rec && [ "$(tstate)" = disabled/inactive ] && mode_is dry-run \
  && [ "$(hsh 'BH_EXPIRY_WAIT=1 /root/runbook/media-expiry-mode.sh pause >/dev/null 2>&1; echo $?' 2>/dev/null)" = 3 ] \
  && ok "abort: ... future starts blocked (record, timer disabled and inactive, mode dry-run), never reported paused, exit 3" || bad "abort: unknown-state pause: $(tr '\n' ' ' <<<"$LAST_OUT" | cut -c1-500)"
nofault is-active beachhero-media-expiry.service
expect_ok "abort: ... once systemd answers inactive, pause completes" "paused: disabled and inactive, beachhero-media-expiry.service inactive \(no run in flight\)" rb media-expiry-mode.sh pause
expect_ok "abort: ... resume" "resumed \(enabled/active, mode dry-run\)" rb media-expiry-mode.sh resume
# control: a run that ends within the wait gives a complete pause
setapply; hsh 'touch /var/lib/fakesd/beachhero-media-expiry.service.active; (sleep 3; rm -f /var/lib/fakesd/beachhero-media-expiry.service.active) </dev/null >/dev/null 2>&1 &'
expect_ok "abort: pause while a run is in flight that ends within the wait: it waits, then completes" "paused: disabled and inactive, beachhero-media-expiry.service inactive \(no run in flight\)" on_host env BH_EXPIRY_WAIT=20 /root/runbook/media-expiry-mode.sh pause
grep -q "waiting up to 20s for beachhero-media-expiry.service to finish the run in flight (it is not interrupted)" <<<"$LAST_OUT" && ok "abort: ... it waited for the run (not interrupted)" || bad "abort: wait control: $(tr '\n' ' ' <<<"$LAST_OUT" | cut -c1-400)"
expect_ok "abort: ... resume" "resumed \(enabled/active, mode dry-run\)" rb media-expiry-mode.sh resume
check "abort: after the retries: $H1 current, app restarts, every timer enabled and active, gate open" bash -c "
  [ \"\$(docker exec $C readlink -f /opt/beachhero/current)\" != $OLDREL ] && docker exec $C systemctl restart beachhero && docker exec $C systemctl is-active --quiet beachhero \
  && for t in beachhero-media-expiry beachhero-media-sweep beachhero-draft-expiry beachhero-media-space; do [ \"\$(docker exec $C systemctl is-enabled \$t.timer)\" = enabled ] && [ \"\$(docker exec $C systemctl is-active \$t.timer)\" = active ] || exit 1; done \
  && docker exec $C /usr/local/sbin/beachhero-restore-proof gate-check >/dev/null"
seqmark BOOT2; fakeboot
check "abort: boot model control: the same modeled boot starts an enabled expiry timer (so the HOLD boot result above is not vacuous)" bash -c "
  [ \"\$(docker exec $C systemctl is-active beachhero-media-expiry.timer)\" = active ] && docker exec $C sh -c \"awk 'NR>$(seqline '--- BOOT2' tail)' /var/log/rehearsal-seq.log | grep -q '^systemctl start beachhero-media-expiry.timer'\""
docker rm -f "$C" >/dev/null

pause_matrix
finish
