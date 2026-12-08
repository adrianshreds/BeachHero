#!/usr/bin/env bash
# Shared settings for the BeachHero VPS runbook scripts. No secrets here.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
BH_USER=${BH_USER:-beachhero}
BH_HOME=/opt/beachhero
BH_DATA=/var/lib/beachhero
BH_MEDIA=$BH_DATA/media
BH_ETC=/etc/beachhero
BH_DOMAIN=${BH_DOMAIN:-beachhero.app}
BH_PORT=${BH_PORT:-3000}
BH_DB=${BH_DB:-beachhero}
need_root() { [ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }; }
log() { printf '\n== %s\n' "$*"; }
# Release success contract (the forward switch of 60-deploy.sh, its automatic fallback, rollback.sh's target and its return). A release
# is reported running and healthy only when ALL of these were observed for the release wanted:
#   1. link_release: the switch of $BH_HOME/current succeeded and current resolves to exactly that release;
#   2. start_release: systemctl restart beachhero exited 0;
#   3. the app's running main process (systemd MainPID) was started from that release: its working directory (WorkingDirectory=
#      $BH_HOME/current/apps/web, resolved by the kernel at start) names the release it really runs, even after the link moves;
#   4. every listener on $BH_PORT is that main process or one of its children (ss -ltnp, as root), so a stale or foreign process that
#      still holds the port cannot answer for it;
#   5. a complete HTTP probe as the proxy asks (proxy.ts answers 403 without a valid ingress key and client IP): curl exits 0 (a cut or
#      stalled response is a failure, whatever status code it printed) and the status is 200. Every probe is bounded (BH_HEALTH_TIMEOUT s,
#      default 5) and so is the wait: at most BH_HEALTH_TRIES rounds 2 s apart (default 30 for a rollback, 40 for a deploy), then it gives up.
# A failed step is not followed by the next one (a link that did not switch is not restarted). switch_state prints what was observed.
link_release() {   # <release dir>
  SW_WANT=$(readlink -f "$1"); SW_STEP=link; SW_RESTART=not-run; SW_SERVING=not-checked; SW_PID=""; SW_LISTENER=not-checked; HEALTH_LAST=none; HEALTH_CURL=none
  if ! { ln -sfn "$SW_WANT" $BH_HOME/current.new && mv -T $BH_HOME/current.new $BH_HOME/current; }; then
    rm -f $BH_HOME/current.new 2>/dev/null || true; SW_STEP="link switch failed"; return 1
  fi
  [ "$(readlink -f $BH_HOME/current)" = "$SW_WANT" ] || { SW_STEP="link does not name the release after the switch"; return 1; }
}
serving_check() {   # SW_PID: the app's main process; SW_SERVING: the release it runs from, or none/unreadable
  local d; SW_PID=$(systemctl show -p MainPID --value beachhero 2>/dev/null || true)
  case $SW_PID in ''|0|*[!0-9]*) SW_PID=""; SW_SERVING=none; return 0;; esac
  if d=$(readlink -f /proc/$SW_PID/cwd 2>/dev/null) && [ -n "$d" ]; then SW_SERVING=${d%/apps/web}; else SW_SERVING=unreadable; fi
}
listener_state() {   # <main pid>: "app" when every listener on $BH_PORT is that process or a descendant; else none, unreadable or foreign pid N (name)
  local out pids p q n
  out=$(ss -Hltnp "sport = :$BH_PORT" 2>/dev/null) || { echo unreadable; return 0; }
  pids=$(grep -oE 'pid=[0-9]+' <<<"$out" | cut -d= -f2 | sort -u || true)
  if [ -z "$pids" ]; then [ -z "$out" ] && echo none || echo unreadable; return 0; fi
  for p in $pids; do
    q=$p; n=0
    while [ "$q" != "$1" ] && [ "$q" -gt 1 ] 2>/dev/null && [ $n -lt 32 ]; do q=$(sed -n 's/^PPid:[[:space:]]*//p' /proc/$q/status 2>/dev/null || true); n=$((n + 1)); done
    [ "$q" = "$1" ] || { echo "foreign pid $p ($(cat /proc/$p/comm 2>/dev/null || echo gone))"; return 0; }
  done
  echo app
}
health_probe() {   # [nokey]: one complete, bounded probe: HEALTH_LAST = status code printed, HEALTH_CURL = curl exit
  local key h=(-H 'X-BeachHero-Client-IP: 127.0.0.1'); HEALTH_CURL=0
  if [ "${1:-}" = nokey ]; then h=(); else key=$(sed -n 's/^BEACHHERO_INGRESS_KEY=//p' $BH_ETC/ingress.env 2>/dev/null || true); h+=(-H "X-BeachHero-Ingress-Key: $key"); fi
  HEALTH_LAST=$(curl -s -o /dev/null --connect-timeout "${BH_HEALTH_TIMEOUT:-5}" --max-time "${BH_HEALTH_TIMEOUT:-5}" -w '%{http_code}' \
    "${h[@]}" -H "Host: $BH_DOMAIN" http://127.0.0.1:$BH_PORT/) || HEALTH_CURL=$?
}
start_release() {   # [rounds]: restart the app and verify it runs and serves $SW_WANT (set by link_release)
  local i n=${1:-${BH_HEALTH_TRIES:-30}}
  [[ $n =~ ^[0-9]{1,3}$ ]] && [ "$n" -ge 1 ] || n=30
  SW_STEP=restart; if systemctl restart beachhero; then SW_RESTART=0; else SW_RESTART=$?; fi
  if [ "$SW_RESTART" != 0 ]; then serving_check; [ -z "$SW_PID" ] || SW_LISTENER=$(listener_state "$SW_PID"); health_probe; SW_STEP="restart failed"; return 1; fi
  for i in $(seq 1 "$n"); do
    serving_check; SW_LISTENER=not-checked; HEALTH_LAST=none; HEALTH_CURL=none
    if [ "$SW_SERVING" != "$SW_WANT" ]; then SW_STEP="another release is running"
    else
      SW_LISTENER=$(listener_state "$SW_PID")
      if [ "$SW_LISTENER" != app ]; then SW_STEP="port $BH_PORT is not held by the app"
      else
        health_probe; [ "$HEALTH_CURL" = 0 ] && [ "$HEALTH_LAST" = 200 ] && { SW_STEP=verified; return 0; }
        SW_STEP="health probe failed"
      fi
    fi
    [ "$i" = "$n" ] || sleep 2
  done
  return 1
}
switch_state() {   # one line: what was observed for the release last wanted
  echo "observed: $SW_STEP; wanted $SW_WANT; current -> $(readlink -f $BH_HOME/current 2>/dev/null || echo missing); restart exit $SW_RESTART; app main process runs ${SW_SERVING}; last probe HTTP $HEALTH_LAST, curl exit $HEALTH_CURL; port $BH_PORT listener ${SW_LISTENER:-not-checked}"
}

# HERO-16 recovery interlock. Fixed paths, never taken from the environment (the HERO-16 rehearsal replaces only this block).
# >>> recovery interlock constants (BEGIN)
BH_PROOF=/usr/local/sbin/beachhero-restore-proof        # installed byte-identical from the release by 60-deploy.sh
BH_MARKER=/var/lib/beachhero/RESTORE-IN-PROGRESS         # written only by "$BH_PROOF begin" (restore-guard.sh on)
BH_LOCK=/run/beachhero-maintenance.lock
BH_PIN=/etc/beachhero/recovery-pin
BH_REOPEN=/var/lib/beachhero-recovery/reopen-pending      # written by "$BH_PROOF release", removed by restore-guard.sh off once every timer is verified
BH_STATE=/var/lib/beachhero-recovery                      # restore-proof.sh records (root 0700)
BH_PGBR_CONF=/etc/pgbackrest/pgbackrest.conf
# <<< recovery interlock constants (END)
# HERO-16 expiry hold. A deploy safety HOLD (startup gate closed, restore guard on, release without the expiry script) and the operator's
# 'media-expiry-mode.sh pause' write the hold record (root 0600; prior enablement and mode) and keep it until a verified
# 'media-expiry-mode.sh resume'. While it exists: every future run is blocked from deleting at the one point each run reads when it starts (the mode in
# $BH_EXP_ENV is lowered from apply to dry-run and verified; dry-run still writes the nondeleting inventory), 'apply' refuses, no deploy
# or restore release starts or enables the expiry timer, and a deploy re-asserts the hold before it stops anything. A run already in flight
# keeps the mode it started with: the hold reports it and 'pause' waits for it (never interrupts it). The record is never
# permission to start anything.
BH_EXP_HELD=/var/lib/beachhero-deploy/expiry-timer-held
BH_EXP_ENV=/etc/beachhero/media-sweep.env
# The expiry coordination lock (fd 8, separate from the maintenance lock so that a pause works while a deploy, HOLD or restore holds that
# one): 'media-expiry-mode.sh pause|resume|apply' and every automatic give-back of the expiry timer (60-deploy.sh on exit and on success,
# restore-guard.sh off) decide and act inside it, so a pause is either seen by the give-back or applied after it.
BH_EXP_LOCK=/run/beachhero-expiry.lock
exp_lock() {
  local w=${BH_EXP_LOCK_WAIT:-60}; [[ $w =~ ^[0-9]{1,3}$ ]] && w=$((10#$w)) || w=60
  exec 8>>"$BH_EXP_LOCK" || return 1
  flock -w "$w" -x 8 || { exec 8>&-; return 1; }
}
exp_unlock() { exec 8>&-; }
exp_held() { [ -e "$BH_EXP_HELD" ] || [ -L "$BH_EXP_HELD" ]; }
exp_mode() { sed -n 's/^BEACHHERO_MEDIA_EXPIRY=//p' "$BH_EXP_ENV" 2>/dev/null | tail -1; }
# exp_mode_verdict: the EFFECTIVE expiry mode, read fresh (call it under the expiry lock), separately from the hold record, the timer and the
# service. The same test restore-proof.sh uses for a quiesced expiry: a regular root file closed to group and others whose last
# BEACHHERO_MEDIA_EXPIRY assignment (leading blanks and blanks around = allowed, as systemd reads it) is dry-run, off or empty; no file at
# all is unset (= dry-run; the unit cannot start without it). A hold record alone NEVER makes a mode non-deleting.
# Returns 0 verified non-deleting, 1 apply (deleting runs selected), 2 not verified (a value that is none of those, a line systemd may read
# differently such as 'export BEACHHERO_MEDIA_EXPIRY=...', an unsafe or unreadable file). Sets EXP_MODE_V (dry-run|off|unset|apply|invalid|
# unsafe|unreadable), EXP_MODE_SHOW (for "mode reads '...'": an invalid value is shown only when it is a short plain word; the file holds a
# password) and EXP_MODE_TXT (one phrase for messages).
exp_mode_verdict() {
  local f=$BH_EXP_ENV c line last="" seen=0 odd=0 v
  local re='^[[:space:]]*BEACHHERO_MEDIA_EXPIRY[[:space:]]*=[[:space:]]*(.*)$' re2='(^|[^A-Za-z0-9_])BEACHHERO_MEDIA_EXPIRY[[:space:]]*='
  EXP_MODE_V=unreadable
  if [ ! -e "$f" ] && [ ! -L "$f" ]; then EXP_MODE_V=unset
  elif [ ! -f "$f" ] || [ -L "$f" ] || [ "$(stat -c %u "$f" 2>/dev/null)" != 0 ]; then EXP_MODE_V=unsafe
  else
    case "$(stat -c %A "$f" 2>/dev/null)" in
      "") ;;
      ?????w????|????????w?) EXP_MODE_V=unsafe;;
      *) if c=$(cat -- "$f" 2>/dev/null); then
           while IFS= read -r line; do
             [[ $line =~ ^[[:space:]]*# ]] && continue
             if [[ $line =~ $re ]]; then last=${BASH_REMATCH[1]}; seen=1; elif [[ $line =~ $re2 ]]; then odd=1; fi
           done <<<"$c"
           v=$(printf '%s' "$last" | sed -E "s/^[\"']//; s/[\"'][[:space:]]*\$//; s/[[:space:]]*\$//")
           if [ "$v" = apply ]; then EXP_MODE_V=apply
           elif [ $odd = 1 ]; then EXP_MODE_V=invalid
           elif [ $seen = 0 ] || [ -z "$last" ]; then EXP_MODE_V=unset
           else case $last in dry-run|off) EXP_MODE_V=$last;; *) EXP_MODE_V=invalid;; esac; fi
         fi;;
    esac
  fi
  EXP_MODE_SHOW=$EXP_MODE_V
  case $EXP_MODE_V in
    dry-run|off) EXP_MODE_TXT="$EXP_MODE_V (verified non-deleting)"; return 0;;
    unset) EXP_MODE_TXT="unset (= dry-run, verified non-deleting)"; return 0;;
    apply) EXP_MODE_TXT="apply (deleting runs selected)"; return 1;;
    invalid) if [ $odd = 0 ] && [[ $last =~ ^[A-Za-z0-9_-]{1,20}$ ]]; then EXP_MODE_SHOW=$last; else EXP_MODE_SHOW="an unrecognised BEACHHERO_MEDIA_EXPIRY line (not shown)"; fi
      EXP_MODE_TXT="'$EXP_MODE_SHOW', not dry-run, off or unset (NOT verified non-deleting)";;
    unsafe) EXP_MODE_SHOW="unsafe file"; EXP_MODE_TXT="unverifiable: $f is not a regular root file closed to group and others (NOT verified non-deleting)";;
    *) EXP_MODE_SHOW=unreadable; EXP_MODE_TXT="unreadable: $f could not be read (NOT verified non-deleting)";;
  esac
  return 2
}
# exp_first_run: what the next expiry run really is, from the verdict just read (EXP_MODE_V, verified non-deleting): dry-run or unset runs the
# dry-run inventory; off runs only an overdue check (no deletion, no inventory), so apply first needs the dry-run setting and an inventory.
exp_first_run() { if [ "$EXP_MODE_V" = off ]; then printf "in mode off: an overdue check only, NOT a dry-run inventory (no deletion). For the inventory that apply needs: media-expiry-mode.sh dry-run first, review the next run's journal, then media-expiry-mode.sh apply if wanted"
  else printf "a DRY RUN. Review its journal, then media-expiry-mode.sh apply if wanted"; fi; }
