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
# App health as the proxy would ask (proxy.ts answers 403 without a valid ingress key and client IP): 200 within BH_HEALTH_TRIES x 2 s (default 30).
# Returns 0 when healthy; otherwise 1 with the last HTTP code in HEALTH_LAST. Used by every rollback before it reports success.
app_healthy() {
  local key i; key=$(sed -n 's/^BEACHHERO_INGRESS_KEY=//p' $BH_ETC/ingress.env 2>/dev/null); HEALTH_LAST=none
  for i in $(seq 1 "${BH_HEALTH_TRIES:-30}"); do
    HEALTH_LAST=$(curl -s -o /dev/null -w '%{http_code}' -H "X-BeachHero-Ingress-Key: $key" -H 'X-BeachHero-Client-IP: 127.0.0.1' -H "Host: $BH_DOMAIN" http://127.0.0.1:$BH_PORT/ || true)
    [ "$HEALTH_LAST" = 200 ] && return 0; [ "$i" = "${BH_HEALTH_TRIES:-30}" ] || sleep 2
  done
  return 1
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