# exp_resume_note: on an install without the restore proof (HERO-16 not deployed) 'media-expiry-mode.sh resume' refuses, so every message that
# names resume says so there (nothing else changes: the hold stays until 60-deploy.sh installs the proof and a resume is verified).
exp_resume_note() { [ -x "$BH_PROOF" ] || printf ' (NOT available on this install: resume refuses until 60-deploy.sh installs %s; until then the hold stays)' "$BH_PROOF"; }
# exp_svc_state: the expiry SERVICE state as systemd really reports it (a run in flight keeps the mode it started with: the hold and a
# stopped timer only block FUTURE runs). Prints inactive|failed (no run in flight), active|activating|deactivating|reloading|refreshing
# (a run in flight), or unknown (no verifiable answer; never taken as stopped).
# exp_svc_state [DEADLINE]: one read, and further reads one second apart only while the clock (epoch seconds) is before DEADLINE
# (default: now + 2, i.e. up to three reads). Every caller that waits passes its one deadline, so retries never extend a wait.
# The deadline bounds the RETRIES (no new read starts after it); it does not cut short one slow systemctl call already running (a manager
# that answers after 3 s ends a 1 s budget after about 3 s), and the expiry lock has its own wait (BH_EXP_LOCK_WAIT, default 60 s).
exp_svc_state() {
  local out rc dl=${1:-$(( $(date +%s) + 2 ))}
  while :; do
    rc=0; out=$(systemctl is-active beachhero-media-expiry.service 2>/dev/null) || rc=$?
    case "$out" in
      active) [ $rc = 0 ] && { echo active; return 0; };;
      inactive|failed) [ $rc != 0 ] && { echo "$out"; return 0; };;
      activating|deactivating|reloading|refreshing) echo "$out"; return 0;;
    esac
    [ "$(date +%s)" -lt "$dl" ] || break
    sleep 1
  done
  echo unknown
}
# exp_svc_settle SECONDS: wait (never interrupt: a run stopped half way can leave partial state) until the expiry service is verified
# inactive or failed, within ONE elapsed-time budget of SECONDS (checks and unknown-answer retries together). Sets EXP_SVC to the last
# state. Returns 0 when no run is in flight, 1 when one still is, 2 when the state is unknown.
exp_svc_settle() {
  local w=${1:-300} dl said=0; [[ $w =~ ^[0-9]{1,5}$ ]] && w=$((10#$w)) || w=300   # decimal: 08 is 8 s, not an octal error
  dl=$(( $(date +%s) + w ))
  while :; do
    EXP_SVC=$(exp_svc_state "$dl")
    case $EXP_SVC in inactive|failed) return 0;; esac
    [ "$(date +%s)" -lt "$dl" ] || break
    [ $said = 1 ] || { said=1; echo "waiting up to ${w}s for beachhero-media-expiry.service to finish the run in flight (it is not interrupted)"; }
    sleep 1
  done
  [ "$EXP_SVC" = unknown ] && return 2; return 1
}
# exp_hold_id: the identity of the hold record in place (its hold_id line), empty when there is none. A pause compares it after its wait:
# a resume removes the record and a later hold writes a new id, so an older pause can tell that its hold no longer applies.
exp_hold_id() { if [ -f "$BH_EXP_HELD" ] && [ ! -L "$BH_EXP_HELD" ]; then sed -n 's/^hold_id=//p' "$BH_EXP_HELD" 2>/dev/null | head -1 || true; fi; return 0; }
# exp_hold_enforce WHO REASON PRIOR-ENABLEMENT: put the expiry hold in place (call with exp_lock held) and print what was OBSERVED.
# Returns 0 only when the hold is durable: the record is in place and the mode is verified non-deleting. The timer is disabled and
# stopped as well when systemd allows it; a failed disable is reported, and deletion stays blocked by the mode while the record exists.
exp_hold_enforce() {
  local who=$1 why=$2 pe=${3:-unreadable} t=beachhero-media-expiry.timer rec=1 m m2 e a now
  now=$(date -u +%FT%TZ); m=$(exp_mode)
  if [ -f "$BH_EXP_HELD" ] && [ ! -L "$BH_EXP_HELD" ]; then
    # the first hold's prior enablement counts; a record written by hand is made root 0600 again, never discarded
    { chown root:root "$BH_EXP_HELD" && chmod 0600 "$BH_EXP_HELD" && printf 'also held by %s at %s: %s\n' "$who" "$now" "$why" >>"$BH_EXP_HELD" \
      && { grep -q '^hold_id=' "$BH_EXP_HELD" || printf 'hold_id=%s\n' "$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')" >>"$BH_EXP_HELD"; }; } 2>/dev/null || rec=0
  elif exp_held; then rec=0
  else
    { install -d -m 0700 -o root -g root "${BH_EXP_HELD%/*}" \
      && (umask 077; printf 'held by %s at %s: %s\nprior_enablement=%s\nprior_mode=%s\nhold_id=%s\n' "$who" "$now" "$why" "$pe" "${m:-unset}" "$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')" >"$BH_EXP_HELD.new") \
      && mv -f "$BH_EXP_HELD.new" "$BH_EXP_HELD"; } 2>/dev/null || rec=0
  fi
  [ $rec = 1 ] && [ -f "$BH_EXP_HELD" ] && [ ! -L "$BH_EXP_HELD" ] && [ "$(stat -c '%U %a' "$BH_EXP_HELD")" = "root 600" ] && grep -q '^prior_enablement=' "$BH_EXP_HELD" && grep -qE '^hold_id=[0-9a-f]{16}$' "$BH_EXP_HELD" || rec=0
  # the enforcement point: every expiry run reads the mode fresh; apply becomes dry-run (the nondeleting inventory still runs)
  [ "$m" != apply ] || sed -i 's/^BEACHHERO_MEDIA_EXPIRY=.*/BEACHHERO_MEDIA_EXPIRY=dry-run/' "$BH_EXP_ENV" 2>/dev/null || true
  # the mode is verified BEFORE anything is said about what a later start would do (the write above may have failed)
  local mv=0; exp_mode_verdict || mv=$?
  m2=$EXP_MODE_V; [ "$m2" != unset ] || m2="unset = dry-run"
  systemctl disable --now $t >/dev/null 2>&1 || true
  e=$(systemctl is-enabled $t 2>/dev/null || true); a=$(systemctl is-active $t 2>/dev/null || true)
  case "$e/$a" in
    disabled/inactive|disabled/failed) echo "expiry hold: $t disabled and inactive (verified; no boot starts it; it was $pe)";;
    not-found/*) echo "expiry hold: $t is not installed (systemd: not-found)";;
    *) if [ $mv = 0 ]; then
         echo "expiry hold: WARNING: $t could NOT be verified disabled and stopped (is-enabled: ${e:-no answer}, is-active: ${a:-no answer}): a reboot or a later start may run it, but only $([ "$EXP_MODE_V" = off ] && echo "as an overdue check (mode off: no deletion and no dry-run inventory)" || echo "as a dry run (nondeleting)") while the hold holds (mode $m2, verified just now)"
       else
         echo "expiry hold: WARNING: $t could NOT be verified disabled and stopped (is-enabled: ${e:-no answer}, is-active: ${a:-no answer}), AND the mode is NOT verified non-deleting (mode: $EXP_MODE_TXT): a reboot, a scheduled or a manual start may run it and it MAY DELETE"
       fi;;
  esac
  if [ $mv != 0 ]; then
    echo "expiry hold: FAILED: deleting runs are NOT verified blocked ($BH_EXP_ENV mode reads '$EXP_MODE_SHOW'). This is NOT a durable hold$([ $rec = 1 ] && echo ": the hold record $BH_EXP_HELD stays as an INCOMPLETE hold (it records the intent; it does not block deletion)"). Do not repair the startup gate, reboot or rerun a deploy until 'media-expiry-mode.sh dry-run' succeeds (then 'media-expiry-mode.sh pause')"
    return 1
  fi
  if [ $rec = 0 ]; then
    echo "expiry hold: FAILED: the hold record $BH_EXP_HELD could not be written or verified (root 0600). This is NOT a durable hold: deleting runs are blocked now only by the mode ($m2), which 'apply' could turn back without a resume. Fix the cause, then run 'media-expiry-mode.sh pause'"
    return 1
  fi
  echo "expiry hold: durable: every FUTURE expiry run is blocked from deleting (mode $m2$([ "$m" = apply ] && echo ", lowered from apply"), verified; $([ "$EXP_MODE_V" = off ] && echo "mode off runs only an overdue check, no dry-run inventory" || echo "the nondeleting dry-run inventory still runs")) and the hold record $BH_EXP_HELD is in place. Only a verified 'media-expiry-mode.sh resume'$(exp_resume_note) clears it; deletion then needs 'media-expiry-mode.sh apply' with its own approval"
  # what the hold cannot change: a run already in flight read its mode when it started (reported, never interrupted)
  local sv; sv=$(exp_svc_state "$(date +%s)")   # one read: pause waits for a run in flight within its own budget
  case $sv in
    inactive|failed) echo "expiry hold: beachhero-media-expiry.service is $sv (no run in flight)";;
    *) echo "expiry hold: NOTE: beachhero-media-expiry.service is $sv: a run that started before the hold may still be in flight with the mode it started with (it may still delete); it is not interrupted. 'media-expiry-mode.sh pause' waits for it and reports";;
  esac
}
# maint_lock [nogate|deploy|open]: the ONE maintenance interlock, taken by every entry point that can write the database or start the
# app (60-deploy.sh, migrate.sh, rollback.sh, delete-account.sh, media-expiry-mode.sh apply|resume, restore-guard.sh). One exclusive
# lock that never waits (also held by restore-proof.sh, which inherits it on fd 9 from these scripts), then:
#   default  refuse while the restore marker exists, and require the startup gate (restore-proof.sh gate-check);
#   nogate   refuse while the marker exists, gate checked by the caller later;
#   deploy   60-deploy.sh only: as nogate, and a pin without the proof tool is allowed (BH_RESUME_FIRST_INSTALL=1) so an
#            interrupted first install can be resumed; the deploy validates that pin with the release's own preflight,
#            never rewrites it, and installs the proof and the hooks before anything else may run;
#   open     lock only (restore-guard.sh: it drives the recovery session itself).
# Default, nogate and deploy also refuse while a release is still bringing the timers back ($BH_REOPEN: restore-guard.sh off did not finish).
# Every mode but deploy refuses a host that has a recovery pin but no proof tool: the pin means HERO-16 was installed (an
# interrupted first install, or a removed tool) and only 60-deploy.sh may put the proof back.
maint_lock() {
  if [ "$(readlink "/proc/$$/fd/9" 2>/dev/null)" != "$BH_LOCK" ]; then exec 9>>"$BH_LOCK"; fi
  flock -n -x 9 || { echo "REFUSED: another maintenance task holds $BH_LOCK (deploy, migration, rollback, account deletion or a restore step); nothing was changed" >&2; exit 1; }
  [ "${1:-}" = open ] && return 0
  if [ -e "$BH_MARKER" ] || [ -L "$BH_MARKER" ]; then
    echo "REFUSED: the restore guard is on ($BH_MARKER): no deploy, migration, rollback, account deletion or expiry change until restore-guard.sh off proves the restore; nothing was changed" >&2; exit 1
  fi
  if [ -e "$BH_REOPEN" ] || [ -L "$BH_REOPEN" ]; then
    echo "REFUSED: a restore release has not finished: the timers are not verified back ($BH_REOPEN). Run restore-guard.sh off again (it retries them under this lock); nothing was changed" >&2; exit 1
  fi
  BH_RESUME_FIRST_INSTALL=0
  if [ ! -x "$BH_PROOF" ]; then
    if [ -e "$BH_PIN" ] || [ -L "$BH_PIN" ]; then
      [ "${1:-}" = deploy ] || { echo "REFUSED: $BH_PIN exists but $BH_PROOF is missing (HERO-16 was installed here, or a first install was interrupted): rerun 60-deploy.sh with the HERO-16 artifact; nothing was changed" >&2; exit 1; }
      BH_RESUME_FIRST_INSTALL=1
    fi
    return 0
  fi
  case "${1:-}" in nogate|deploy) return 0;; esac
  "$BH_PROOF" gate-check >/dev/null || { echo "REFUSED: the startup gate is closed ($BH_PROOF gate-check above); nothing was changed" >&2; exit 1; }
}

# HERO-16: the pgBackRest configuration must be root-managed (restore-proof.sh trusts the repository it names) and readable by
# postgres (archive-push and every pgBackRest call run as postgres). Accepted: root:postgres 0640, a regular file in a root:root
# 0755 directory without conf.d. The layout the live 50-backup.sh writes (postgres:postgres 0640 in that directory, no conf.d) is
# adopted by changing only the owner to root; contents, group and mode stay. Any other layout is refused with nothing changed.
# 60-deploy.sh runs this before it stops a timer or installs a hook; 50-backup.sh (candidate) writes root:postgres 0640 itself.
pgbr_config_adopt() {
  local f=$BH_PGBR_CONF d now
  d=$(dirname "$f")
  [ -d "$d" ] && [ ! -L "$d" ] && [ "$(stat -c '%U:%G %a' "$d")" = "root:root 755" ] \
    || { echo "REFUSED: $d must be a root:root 0755 directory (it is $(stat -c '%U:%G %a' "$d" 2>/dev/null || echo missing)); nothing was changed" >&2; return 1; }
  [ ! -e "$d/conf.d" ] && [ ! -L "$d/conf.d" ] || { echo "REFUSED: $d/conf.d exists (not the verified layout; pgBackRest merges it): review it by hand; nothing was changed" >&2; return 1; }
  [ -f "$f" ] && [ ! -L "$f" ] || { echo "REFUSED: $f must be a regular file, not a link (run 50-backup.sh first); nothing was changed" >&2; return 1; }
  now=$(stat -c '%U:%G %a' "$f")
  case "$now" in
    "root:postgres 640") echo "pgBackRest configuration: root:postgres 0640 (root-managed)";;
    "postgres:postgres 640")
      chown root "$f"
      [ "$(stat -c '%U:%G %a' "$f")" = "root:postgres 640" ] || { echo "REFUSED: could not adopt $f (now $(stat -c '%U:%G %a' "$f"))" >&2; return 1; }
      echo "pgBackRest configuration: adopted as root:postgres 0640 (was postgres:postgres 0640; contents unchanged)";;
    *) echo "REFUSED: $f is $now; expected root:postgres 640, or postgres:postgres 640 from 50-backup.sh (adopted); nothing was changed" >&2; return 1;;
  esac
  runuser -u postgres -- test -r "$f" || { echo "REFUSED: postgres cannot read $f (WAL archiving would stop)" >&2; return 1; }
}
